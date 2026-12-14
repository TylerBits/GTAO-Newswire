import assert from 'node:assert';
import { test } from 'node:test';
import { salvageBoxes, salvageMultiplier } from './format';
import { crossCheck, fetchWeekly, parseBoss, parsePug, parseWikiSalvage, type PugPost, type Weekly } from './sources';
import { deadline, weekStart } from './week';

const WEEK = new Date('2026-12-10T10:00:00Z');

const li = (...items: string[]) => `<ul>${items.map((i) => `<li>${i}</li>`).join('')}</ul>`;
const PUG: PugPost = {
  date_gmt: '2026-12-09T22:35:18',
  link: 'https://example.test/post',
  title: { rendered: 'GTA Online Weekly Update: December 10-16' },
  content: {
    rendered:
      '<h2>Bonus GTA$ Opportunities</h2>' +
      li('Stockpile (2x GTA$ and RP)', 'Skydives&nbsp;(4x GTA$ and RP)', 'Do a mission (Weekly Challenge)') +
      '<h2>GTA Online Discounts This Week</h2>' +
      li('RPG (Free, item at the Gun Van for GTA+ Members only)', 'Mammoth Avenger, including Mods (40% Off)', 'Vapid GB200 (30% Off)') +
      '<h3>Simeon’s Showroom</h3>' +
      li('Vapid GB200 (GTA$940,000/Discount &#8211; 658,000)'),
  },
};

const BOSS = `<h1>GTA Online Weekly Update – December 10, 2026</h1>
<section><h2>Bonus GTA$ &amp; RP</h2><div>4X Skydives GTA$ &amp; RP</div></section>
<section><h2>Vehicle Discounts</h2>
  <div data-testid="weekly-discount-row"><a>GB200</a> <span>Sports · Vapid</span> <span>−30%</span> <span>$940,000</span> <span>$658,000</span></div>
</section>
<section><h2>Salvage Yard</h2><ul>
  <li><div data-testid="weekly-vehicle-row"><a>Tigon</a> <span>Super · Lampadati</span></div> <span>The Gangbanger Robbery: Claimable</span></li>
  <li><div data-testid="weekly-vehicle-row"><a>Neo</a> <span>Sports · Vysser</span> <span data-testid="removed-vehicle-chip">Removed Vehicle</span> <strong>$1,875,000</strong></div> <span>The Duggan Robbery</span></li>
</ul></section>
<section><h2>GTA+ Benefits</h2><ul>
  <li><span><a>LRC GT</a> <span>livery</span></span> <span>Free</span></li>
  <li><span><span>Agency</span></span> <span>50% off</span></li>
  <li><span><span>Red Costume</span> <span>Clothing</span></span></li>
</ul></section>`;

test('weekStart is the last Thursday 10:00 UTC', () => {
  for (const [now, expected] of [
    ['2026-12-10T10:00:00Z', '2026-12-10'],
    ['2026-12-10T09:59:00Z', '2026-12-03'],
    ['2026-12-16T23:00:00Z', '2026-12-10'],
  ]) {
    assert.equal(weekStart(new Date(now)).toISOString().slice(0, 10), expected);
  }
  assert.equal(deadline(WEEK).toISOString(), '2026-12-11T12:00:00.000Z');
});

test('Power Up Gaming: bonuses, priced discounts, gun van', () => {
  const data = parsePug([PUG], WEEK);
  assert.deepEqual(data?.bonuses, ['**4X** Skydives', '**2X** Stockpile']);
  assert.deepEqual(data?.discounts, [
    { name: 'Mammoth Avenger', pct: 40 },
    { name: 'Vapid GB200', pct: 30, was: 940000, now: 658000 },
  ]);
  assert.deepEqual(data?.extras.find(([k]) => k === 'Gun Van'), ['Gun Van', ['GTA+ free: RPG']]);
});

test('GTA Boss: bonuses and discounts', () => {
  const data = parseBoss(BOSS, WEEK);
  assert.deepEqual(data?.bonuses, ['**4X** Skydives']);
  assert.deepEqual(data?.discounts, [{ name: 'Vapid GB200', pct: 30, was: 940000, now: 658000 }]);
});

test('GTA Boss: claimable salvage cars are flagged', () => {
  assert.deepEqual(parseBoss(BOSS, WEEK)?.salvage, [
    { name: 'Lampadati Tigon', robbery: 'The Gangbanger Robbery', claimable: true },
    { name: 'Vysser Neo', robbery: 'The Duggan Robbery', claimable: false },
  ]);
});

test('GTA Boss prices replace differing ones', () => {
  const data = parsePug([PUG], WEEK)!;
  data.discounts[1].was = 1;
  crossCheck(data, parseBoss(BOSS, WEEK)!);
  assert.equal(data.discounts[1].was, 940000);
  assert.equal(data.salvage?.length, 2);
});

const WIKI = `|-
| rowspan="3" |10 December 2026
| rowspan="3" |[[File:x.jpg]]
|[[Albany]] [[Brigham]]
|K1771T
|$258,000
|$206,400
|The Gangbanger Robbery
|-
|[[Maibatsu Corporation|Maibatsu]] [[Penumbra FF]]*
|P21
|$343,000
|$274,400
|The Cargo Ship Robbery
|-
| rowspan="3" |3 December 2026
|[[Albany]] [[Hermes]]
|PR3
|$264,000
|$211,200
|The McTony Robbery
`;

test('wiki salvage table: this week only, * marks claimable', () => {
  assert.deepEqual(parseWikiSalvage(WIKI, WEEK), [
    { name: 'Albany Brigham', claimable: false, sell: 258000, scrap: 206400, robbery: 'The Gangbanger Robbery' },
    { name: 'Maibatsu Penumbra FF', claimable: true, sell: 343000, scrap: 274400, robbery: 'The Cargo Ship Robbery' },
  ]);
  assert.equal(parseWikiSalvage(WIKI, new Date('2026-12-17T10:00:00Z')), null);
});

test('salvage values: weekly modifier and claimable card', () => {
  assert.equal(salvageMultiplier(['**2X** Salvage Yard Robberies']), 2);
  assert.equal(salvageMultiplier(['**2X** Salvage Yard Tow Truck Service', '**4X** Skydives']), 1);
  const data = { bonuses: ['**2X** Salvage Yard Robberies'], prices: { 'Maibatsu Penumbra FF': 1380000 } } as unknown as Weekly;
  const boxes = JSON.stringify(salvageBoxes(data, parseWikiSalvage(WIKI, WEEK)!, []));
  assert.equal(salvageBoxes(data, parseWikiSalvage(WIKI, WEEK)!, []).length, 2);
  for (const expected of ['$516,000', '$412,800', 'Full price: **$1,380,000**', 'Claim fee', '2X this week']) {
    assert.ok(boxes.includes(expected), expected);
  }
});

test('GTA Boss: GTA+ perks', () => {
  const extras = parseBoss(BOSS, WEEK)!.extras;
  assert.deepEqual(extras.find(([k]) => k === 'GTA+ Free')?.[1], ['LRC GT', 'Red Costume']);
  assert.deepEqual(extras.find(([k]) => k === 'GTA+ Bonuses')?.[1], ['Agency (50% off)']);
});

test('GTA Boss: removed cars and full prices', () => {
  const data = parseBoss(BOSS, WEEK)!;
  assert.deepEqual(data.removed, ['Vysser Neo']);
  assert.equal(data.prices?.['Vysser Neo'], 1875000);
});

test('last week’s data is rejected', () => {
  const next = new Date('2026-12-17T10:00:00Z');
  assert.equal(parsePug([PUG], next), null);
  assert.equal(parseBoss(BOSS, next), null);
});

test('a failing source falls through to the backup', async () => {
  const { data, problems } = await fetchWeekly(WEEK, [
    { name: 'down', fetch: async () => { throw new Error('HTTP 403'); } },
    { name: 'backup', fetch: async (w) => parseBoss(BOSS, w) },
  ]);
  assert.equal(data?.source, 'GTA Boss');
  assert.deepEqual(problems, ['down: HTTP 403']);
});
