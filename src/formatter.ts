import type { Article } from './fetcher';

export interface DiscordEmbed {
  title?: string;
  url?: string;
  description?: string;
  color: number;
  timestamp?: string;
  image?: { url: string };
  author?: { name: string; icon_url: string };
  footer?: { text: string };
}

const ROCKSTAR_GOLD = 0xfcb82a;
const ROCKSTAR_ICON = 'https://www.rockstargames.com/favicon.ico';
const MAX_TITLE = 256;
const MAX_DESC = 4000;
const MAX_EXTRA_IMAGES = 4;

function safeIso(raw: string): string | undefined {
  try {
    const d = new Date(raw);
    return isNaN(d.getTime()) ? undefined : d.toISOString();
  } catch {
    return undefined;
  }
}

function isHttpUrl(raw: string | null | undefined): raw is string {
  if (!raw) return false;
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

function sanitize(text: string): string {
  // Strip control characters except newline/tab that Discord accepts
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
}

function truncate(text: string, max: number, readMoreUrl: string): string {
  const safe = sanitize(text);
  if (safe.length <= max) return safe;
  return `${safe.slice(0, max - 30)}...\n\n[Read more](${readMoreUrl})`;
}

export function formatArticleEmbeds(article: Article): DiscordEmbed[] {
  const embeds: DiscordEmbed[] = [];

  const bodyText = article.fullText?.trim() || article.excerpt.trim();
  const description = truncate(
    bodyText || `[View article on Rockstar Newswire](${article.url})`,
    MAX_DESC,
    article.url,
  );

  const heroImage = isHttpUrl(article.imageUrl)
    ? article.imageUrl
    : (article.allImages ?? []).find(isHttpUrl) ?? null;

  const main: DiscordEmbed = {
    title: article.title.slice(0, MAX_TITLE),
    url: article.url,
    description,
    color: ROCKSTAR_GOLD,
    author: { name: 'Rockstar Newswire', icon_url: ROCKSTAR_ICON },
    footer: { text: 'GTA Online | Rockstar Games' },
  };

  const ts = safeIso(article.publishedAt);
  if (ts) main.timestamp = ts;
  if (heroImage) main.image = { url: heroImage };

  embeds.push(main);

  // Additional embeds for extra images from the article body
  const extra = (article.allImages ?? [])
    .filter((img) => isHttpUrl(img) && img !== heroImage)
    .slice(0, MAX_EXTRA_IMAGES);

  for (const imgUrl of extra) {
    embeds.push({ color: ROCKSTAR_GOLD, image: { url: imgUrl } });
  }

  return embeds;
}
