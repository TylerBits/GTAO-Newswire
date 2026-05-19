import type { Article, ArticleSection } from './fetcher';
import { fetchVehiclePrice, vehicleWikiUrl } from './prices';
import type { IGTAData } from './igta';

// ── Components V2 types ───────────────────────────────────────────────────────

interface TextDisplay {
  type: 10;
  content: string;
}

interface Thumbnail {
  type: 11;
  media: { url: string };
  description?: string;
}

interface SectionComp {
  type: 9;
  components: TextDisplay[];
  accessory?: Thumbnail;
}

interface MediaGallery {
  type: 12;
  items: Array<{ media: { url: string }; description?: string }>;
}

interface Button {
  type: 2;
  style: 5;
  label: string;
  url: string;
  emoji?: { name: string; id?: string | null };
}

interface ActionRow {
  type: 1;
  components: Button[];
}

type ContainerChild = TextDisplay | SectionComp | MediaGallery | ActionRow;

export interface Container {
  type: 17;
  accent_color?: number;
  components: ContainerChild[];
}

// ── Constants ─────────────────────────────────────────────────────────────────

const ROCKSTAR_ORANGE = 0xf39200;
const MAX_COMPONENTS_PER_MSG = 40;
const MAX_TEXT_CHARS_PER_MSG = 4000;
const GTA_PLUS_URL = 'https://www.rockstargames.com/gtaonline/gtaplus';
const GTA_PLUS_IMG = 'https://img-prod-cms-rt-microsoft-com.akamaized.net/cms/api/am/imageFileData/RWD4K9';

// ── Helpers ───────────────────────────────────────────────────────────────────

function sanitize(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
}

function normalizeUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    return encodeURI(decodeURI(raw));
  } catch {
    return null;
  }
}

function cleanTitle(raw: string): string {
  return raw
    .replace(/^(GTA Online|Grand Theft Auto Online)\s*[:–-]?\s*/i, '')
    .replace(/[A-Z][a-z]+ \d{1,2},?\s*\d{4}\s*/g, '')
    .trim();
}

function formatDate(raw: string): string {
  try {
    const d = new Date(raw);
    return isNaN(d.getTime())
      ? raw
      : d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
  } catch {
    return raw;
  }
}

function applyBold(text: string): string {
  return text
    .replace(/\b(Double|Triple|Quadruple|Quintuple|Sextuple)(?:\s+[\w$]+)?/gi, (m) => `**${m.trim()}**`)
    .replace(/\b(\d+(?:\.\d+)?[Xx])\b/g, '**$1**')
    .replace(/\b(\d+(?:\.\d+)?%\s*off)\b/gi, (m) => `**${m}**`)
    .replace(/\b(FREE|free)\b/g, '**$1**');
}

function isGtaPlus(section: ArticleSection): boolean {
  const m = section.text.match(/^#{1,6}\s+(.+)$/m);
  const h = m ? m[1] : '';
  return h.includes('GTA+') || /gta\s*plus/i.test(h);
}

function addEmoji(text: string): string {
  return text
    .replace(/GTA\$/g, '💵')
    .replace(/\bRP\b/g, '🌐 RP');
}

// Keep a paragraph if ≥50 chars OR it contains at least one recognised game term.
const GAME_TERMS_RE =
  /GTA\$|\bRP\b|%|\boff\b|\bX\b|\bSports\b|\bSuper\b|\bMuscle\b|\bSUV\b|Off-Road|\bMotorcycle\b|\bSedan\b|\bCoupe\b|\bEmergency\b|\bMilitary\b|\bService\b|Sports Classic|\bCompact\b|Salvage Yard|Auto Shop|\bGarage\b|LS Car Meet|\bRace\b|Time Trial|Contact Mission|\bRobbery\b|\bRewards?\b|\bBonus\b|\bunlock\b|\bclaim\b|\breceive\b|\bearn\b|[A-Z][a-z]+\s+[A-Z0-9]/;

function stripFiller(text: string): string {
  return text
    .split('\n\n')
    .filter((p) => p.trim().length >= 50 || GAME_TERMS_RE.test(p))
    .join('\n\n');
}

// Sentence fragments separated by ". " where each starts with a capital → Discord bullet list.
const ITEM_FRAGMENT_RE = /GTA\$|\bRP\b|%|\boff\b|\bfree\b|\bBonus\b|\bReward|\d+[Xx]|[A-Z][a-z]+\s+[A-Z0-9]/;

function bulletize(text: string): string {
  return text
    .split('\n\n')
    .map((para) => {
      if (/^[#\-•]/.test(para)) return para;
      const parts = para.split(/\.\s+/);
      const cleaned = parts.map((f) => f.replace(/\.$/, '').trim()).filter(Boolean);
      if (
        cleaned.length >= 3 &&
        cleaned.every((f) => /^[A-Z]/.test(f)) &&
        cleaned.every((f) => f.length < 50) &&
        cleaned.some((f) => ITEM_FRAGMENT_RE.test(f))
      ) {
        return cleaned.map((f) => `- ${f}`).join('\n\n');
      }
      return para;
    })
    .join('\n\n');
}

function promoteWeeklyChallenge(text: string): string {
  return text
    .split('\n\n')
    .map((para) => (/^Weekly Challenge:/i.test(para) ? `### ${para}` : para))
    .join('\n\n');
}

// Matches optional "• " or "- " bullet, then "Vehicle Name (Class) – **N% off**".
const VEHICLE_DISC_RE = /(?:[•\-]\s+)?([A-Z][A-Za-z0-9 '&.-]{2,60})\s*(?:\([^)]+\))?\s*[–—]\s*\*\*(\d+(?:\.\d+)?)%\s*off\*\*/g;

const NON_VEHICLE_DISC_RE = /propert(?:y|ies)|upgrades?|modifications?|membership|tire smoke|performance upgrade|conversion|tuning|\bhorn\b|livery|clothing|suits?|helmet|\bfree\b/i;
const VEHICLE_CLASS_DISC_RE = /Sports Classic|Sports|Super|Muscle|SUV|Off-Road|Motorcycle|Sedan|Coupe|Emergency|Military|Service|Compact/i;
const TWO_CAPS_DISC_RE = /[A-Z][a-z]+\s+[A-Z][a-z]/;

function vehicleInIGTA(vehicleName: string, discounts: IGTAData['discounts']): boolean {
  const norm = vehicleName.toLowerCase().replace(/[^a-z0-9]/g, ' ').replace(/\s+/g, ' ').trim();
  return discounts.some((d) =>
    d.vehicles.some((v) => {
      const vNorm = v.toLowerCase().replace(/[^a-z0-9]/g, ' ').replace(/\s+/g, ' ').trim();
      const vWords = vNorm.split(' ').filter((w) => w.length > 2);
      return vWords.some((w) => norm.includes(w));
    }),
  );
}

async function enrichVehiclePrices(text: string, igta?: IGTAData | null): Promise<string> {
  const matches: Array<{ fullMatch: string; index: number; vehicleName: string; pct: number }> = [];
  VEHICLE_DISC_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = VEHICLE_DISC_RE.exec(text)) !== null) {
    const full = m[0];
    if (NON_VEHICLE_DISC_RE.test(full)) continue;
    if (!VEHICLE_CLASS_DISC_RE.test(full) && !TWO_CAPS_DISC_RE.test(m[1])) continue;
    matches.push({
      fullMatch: full,
      index: m.index,
      vehicleName: m[1].trim(),
      pct: parseFloat(m[2]),
    });
  }
  if (matches.length === 0) return text;

  console.log(`    [prices] ${matches.length} vehicle discount(s) found: ${matches.map((x) => `"${x.vehicleName}"`).join(', ')}`);

  const prices = await Promise.all(
    matches.map(({ vehicleName }) =>
      fetchVehiclePrice(vehicleName).catch(() => null),
    ),
  );

  matches.forEach(({ vehicleName }, i) => {
    const p = prices[i];
    console.log(`    [prices] "${vehicleName}" → ${p === null ? 'null' : `$${p.toLocaleString('en-US')}`}`);
  });

  const fmt = (n: number) => `$${n.toLocaleString('en-US')}`;
  let result = text;
  for (let i = matches.length - 1; i >= 0; i--) {
    const base = prices[i];
    const { index, fullMatch, vehicleName, pct } = matches[i];
    const end = index + fullMatch.length;
    if (/^\s*~~\$/.test(result.slice(end))) continue;

    // Always wrap vehicle name (+ class) in a wiki link.
    const nameOffset = fullMatch.indexOf(vehicleName);
    const beforeName = fullMatch.slice(0, nameOffset);
    const afterName = fullMatch.slice(nameOffset + vehicleName.length);
    const classM = afterName.match(/^\s*\(([^)]+)\)/);
    const vehicleClass = classM ? classM[1] : '';
    const displayName = vehicleClass ? `${vehicleName} (${vehicleClass})` : vehicleName;
    const afterClass = classM ? afterName.slice(classM[0].length) : afterName;
    const linked = `${beforeName}[${displayName}](${vehicleWikiUrl(vehicleName)})${afterClass}`;

    // Price suffix only when wiki lookup succeeded.
    const inIGTA = !igta || vehicleInIGTA(vehicleName, igta.discounts);
    const rsoNote = igta && !inIGTA ? ' *(Rockstar only)*' : '';
    const suffix = base !== null
      ? ` ~~${fmt(base)}~~ **${fmt(Math.round(base * (1 - pct / 100)))}**${rsoNote}`
      : rsoNote;

    result = result.slice(0, index) + linked + suffix + result.slice(end);
  }
  return result;
}

async function enrichAllContainers(messages: Container[][], igta?: IGTAData | null): Promise<void> {
  for (const msg of messages) {
    for (const container of msg) {
      for (const child of container.components) {
        if (child.type === 10) {
          child.content = await enrichVehiclePrices(child.content, igta);
        } else if (child.type === 9) {
          for (const inner of child.components) {
            inner.content = await enrichVehiclePrices(inner.content, igta);
          }
        }
      }
    }
  }
}

// Sum length of all TextDisplay content strings within a container.
function countTextChars(container: Container): number {
  let n = 0;
  for (const child of container.components) {
    if (child.type === 10) {
      n += child.content.length;
    } else if (child.type === 9) {
      for (const inner of child.components) n += inner.content.length;
    }
  }
  return n;
}

// Count all component objects in a Container across all nesting levels.
function countComponents(container: Container): number {
  let n = 1; // container itself
  for (const child of container.components) {
    n++;
    if (child.type === 1) {
      n += child.components.length;
    } else if (child.type === 9) {
      n += child.components.length;
      if (child.accessory) n++;
    }
  }
  return n;
}

function td(content: string): TextDisplay {
  return { type: 10, content: sanitize(content) };
}

// ── Section text parsers ──────────────────────────────────────────────────────

// Extract subtitle from first section; skip h1 (shown as separate TD); demote remaining headings.
function parseFirst(rawText: string): { subtitle?: string; body: string } {
  const paras = sanitize(rawText).replace(/\n(?!\n)/g, '\n\n').split('\n\n').map((p) => p.trim()).filter(Boolean);
  let subtitle: string | undefined;
  const body: string[] = [];
  let titleSkipped = false;
  let subtitleDone = false;

  for (const para of paras) {
    if (!titleSkipped && para.startsWith('# ')) {
      titleSkipped = true;
    } else if (titleSkipped && !subtitleDone && para.startsWith('## ')) {
      subtitle = para.slice(3).trim();
      subtitleDone = true;
    } else {
      body.push(para.startsWith('# ') ? `## ${para.slice(2).trim()}` : para);
    }
  }

  return { subtitle, body: bulletize(promoteWeeklyChallenge(stripFiller(addEmoji(applyBold(body.join('\n\n')))))) };
}

// Demote h1 → h2 for non-first sections; apply bold.
function parseBody(rawText: string): string {
  const paras = sanitize(rawText).replace(/\n(?!\n)/g, '\n\n').split('\n\n').map((p) => p.trim()).filter(Boolean);
  const normalized = paras.map((p) => (p.startsWith('# ') ? `## ${p.slice(2).trim()}` : p)).join('\n\n');
  return bulletize(promoteWeeklyChallenge(stripFiller(addEmoji(applyBold(normalized)))));
}

// ── Component builders ────────────────────────────────────────────────────────

function gtaPlusButton(): ActionRow {
  return {
    type: 1,
    components: [
      {
        type: 2,
        style: 5,
        label: 'Learn more and sign up at the GTA+ site.',
        url: GTA_PLUS_URL,
        emoji: { name: '🌐', id: null },
      },
    ],
  };
}

function buildGtaPlusBody(body: string, articleImgUrl: string | null, usedImages: Set<string>): ContainerChild[] {
  const result: ContainerChild[] = [];
  usedImages.add(GTA_PLUS_IMG);
  result.push({ type: 9, components: body ? [td(body)] : [], accessory: { type: 11, media: { url: GTA_PLUS_IMG } } });
  if (articleImgUrl && !usedImages.has(articleImgUrl)) {
    usedImages.add(articleImgUrl);
    result.push({ type: 12, items: [{ media: { url: articleImgUrl } }] });
  }
  result.push(gtaPlusButton());
  return result;
}

function buildFirstContainer(
  section: ArticleSection,
  breadcrumb: string,
  title: string,
  date: string,
  articleImgUrl: string | null,
  usedImages: Set<string>,
): Container {
  const imgUrl = normalizeUrl(section.image);
  const { subtitle, body } = parseFirst(section.text);

  const children: ContainerChild[] = [
    td(`-# ${breadcrumb}`),
    td(`# ${title}`),
  ];
  if (subtitle) children.push(td(`*${subtitle}*`));
  children.push(td(`-# ${date}`));

  if (isGtaPlus(section)) {
    children.push(...buildGtaPlusBody(body, articleImgUrl, usedImages));
  } else {
    if (imgUrl && !usedImages.has(imgUrl)) {
      usedImages.add(imgUrl);
      children.push({ type: 12, items: [{ media: { url: imgUrl } }] });
    }
    if (body) children.push(td(body));
  }
  children.push(td('​'));

  return { type: 17, accent_color: ROCKSTAR_ORANGE, components: children };
}

function buildNextContainer(section: ArticleSection, articleImgUrl: string | null, usedImages: Set<string>): Container {
  const imgUrl = normalizeUrl(section.image);
  const body = parseBody(section.text);

  const children: ContainerChild[] = [];
  if (isGtaPlus(section)) {
    children.push(...buildGtaPlusBody(body, articleImgUrl, usedImages));
  } else {
    if (imgUrl && !usedImages.has(imgUrl)) {
      usedImages.add(imgUrl);
      children.push({ type: 12, items: [{ media: { url: imgUrl } }] });
    }
    if (body) children.push(td(body));
  }
  children.push(td('​'));

  return { type: 17, accent_color: ROCKSTAR_ORANGE, components: children };
}

// ── Main export ───────────────────────────────────────────────────────────────

export async function formatArticleMessages(article: Article, igta?: IGTAData | null): Promise<Container[][]> {
  const title = (cleanTitle(article.title) || article.title).slice(0, 256);
  const breadcrumb = article.tags.length > 0
    ? `Newswire / ${article.tags.join(' / ')}`
    : 'Rockstar Newswire';
  const date = formatDate(article.publishedAt);
  const articleImgUrl = normalizeUrl(article.imageUrl);

  const containers: Container[] = [];
  const usedImages = new Set<string>();
  let first = true;

  for (const section of article.sections ?? []) {
    if (first) {
      containers.push(buildFirstContainer(section, breadcrumb, title, date, articleImgUrl, usedImages));
      first = false;
    } else {
      if (parseBody(section.text).trim().length === 0) continue;
      containers.push(buildNextContainer(section, articleImgUrl, usedImages));
    }
  }

  // Fallback when no sections scraped
  if (first) {
    const heroUrl = articleImgUrl;
    const children: ContainerChild[] = [
      td(`-# ${breadcrumb}`),
      td(`# ${title}`),
      td(`-# ${date}`),
      td(`[View full article on Rockstar Newswire](${article.url})`),
    ];
    if (heroUrl) children.push({ type: 12, items: [{ media: { url: heroUrl } }] });
    children.push(td('​'));
    containers.push({ type: 17, accent_color: ROCKSTAR_ORANGE, components: children });
  }

  // GTASeries image gallery — appended as a final container before splitting.
  if (igta && igta.imageUrls.length > 0) {
    const galleryItems = igta.imageUrls
      .map((url) => normalizeUrl(url))
      .filter((url): url is string => url !== null)
      .map((url) => ({ media: { url } }));
    if (galleryItems.length > 0) {
      containers.push({
        type: 17,
        accent_color: ROCKSTAR_ORANGE,
        components: [
          td(`📸 **Images from [iGrandTheftAuto](${igta.sourceUrl})**`),
          { type: 12, items: galleryItems },
          td('​'),
        ],
      });
    }
  }

  const messages: Container[][] = [];
  let current: Container[] = [];
  let currentCount = 0;
  let currentChars = 0;

  for (const c of containers) {
    const cc = countComponents(c);
    const tc = countTextChars(c);
    if (current.length > 0 && (currentCount + cc > MAX_COMPONENTS_PER_MSG || currentChars + tc > MAX_TEXT_CHARS_PER_MSG)) {
      messages.push(current);
      current = [];
      currentCount = 0;
      currentChars = 0;
    }
    current.push(c);
    currentCount += cc;
    currentChars += tc;
  }
  if (current.length > 0) messages.push(current);
  const filtered = messages.filter((m) => m.length > 0);

  console.log(`  Components V2: ${containers.length} container(s) → ${filtered.length} message(s)`);
  filtered.forEach((msg, i) => {
    const total = msg.reduce((s, c) => s + countComponents(c), 0);
    const chars = msg.reduce((s, c) => s + countTextChars(c), 0);
    console.log(`    msg[${i + 1}]: ${msg.length} container(s), ${total} component(s), ${chars} text chars`);
  });

  await enrichAllContainers(filtered, igta);
  return filtered;
}
