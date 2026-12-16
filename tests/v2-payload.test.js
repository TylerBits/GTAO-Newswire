const test = require('node:test');
const assert = require('node:assert/strict');

const {
  IS_COMPONENTS_V2_FLAG,
  packSectionsIntoV2Messages,
  countComponentNodes,
  countComponentChars,
  collectAndMergeRawDiscounts,
  resolveActivityPayout,
  abbreviateDollars,
} = require('../dist/formatter.js');
const { buildWebhookEndpoint, buildV2PayloadObject } = require('../dist/poster.js');

function collectAllMediaGalleries(components, out = []) {
  for (const comp of components) {
    if (comp.type === 12) out.push(comp);
    if (Array.isArray(comp.components)) {
      collectAllMediaGalleries(comp.components, out);
    }
  }
  return out;
}

function makeSyntheticSections(count) {
  return Array.from({ length: count }, (_, idx) => ({
    key: `store_${idx + 1}`,
    title: `Store Section ${idx + 1}`,
    color: 0xf5b82e,
    footerText: `${idx + 1} discounted vehicles • 30% off`,
    attachment: {
      filename: `store_${idx + 1}.webp`,
      buffer: Buffer.from('RIFFstubWEBP'),
      contentType: 'image/webp',
    },
  }));
}

test('Components V2 transport: flags=32768, 3-component containers, single-item MediaGallery, no locations/thumbnails, strict caps', () => {
  const sections = makeSyntheticSections(12);
  const messages = packSectionsIntoV2Messages(
    sections,
    {
      text: '<@&1506077760249139336> — **GTA Online Weekly Update** (Dec 10 – 16, 2026)\n⏳ Ends <t:1797498000:f> (<t:1797498000:R>)\n> Aviation bonuses all week.',
      allowed_mentions: { parse: [], roles: ['1506077760249139336'] },
    },
    'https://www.rockstargames.com/newswire',
    true,
  );

  assert.ok(messages.length >= 2, '12 containers must split across multiple V2 messages to respect top-level/nested/attachment caps');

  let totalGalleries = 0;

  messages.forEach((msg, idx) => {
    const payload = buildV2PayloadObject(msg);

    // 1. V2 flag and NO legacy content/embeds fields
    assert.equal(payload.flags, IS_COMPONENTS_V2_FLAG);
    assert.equal(payload.flags, 32768);
    assert.equal('content' in payload, false, 'IS_COMPONENTS_V2 payload must omit legacy content');
    assert.equal('embeds' in payload, false, 'IS_COMPONENTS_V2 payload must omit legacy embeds');

    // 2. Strict per-message caps
    const nestedNodes = msg.components.reduce((sum, c) => sum + countComponentNodes(c), 0);
    const totalChars = msg.components.reduce((sum, c) => sum + countComponentChars(c), 0);
    assert.ok(nestedNodes <= 40, `msg[${idx}] nested components ${nestedNodes} > 40`);
    assert.ok(msg.components.length <= 10, `msg[${idx}] top-level components ${msg.components.length} > 10`);
    assert.ok(msg.attachments.length <= 10, `msg[${idx}] attachments ${msg.attachments.length} > 10`);
    assert.ok(totalChars <= 4000, `msg[${idx}] total chars ${totalChars} > 4000`);

    // 3. Every Container has strictly [MediaGallery (1 item), footer TextDisplay], NO Section (9), NO Thumbnail (11), NO Location
    for (const c of msg.components) {
      if (c.type === 17) {
        assert.equal(c.components.length, 2, 'Container must have strictly [MediaGallery, footer TextDisplay]');
        assert.equal(c.components[0].type, 12, 'First child of Container must be MediaGallery');
        assert.equal(c.components[1].type, 10, 'Second child of Container must be footer TextDisplay');
        assert.match(c.components[1].content, /^-# Store Section \d+ • /, 'Footer must start with -# {Store Name} • ');
        assert.equal(c.components[1].content.includes('📍'), false, 'Location must not appear');
      }
    }

    // 4. STRICT RULE: Every MediaGallery MUST contain EXACTLY ONE item & NO description
    const galleries = collectAllMediaGalleries(msg.components);
    totalGalleries += galleries.length;
    for (const gallery of galleries) {
      assert.equal(
        gallery.items.length,
        1,
        `MediaGallery MUST contain strictly 1 item (got ${gallery.items.length})`,
      );
      assert.equal('description' in gallery.items[0], false, 'MediaGallery item must omit description (no ALT badge)');
    }

    // 5. Attachments must omit description/alt-text
    for (const att of payload.attachments ?? []) {
      assert.equal('description' in att, false, 'Attachment must omit description (no ALT badge)');
    }

    // 6. Role ping only on Message 1; overflow messages silent
    if (idx === 0) {
      assert.deepEqual(msg.allowed_mentions, { parse: [], roles: ['1506077760249139336'] });
      assert.equal(msg.components[0].type, 10);
      assert.match(msg.components[0].content, /<@&1506077760249139336>/);
    } else {
      assert.deepEqual(msg.allowed_mentions, { parse: [] });
      assert.notEqual(msg.components[0].type, 10, 'Overflow messages must not repeat header TextDisplay');
    }

    // 7. ActionRow only on the final message
    const hasActionRow = msg.components.some((c) => c.type === 1);
    assert.equal(hasActionRow, idx === messages.length - 1);
  });

  assert.equal(totalGalleries, 12, 'Expected 1 single-item MediaGallery per section');
});

test('Webhook endpoint always appends with_components=true', () => {
  const u1 = buildWebhookEndpoint('https://discord.com/api/webhooks/123/abc');
  assert.match(u1, /with_components=true/);
  assert.match(u1, /wait=true/);

  const u2 = buildWebhookEndpoint('https://discord.com/api/webhooks/123/abc?thread_id=999');
  assert.match(u2, /thread_id=999/);
  assert.match(u2, /with_components=true/);
});

test('Parser merges inline and sibling vehicle upgrades into parent vehicle', () => {
  const merged = collectAndMergeRawDiscounts({
    bonuses: [],
    discounts: [],
    bonusGroups: [],
    discountGroups: [
      {
        headerLabel: 'Discounts',
        items: [
          {
            pct: 40,
            vehicles: [
              'Mammoth Avenger (Plane)',
              'Avenger Upgrades and Modifications',
              'Vapid Speedo Custom including Upgrades and Modifications',
            ],
          },
        ],
      },
    ],
    rewardGroups: [],
    freeVehicles: [],
    extras: [],
    imageUrls: [],
    sourceUrl: '',
    rawText: '',
  });

  assert.equal(merged.length, 2);
  assert.equal(merged[0].raw, 'Mammoth Avenger (Plane)');
  assert.equal(merged[0].hasUpgrades, true);
  assert.equal(merged[1].raw, 'Vapid Speedo Custom');
  assert.equal(merged[1].hasUpgrades, true);
});

test('Payout engine handles fixed, range, cap, and variable schemas accurately', () => {
  const fixedFull = resolveActivityPayout('Junk Energy Skydives', 4, true);
  assert.equal(fixedFull.boostedText, '$600,000');
  assert.equal(fixedFull.baseText, '$150,000');
  assert.equal(fixedFull.scopeText, '10 Gold / Day');

  const range = resolveActivityPayout('Project Overthrow', 3, true);
  assert.equal(range.boostedText, '~$36K–$72K');
  assert.equal(range.baseText, '$12K–$24K');

  const cap = resolveActivityPayout('Air Freight Cargo Sell Missions', 2, false);
  assert.equal(cap.boostedText, 'Up to $5.1M');
  assert.equal(cap.baseText, '$2.55M');

  const variable = resolveActivityPayout('Stockpile', 2, false);
  assert.equal(variable.boostedText, null);
  assert.equal(variable.scopeText, '2X Pay • Varies by lobby & rounds');

  assert.equal(abbreviateDollars(389000), '$389K');
  assert.equal(abbreviateDollars(311200), '$311.2K');
  assert.equal(abbreviateDollars(2310000), '$2.31M');
});
