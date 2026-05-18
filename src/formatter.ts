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
const MAX_DESCRIPTION = 4000;

function safeIso(raw: string): string | undefined {
  try {
    const d = new Date(raw);
    if (isNaN(d.getTime())) return undefined;
    return d.toISOString();
  } catch {
    return undefined;
  }
}

function safeHttpUrl(raw: string | null): string | undefined {
  if (!raw) return undefined;
  try {
    const u = new URL(raw);
    if (u.protocol === 'http:' || u.protocol === 'https:') return raw;
  } catch {
    // relative or malformed
  }
  return undefined;
}

export function formatEmbed(article: Article): DiscordEmbed {
  const title = article.title.slice(0, MAX_TITLE);

  let description = article.excerpt.trim();
  if (description.length > MAX_DESCRIPTION) {
    description = `${description.slice(0, MAX_DESCRIPTION - 20)}...\n\n[Read more](${article.url})`;
  } else if (!description) {
    description = `[View the full article on Rockstar Newswire](${article.url})`;
  }

  const embed: DiscordEmbed = {
    title,
    url: article.url,
    description,
    color: ROCKSTAR_GOLD,
    author: {
      name: 'Rockstar Newswire',
      icon_url: ROCKSTAR_ICON,
    },
    footer: {
      text: 'GTA Online | Rockstar Games',
    },
  };

  const ts = safeIso(article.publishedAt);
  if (ts) embed.timestamp = ts;

  const imgUrl = safeHttpUrl(article.imageUrl);
  if (imgUrl) embed.image = { url: imgUrl };

  return embed;
}
