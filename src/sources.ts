// Weekly data from third-party sites. Rockstar's article only triggers the post and gives the banner.
import * as cheerio from 'cheerio';

export interface Discount {
  name: string;
  pct: number;
  was?: number;
  now?: number;
}

export interface Salvage {
  name: string;
  robbery: string;
  /** Claimable = you can keep the car. */
  claimable: boolean;
  /** Best sale price to Yusuf, and what salvaging it pays (before weekly modifiers). */
  sell?: number;
  scrap?: number;
}

export interface Weekly {
  /** Cars removed from the stores (buyable only while featured). Unset if no source could say. */
  removed?: string[];
  /** Full vehicle prices by name (podium, prize ride, salvage). */
  prices?: Record<string, number>;
  salvage?: Salvage[];
  /** How to win the prize ride. */
  prizeTask?: string;
  source: string;
  url: string;
  bonuses: string[];
  discounts: Discount[];
  /** Titled lists (podium, gun van, ...). */
  extras: Array<[string, string[]]>;
}

export interface Source {
  name: string;
  fetch: (weekStart: Date) => Promise<Weekly | null>;
}

const DAY = 86_400_000;
const PUG_API =
  'https://powerupgaming.co.uk/wp-json/wp/v2/posts?search=GTA+Online+Weekly&per_page=5&_fields=date_gmt,link,title,content';
const BOSS_URL = 'https://gtaboss.gg/gta-5-online/gta-online-weekly-updates';
const HEADERS = { 'User-Agent': 'gtao-weekly-bot (weekly Discord summary, one request per run)' };

const clean = (s: string): string => s.replace(/\s+/g, ' ').trim();
const dollars = (s: string): number => Number(s.replace(/[^0-9]/g, ''));

/** A parse that lost bonuses or discounts means the layout changed: let the next source try. */
function complete(w: Weekly): Weekly | null {
  return w.bonuses.length > 0 && w.discounts.length > 0 ? w : null;
}

// ── Power Up Gaming ───────────────────────────────────────────────────────────

export interface PugPost {
  date_gmt: string;
  link: string;
  title: { rendered: string };
  content: { rendered: string };
}

export function parsePug(posts: PugPost[], weekStart: Date): Weekly | null {
  // Published between the Wednesday before the reset and a few days after it.
  const post = posts.find((p) => {
    const t = Date.parse(`${p.date_gmt}Z`);
    return /weekly update/i.test(p.title.rendered) && t >= weekStart.getTime() - 3 * DAY && t < weekStart.getTime() + 4 * DAY;
  });
  if (!post) return null;

  const $ = cheerio.load(post.content.rendered);
  const bonuses: Array<[number, string]> = [];
  const discounts: Discount[] = [];
  const prices = new Map<string, { was: number; now?: number }>();
  const lists: Record<string, string[]> = {};
  let heading = '';

  $('h2, h3, li').each((_, el) => {
    const text = clean($(el).text());
    if (el.tagName !== 'li') {
      heading = text;
      return;
    }
    (lists[heading] ??= []).push(text);

    const priced = text.match(/^(.+?)\s*\(GTA\$([\d,]+)(?:.*?Discount\s*[–-]\s*([\d,]+))?/);
    if (priced) prices.set(priced[1], { was: dollars(priced[2]), now: priced[3] ? dollars(priced[3]) : undefined });
  });

  const extras: Array<[string, string[]]> = [];
  const freeGunVan: string[] = [];
  const gunVan: string[] = [];

  for (const [head, items] of Object.entries(lists)) {
    for (const item of items) {
      const [, label = item, note = ''] = item.match(/^(.*?)\s*\(([^()]*)\)$/) ?? [];
      if (/bonus/i.test(head)) {
        const mult = note.match(/^(\d+)x\b/i);
        if (mult) bonuses.push([Number(mult[1]), `**${mult[1]}X** ${label}`]);
        else if (/weekly challenge/i.test(note)) extras.push(['Weekly Challenge', [label]]);
        else if (/salvage/i.test(note)) extras.push(['Salvage Yard', label.split(/,\s*(?:and\s+)?|\s+and\s+/)]);
        else if (/priority file/i.test(note)) extras.push(['FIB Priority File', [label]]);
      } else if (/discounts this week/i.test(head)) {
        const pct = note.match(/(\d+)%\s*off/i);
        if (/gun van/i.test(note)) {
          if (pct) gunVan.push(`${label} ${pct[1]}% off`);
          else if (/free/i.test(note)) freeGunVan.push(label);
        } else if (pct) {
          const name = label.replace(/,? including .*$/i, '');
          discounts.push({ name, pct: Number(pct[1]), ...prices.get(name) });
        }
      }
    }
  }

  if (freeGunVan.length) gunVan.push(`GTA+ free: ${freeGunVan.join(', ')}`);
  if (gunVan.length) extras.push(['Gun Van', gunVan]);

  const names = (re: RegExp): string[] =>
    Object.entries(lists)
      .filter(([h]) => re.test(h))
      .flatMap(([, items]) => items.map((i) => i.replace(/\s*\(.*$/, '')));
  const add = (label: string, items: string[]) => items.length > 0 && extras.push([label, items]);

  add('Podium Vehicle', names(/podium/i));
  add('Prize Ride', Object.values(lists).flat().filter((i) => /^Prize:/i.test(i)).map((i) => i.slice(6).trim()));
  add('Premium Deluxe Motorsport', names(/simeon|deluxe motorsport/i));
  add('Luxury Autos', names(/luxury autos/i));
  add('HSW Test Ride', names(/premium test ride/i));

  // Everything after "GTA Online Access" is the standing perk list, identical every month.
  const gtaPlus = Object.entries(lists).find(([h]) => /GTA\+ Monthly/i.test(h))?.[1] ?? [];
  const standing = gtaPlus.findIndex((i) => /^GTA Online Access/i.test(i));
  const monthly = gtaPlus.slice(0, standing < 0 ? 0 : standing);
  const isFree = (i: string) => /\(free\)$/i.test(i);
  add('GTA+ Free', monthly.filter(isFree).map((i) => i.replace(/\s*\(free\)$/i, '')));
  add('GTA+ Bonuses', monthly.filter((i) => !isFree(i)));

  return complete({
    prices: Object.fromEntries([...prices].map(([name, p]) => [name, p.was])),
    prizeTask: Object.entries(lists).find(([h]) => /prize ride/i.test(h))?.[1].find((i) => !/^Prize:/i.test(i))?.replace(/\s*Prize:.*$/i, ''),
    source: 'Power Up Gaming',
    url: post.link,
    bonuses: bonuses.sort((a, b) => b[0] - a[0]).map(([, t]) => t),
    discounts,
    extras,
  });
}

// ── GTA Boss ──────────────────────────────────────────────────────────────────

export function parseBoss(html: string, weekStart: Date): Weekly | null {
  const $ = cheerio.load(html);
  $('script, style, svg').remove();

  const titled = clean($('h1').first().text()).match(/([A-Z][a-z]+ \d{1,2}, \d{4})$/);
  if (!titled || Math.abs(Date.parse(`${titled[1]} UTC`) - weekStart.getTime()) > DAY) return null;

  const section = (title: RegExp) =>
    $('h2')
      .filter((_, h) => title.test(clean($(h).text())))
      .first()
      .closest('section');
  // Vehicle rows read "Model" (link) then "Class · Brand".
  const vehicle = (row: ReturnType<typeof section>): string => {
    const model = clean(row.find('a').first().text());
    const brand = row.text().match(/·\s*([A-ZÜÖ][\wÜÖüö-]+)/)?.[1];
    return brand ? `${brand} ${model}` : model;
  };

  const bonuses = [...clean(section(/^Bonus GTA/i).text()).matchAll(/(\d+)X (.+?) GTA\$ & RP/g)].map(
    (m) => `**${m[1]}X** ${m[2]}`,
  );

  const discounts: Discount[] = [];
  section(/^Vehicle Discounts/i)
    .find('[data-testid=weekly-discount-row]')
    .each((_, el) => {
      const row = $(el) as ReturnType<typeof section>;
      const text = clean(row.text());
      const pct = text.match(/[−-](\d+)%/);
      const money = text.match(/\$[\d,]+/g) ?? [];
      if (pct) {
        discounts.push({
          name: vehicle(row),
          pct: Number(pct[1]),
          was: money[0] ? dollars(money[0]) : undefined,
          now: money[1] ? dollars(money[1]) : undefined,
        });
      }
    });
  for (const m of clean(section(/^Property Discounts/i).text()).replace(/^.*?All business deals/i, '').matchAll(/(.+?) (\d+)% off/g)) {
    discounts.push({ name: m[1].trim(), pct: Number(m[2]) });
  }

  const extras: Array<[string, string[]]> = [];
  const cars = (label: string, title: RegExp) => {
    const list = section(title)
      .find('[data-testid=weekly-vehicle-row], [data-testid=weekly-vehicle-row-sale]')
      .map((_, el) => vehicle($(el) as ReturnType<typeof section>))
      .get()
      .filter(Boolean);
    if (list.length) extras.push([label, list]);
  };
  const plain = (label: string, title: RegExp) => {
    const value = clean(section(title).text()).replace(title, '').trim();
    if (value) extras.push([label, [value]]);
  };

  plain('Weekly Challenge', /^Weekly Challenge/i);
  plain('FIB Priority File', /^FIB Priority Files/i);
  cars('Salvage Yard', /^Salvage Yard/i);
  const gunVan = clean(section(/^Gun Van/i).text()).match(/([A-Z][\w ]+?) [–-] (\d+% off)/);
  if (gunVan) extras.push(['Gun Van', [`${gunVan[1].trim()} ${gunVan[2]}`]]);
  cars('Podium Vehicle', /^Podium Vehicle/i);
  cars('Prize Ride', /^Prize Ride/i);
  cars('Premium Deluxe Motorsport', /^Premium Deluxe/i);
  cars('Luxury Autos', /^Luxury Autos/i);
  cars('HSW Test Ride', /^HSW Test Ride/i);

  const salvage: Salvage[] = section(/^Salvage Yard/i)
    .find('li')
    .map((_, el) => {
      const li = $(el) as ReturnType<typeof section>;
      const all = clean(li.text());
      return {
        name: vehicle(li.find('[data-testid=weekly-vehicle-row]') as ReturnType<typeof section>),
        robbery: all.match(/The [A-Z][\w ]*? Robbery/)?.[0] ?? '',
        claimable: /claimable/i.test(all),
      };
    })
    .get();

  // GTA+ rows are "item | value"; rows without a value are free items with a category label.
  const gtaFree: string[] = [];
  const gtaBonuses: string[] = [];
  section(/^GTA\+ Benefits/i)
    .find('li')
    .each((_, el) => {
      const [item, value] = $(el).children().toArray();
      if (!item) return;
      const inner = $(item).children().first();
      const name = clean(inner.length ? inner.text() : $(item).text());
      const perk = value ? clean($(value).text()) : 'Free';
      if (/^free$/i.test(perk)) gtaFree.push(name);
      else gtaBonuses.push(`${name} (${perk})`);
    });
  if (gtaFree.length) extras.push(['GTA+ Free', gtaFree]);
  if (gtaBonuses.length) extras.push(['GTA+ Bonuses', gtaBonuses]);
  const prizeTask = clean(section(/^Prize Ride/i).find('li').first().children('span').last().text()) || undefined;

  const full: Record<string, number> = {};
  const removed: string[] = [];
  $('[data-testid=weekly-vehicle-row]').each((_, el) => {
    const row = $(el) as ReturnType<typeof section>;
    const money = clean(row.text()).match(/\$[\d,]+/); // first amount is the undiscounted one
    if (money) full[vehicle(row)] = dollars(money[0]);
    if (row.find('[data-testid=removed-vehicle-chip]').length) removed.push(vehicle(row));
  });

  return complete({ source: 'GTA Boss', url: BOSS_URL, bonuses, discounts, extras, salvage, prices: full, prizeTask, removed });
}

// ── gta.wiki salvage table ───────────────────────────────────────────────────

const SALVAGE_API = 'https://gta.wiki/api.php?action=parse&page=Salvage_Yard_Robberies&prop=wikitext&format=json&redirects=1';

/** This week's rows: vehicle (* = claimable), plate, max sell value, salvage value, robbery. */
export function parseWikiSalvage(wikitext: string, weekStart: Date): Salvage[] | null {
  const date = weekStart.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  const start = wikitext.indexOf(`|${date}\n`);
  if (start < 0) return null;
  const block = wikitext.slice(start + 1).split(/\n\|\s*rowspan="?\d+"?\s*\|\s*\d{1,2} [A-Z]/)[0];
  const link = String.raw`\[\[(?:[^\]|]*\|)?([^\]|]+)\]\]`;
  const row = new RegExp(String.raw`\|${link} ${link}(\*?)[^\n]*\n\|[^\n]*\n\|\$([\d,]+)[^\n]*\n\|\$([\d,]+)[^\n]*\n\|([^\n]+)`, 'g');
  const rows = [...block.matchAll(row)].map((m) => ({
    name: `${m[1]} ${m[2]}`,
    claimable: m[3] === '*',
    sell: dollars(m[4]),
    scrap: dollars(m[5]),
    robbery: clean(m[6]),
  }));
  return rows.length ? rows : null;
}

export async function fetchWikiSalvage(weekStart: Date): Promise<Salvage[] | null> {
  const json = (await (await get(SALVAGE_API)).json()) as { parse?: { wikitext?: { '*'?: string } } };
  return parseWikiSalvage(json.parse?.wikitext?.['*'] ?? '', weekStart);
}

// ── Chain ─────────────────────────────────────────────────────────────────────

async function get(url: string): Promise<Response> {
  const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res;
}

export const SOURCES: Source[] = [
  { name: 'Power Up Gaming', fetch: async (w) => parsePug((await (await get(PUG_API)).json()) as PugPost[], w) },
  { name: 'GTA Boss', fetch: async (w) => parseBoss(await (await get(BOSS_URL)).text(), w) },
];

/**
 * GTA Boss as second opinion: it alone says which salvage cars are claimable, and its prices
 * replace differing ones (Power Up listed a wrong Cinquemila price; GTA Boss matched the wiki).
 */
export function crossCheck(data: Weekly, boss: Weekly): void {
  data.salvage = boss.salvage;
  data.removed = boss.removed;
  data.prices = { ...data.prices, ...boss.prices };
  for (const d of data.discounts) {
    const other = boss.discounts.find((b) => b.name.toLowerCase() === d.name.toLowerCase() && b.pct === d.pct);
    if (other?.was && other.now) Object.assign(d, { was: other.was, now: other.now });
  }
}

/** First source that yields a usable week. `problems` explains why earlier ones were skipped. */
export async function fetchWeekly(
  weekStart: Date,
  sources: Source[] = SOURCES,
): Promise<{ data: Weekly | null; problems: string[] }> {
  const problems: string[] = [];
  for (const source of sources) {
    try {
      const data = await source.fetch(weekStart);
      if (data) return { data, problems };
      problems.push(`${source.name}: no usable data for this week`);
    } catch (err) {
      problems.push(`${source.name}: ${(err as Error).message}`);
    }
  }
  return { data: null, problems };
}
