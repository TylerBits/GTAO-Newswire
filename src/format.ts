// Components V2 builder: one container per section, one card per discounted car.
import type { Article } from './fetcher';
import { fetchVehicleInfo, lookupVehicleLink, vehicleWikiUrl } from './prices';
import type { Discount, Weekly } from './sources';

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
}

export async function showcaseCars(data: Weekly): Promise<Showcase[]> {
  const out: Showcase[] = [];
  for (const [label, items] of data.extras) {
    if (label !== 'Podium Vehicle' && label !== 'Prize Ride') continue;
    for (const name of items) {
      const info = await fetchVehicleInfo(name).catch(() => ({ image: null, cls: undefined }));
      const note = label === 'Prize Ride' ? data.prizeTask : 'Spin the Lucky Wheel at the Diamond Casino';
      out.push({ label, name, url: vehicleWikiUrl(name), image: info.image, cls: info.cls, note });
    }
  }
  return out;
}

function showcaseCard(c: Showcase): Container {
  const title = `## ${c.label}\n### [${c.name}](${c.url})${c.cls ? ` (${c.cls})` : ''}${c.note ? `\n${c.note}` : ''}`;
  return box(...(c.image ? [gallery(c.image)] : []), text(title));
}

function salvageBox(data: Weekly, names: string[]): Container {
  if (!data.salvage?.length) {
    return box(text(`## Salvage Yard\n${names.map((n) => `- ${n}`).join('\n')}\n-# Claimable status not available this week.`));
  }
  const lines = data.salvage.map((s) => {
    const status = s.claimable ? '✅ **CLAIMABLE, you can keep it**' : '❌ not claimable';
    return `- **${s.name}**${s.robbery ? ` (${s.robbery})` : ''}: ${status}`;
  });
  return box(text(`## Salvage Yard\n${lines.join('\n')}\n-# Claimable status from GTA Boss.`));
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
}): Container[][] {
  const { weekStart, article, data, cars, showcase } = opts;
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
    ...data.extras
      .filter(([label]) => label !== 'Podium Vehicle' && label !== 'Prize Ride')
      .map(([label, items]) => (label === 'Salvage Yard' ? salvageBox(data, items) : box(text(`## ${label}\n${list(items)}`)))),
  ];
  // Credit goes inside the last box, so it never ends up alone in its own message.
  containers[containers.length - 1].components.push(text(`-# ${credit}`));
  return splitMessages(containers);
}
