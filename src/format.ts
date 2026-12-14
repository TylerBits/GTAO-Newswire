// Components V2 builder: one short container.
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
}

const ORANGE = 0xf39200;
const MAX_CHARS = 4000;

const text = (content: string): Child => ({ type: 10, content });
const gallery = (urls: string[]): Child => ({ type: 12, items: urls.map((url) => ({ media: { url: encodeURI(decodeURI(url)) } })) });
const money = (n: number): string => `$${n.toLocaleString('en-US')}`;

/** Adds wiki link, picture and any missing price. Non-vehicles pass through untouched. */
export async function withVehicleInfo(discounts: Discount[]): Promise<Car[]> {
  const cars: Car[] = [];
  for (const d of discounts) {
    if (d.was === undefined && !lookupVehicleLink(d.name)) {
      cars.push(d);
      continue;
    }
    const info = await fetchVehicleInfo(d.name).catch(() => ({ price: null, image: null }));
    const was = d.was ?? info.price ?? undefined;
    cars.push({
      ...d,
      was,
      now: d.now ?? (was === undefined ? undefined : Math.round(was * (1 - d.pct / 100))),
      url: vehicleWikiUrl(d.name),
      image: info.image,
    });
  }
  return cars;
}

function discountText(cars: Car[], links: boolean): string {
  const tiers = [...new Set(cars.map((c) => c.pct))].sort((a, b) => b - a);
  return tiers
    .map((pct) => {
      const lines = cars
        .filter((c) => c.pct === pct)
        .sort((a, b) => (b.was ?? 0) - (a.was ?? 0))
        .map((c) => {
          const name = links && c.url ? `[${c.name}](${c.url})` : c.name;
          return c.was && c.now ? `- ${name} ~~${money(c.was)}~~ **${money(c.now)}**` : `- ${name}`;
        });
      return `**${pct}% off**\n${lines.join('\n')}`;
    })
    .join('\n');
}

export function buildMessage(opts: {
  weekStart: Date;
  article: Article | null;
  data: Weekly | null;
  cars: Car[];
}): Container[] {
  const { weekStart, article, data, cars } = opts;
  const date = weekStart.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  const title = article ? `[${article.title}](${article.url})` : 'GTA Online Weekly Update';
  const head: Child[] = [];
  if (article?.imageUrl) head.push(gallery([article.imageUrl]));
  head.push(text(`## ${title}\n-# Week of ${date}`));

  const wrap = (components: Child[]): Container[] => [{ type: 17, accent_color: ORANGE, components }];

  if (!data) {
    return wrap([...head, text('The full list is not available yet. This message will update when it is.')]);
  }

  const images = cars.flatMap((c) => (c.image ? [c.image] : []));
  const galleries: Child[] = [];
  for (let i = 0; i < images.length; i += 10) galleries.push(gallery(images.slice(i, i + 10)));

  const credit = [`Weekly data: [${data.source}](<${data.url}>)`, article && `[Rockstar Newswire](<${article.url}>)`]
    .filter(Boolean)
    .join(' · ');

  const build = (links: boolean, extras: Array<[string, string]>): Child[] => [
    ...head,
    text(`### Bonuses\n${data.bonuses.map((b) => `- ${b}`).join('\n')}`),
    text(`### Discounts\n${discountText(cars, links)}`),
    ...galleries,
    ...(extras.length ? [text(extras.map(([k, v]) => `**${k}:** ${v}`).join('\n'))] : []),
    text(`-# ${credit}`),
  ];

  // Discord caps a message at 4000 characters: drop car links first, then trailing extras.
  const size = (c: Child[]) => c.reduce((n, x) => n + (x.type === 10 ? x.content.length : 0), 0);
  let links = true;
  const extras = [...data.extras];
  let out = build(links, extras);
  while (size(out) > MAX_CHARS && (links || extras.length)) {
    if (links) links = false;
    else extras.pop();
    out = build(links, extras);
  }
  return wrap(out);
}
