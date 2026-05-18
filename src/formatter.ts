import type { Article } from './fetcher';

export interface DiscordEmbed {
  title: string;
  url: string;
  description: string;
  color: number;
  timestamp?: string;
  image?: { url: string };
  author: { name: string; icon_url: string };
  footer: { text: string };
}

const ROCKSTAR_GOLD = 0xfcb82a;
const ROCKSTAR_ICON = 'https://www.rockstargames.com/favicon.ico';
const MAX_TITLE = 256;
const DISCORD_DESC_LIMIT = 4096;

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
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
}

function truncate(text: string, readMoreUrl: string): string {
  const safe = sanitize(text);
  if (safe.length <= DISCORD_DESC_LIMIT) return safe;
  // Suffix length is URL-dependent; compute exactly so output is always ≤ 4096
  const suffix = `...\n\n[Read more](${readMoreUrl})`;
  return `${safe.slice(0, DISCORD_DESC_LIMIT - suffix.length)}${suffix}`;
}

export function formatArticleEmbeds(article: Article): DiscordEmbed[] {
  const bodyText = article.fullText?.trim() || article.excerpt.trim();
  const description = truncate(
    bodyText || `[View article on Rockstar Newswire](${article.url})`,
    article.url,
  );

  // Find a valid hero image URL
  const heroImage =
    [article.imageUrl, ...(article.allImages ?? [])]
      .filter(isHttpUrl)
      // Encode any unsafe characters Discord might reject
      .map((u) => {
        try {
          // Decode first to avoid double-encoding, then re-encode any unsafe chars
          const normalized = encodeURI(decodeURI(u));
          new URL(normalized); // validate final form
          return normalized;
        } catch {
          return null;
        }
      })
      .find((u): u is string => u !== null) ?? null;

  const embed: DiscordEmbed = {
    title: article.title.slice(0, MAX_TITLE),
    url: article.url,
    description,
    color: ROCKSTAR_GOLD,
    author: { name: 'Rockstar Newswire', icon_url: ROCKSTAR_ICON },
    footer: { text: 'GTA Online | Rockstar Games' },
  };

  const ts = safeIso(article.publishedAt);
  if (ts) embed.timestamp = ts;
  if (heroImage) embed.image = { url: heroImage };

  console.log(`  Embed image URL: ${heroImage ?? 'none'}`);
  console.log(`  Embed description length: ${description.length}`);

  return [embed];
}
