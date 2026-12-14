import assert from 'node:assert';
import { test } from 'node:test';
import { fetchWeekly, parseBoss, parsePug, type PugPost } from './sources';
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
</section>`;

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
