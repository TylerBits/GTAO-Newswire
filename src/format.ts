// Components V2 builder: one container per section, one card per discounted car.
import type { Article } from './fetcher';
import { fetchVehicleInfo, lookupVehicleLink, vehicleWikiUrl } from './prices';
import type { Discount, Salvage, Weekly } from './sources';

type Media = { media: { url: string } };
export type Child = { type: 10; content: string } | { type: 12; items: Media[] };
export interface Container {
  type: 17;
  accent_color: number;
  components: Child[];
}

export interface Car extends Discount {
  url?: string;
  image?: string | null;
  cls?: string;
}

const ORANGE = 0xf39200;
const MAX_CHARS = 4000;
const MAX_COMPONENTS = 40;
const ESC = '\u001b';

const text = (content: string): Child => ({ type: 10, content });
const gallery = (url: string): Child => ({ type: 12, items: [{ media: { url: encodeURI(decodeURI(url)) } }] });
const box = (...components: Child[]): Container => ({ type: 17, accent_color: ORANGE, components });
const money = (n: number): string => `$${n.toLocaleString('en-US')}`;
const ansi = (line: string): Child => text(`\`\`\`ansi\n${line}\n\`\`\``);

/** Adds wiki link, picture and any missing price. Non-vehicles pass through untouched. */
export async function withVehicleInfo(discounts: Discount[]): Promise<Car[]> {
  const cars: Car[] = [];
  for (const d of discounts) {
    if (d.was === undefined && !lookupVehicleLink(d.name)) {
      cars.push(d);
      continue;
    }
    const info = await fetchVehicleInfo(d.name).catch(() => ({ price: null, image: null, cls: undefined }));
    const was = d.was ?? info.price ?? undefined;
    cars.push({
      ...d,
      was,
      now: d.now ?? (was === undefined ? undefined : Math.round(was * (1 - d.pct / 100))),
      url: vehicleWikiUrl(d.name),
      image: info.image,
      cls: info.cls,
    });
  }
  return cars;
}

function carCard(c: Car): Container {
  const name = c.url ? `[${c.name}](${c.url})` : c.name;
  const parts: Child[] = c.image ? [gallery(c.image)] : [];
  parts.push(text(`## ${name}${c.cls ? ` (${c.cls})` : ''} – ${c.pct}% off`));
  if (c.was && c.now) {
    parts.push(ansi(`Original: ${ESC}[1;31m${money(c.was)}${ESC}[0m`));
    parts.push(ansi(`Price After: ${ESC}[1;32m${money(c.now)}${ESC}[0m        Saved: 🏷️${ESC}[1;33m${money(c.was - c.now)}${ESC}[0m`));
  }
  return box(...parts);
}

/** Podium and prize ride: the car itself, with its picture. */
export interface Showcase {
  label: string;
  name: string;
  url?: string;
  image?: string | null;
  cls?: string;
  note?: string;
  price?: number;
}

export async function showcaseCars(data: Weekly): Promise<Showcase[]> {
  const out: Showcase[] = [];
  for (const [label, items] of data.extras) {
    if (label !== 'Podium Vehicle' && label !== 'Prize Ride') continue;
    for (const name of items) {
      const info = await fetchVehicleInfo(name).catch(() => ({ image: null, cls: undefined }));
      const note = label === 'Prize Ride' ? data.prizeTask : 'Spin the Lucky Wheel at the Diamond Casino';
      // No wiki price fallback: it can return the story-mode price.
      out.push({ label, name, url: vehicleWikiUrl(name), image: info.image, cls: info.cls, note, price: data.prices?.[name] });
    }
  }
  return out;
}

function showcaseCard(c: Showcase): Container {
  const title = `## ${c.label}\n### [${c.name}](${c.url})${c.cls ? ` (${c.cls})` : ''}${c.price ? `\nPrice: **${money(c.price)}**` : ''}${c.note ? `\n${c.note}` : ''}`;
  return box(...(c.image ? [gallery(c.image)] : []), text(title));
}

export const SHOPS = ['Premium Deluxe Motorsport', 'Luxury Autos'];

/** One box per car shop: every car with picture, price and whether it is a removed vehicle. */
export async function shopBoxes(data: Weekly): Promise<Container[]> {
  const boxes: Container[] = [];
  for (const [label, names] of data.extras) {
    if (!SHOPS.includes(label)) continue;
    const parts: Child[] = [text(`## ${label}`)];
    for (const name of names) {
      const info = await fetchVehicleInfo(name).catch(() => ({ image: null, cls: undefined }));
      // Source price only: the wiki can return the story-mode price.
      const price = data.prices?.[name];
      const sale = data.discounts.find((d) => d.name === name);
      const cost = !price
        ? 'Price not available'
        : sale?.now
          ? `Price: ~~${money(price)}~~ **${money(sale.now)}** (${sale.pct}% off)`
          : `Price: **${money(price)}**`;
      const status = !data.removed ? 'Removed status not available' : data.removed.includes(name) ? '🚫 Removed vehicle' : '✅ Not removed';
      if (info.image) parts.push(gallery(info.image));
      parts.push(text(`### [${name}](${vehicleWikiUrl(name)})${info.cls ? ` (${info.cls})` : ''}\n${cost}\n${status}`));
    }
    boxes.push(box(...parts));
  }
  return boxes;
}

const CLAIM_FEE = '$20,000 ($10,000 with a Document Forgery Office)';

/** A weekly multiplier on salvage values. Income and tow truck boosts do not change them. */
export function salvageMultiplier(bonuses: string[]): number {
  for (const b of bonuses) {
    const [, mult, what = ''] = b.match(/^\*\*(\d+)X\*\* (.*)$/) ?? [];
    if (mult && /salvage/i.test(what) && !/tow|income|daily/i.test(what)) return Number(mult);
  }
  return 1;
}

export interface SalvageCar extends Salvage {
  url?: string;
  image?: string | null;
}

/** Claimable cars also get a picture and link. */
export async function salvageCars(rows: Salvage[]): Promise<SalvageCar[]> {
  const out: SalvageCar[] = [];
  for (const row of rows) {
    if (!row.claimable) {
      out.push(row);
      continue;
    }
    const info = await fetchVehicleInfo(row.name).catch(() => ({ image: null }));
    out.push({ ...row, url: vehicleWikiUrl(row.name), image: info.image });
  }
  return out;
}

export function salvageBoxes(data: Weekly, cars: SalvageCar[], names: string[]): Container[] {
  if (!cars.length) {
    return [box(text(`## Salvage Yard\n${names.map((n) => `- ${n}`).join('\n')}\n-# Values and claimable status not available yet.`))];
  }
  const mult = salvageMultiplier(data.bonuses);
  const value = (label: string, n?: number) => (n ? `${label} **${money(n * mult)}**` : `${label} not available`);
  const lines = cars.map(
    (c) =>
      `- **${c.name}**${c.robbery ? ` (${c.robbery})` : ''}: ${c.claimable ? '✅ CLAIMABLE' : '❌ not claimable'}\n  ${value('Sell', c.sell)} · ${value('Salvage', c.scrap)}`,
  );
  const boost = mult > 1 ? `\n🔥 **${mult}X this week**, included in the values below.` : '';
  return [
    box(text(`## Salvage Yard${boost}\n${lines.join('\n')}`)),
    ...cars
      .filter((c) => c.claimable)
      .map((c) => {
        const price = data.prices?.[c.name];
        const details = [
          `## ✅ Claimable: [${c.name}](${c.url})`,
          price ? `Full price: **${money(price)}**` : null,
          `Claim fee: **${CLAIM_FEE}**`,
          value('Sell value:', c.sell),
          value('Salvage value:', c.scrap),
        ];
        return box(...(c.image ? [gallery(c.image)] : []), text(details.filter(Boolean).join('\n')));
      }),
  ];
}

/** Packs containers into as few messages as Discord's per-message limits allow. */
export function splitMessages(containers: Container[]): Container[][] {
  const count = (c: Container) => 1 + c.components.length;
  const chars = (c: Container) => c.components.reduce((n, x) => n + (x.type === 10 ? x.content.length : 0), 0);
  const messages: Container[][] = [];
  let components = 0;
  let length = 0;
  for (const c of containers) {
    if (!messages.length || components + count(c) > MAX_COMPONENTS || length + chars(c) > MAX_CHARS) {
      messages.push([]);
      components = 0;
      length = 0;
    }
    messages[messages.length - 1].push(c);
    components += count(c);
    length += chars(c);
  }
  return messages;
}

export function buildMessages(opts: {
  weekStart: Date;
  article: Article | null;
  data: Weekly | null;
  cars: Car[];
  showcase: Showcase[];
  salvage: SalvageCar[];
  shops: Container[];
}): Container[][] {
  const { weekStart, article, data, cars, showcase, salvage, shops } = opts;
  const date = weekStart.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  const title = article ? `[${article.title}](${article.url})` : 'GTA Online Weekly Update';
  const header = box(...(article?.imageUrl ? [gallery(article.imageUrl)] : []), text(`# ${title}\n-# Week of ${date}`));

  if (!data) {
    return splitMessages([header, box(text('The full list is not available yet. This message will update when it is.'))]);
  }

  const list = (items: string[]) => items.map((i) => `- ${i}`).join('\n');
  // Highest original price first. Upgrades and properties have no card, so they are listed as text.
  const vehicles = cars.filter((c) => c.url).sort((a, b) => (b.was ?? 0) - (a.was ?? 0));
  const others = cars.filter((c) => !c.url).map((c) => `**${c.pct}% off** ${c.name}`);
  const credit = [`Weekly data: [${data.source}](<${data.url}>)`, article && `[Rockstar Newswire](<${article.url}>)`]
    .filter(Boolean)
    .join(' · ');

  const containers = [
    header,
    box(text(`## Bonuses\n${list(data.bonuses)}`)),
    box(text(`## Discounts${others.length ? `\n${list(others)}` : ''}`)),
    ...vehicles.map(carCard),
    ...showcase.map(showcaseCard),
    ...shops,
    ...data.extras
      .filter(([label]) => label !== 'Podium Vehicle' && label !== 'Prize Ride' && !SHOPS.includes(label))
      .flatMap(([label, items]) => (label === 'Salvage Yard' ? salvageBoxes(data, salvage, items) : [box(text(`## ${label}\n${list(items)}`))])),
  ];
  // Credit goes inside the last box, so it never ends up alone in its own message.
  containers[containers.length - 1].components.push(text(`-# ${credit}`));
  return splitMessages(containers);
}
