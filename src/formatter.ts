import type { Article } from './fetcher';

export interface DiscordEmbed {
  title: string;
  url: string;
  description: string;
  color: number;
  timestamp: string;
  image?: { url: string };
  author: { name: string; icon_url: string };
  footer: { text: string };
}

const ROCKSTAR_GOLD = 0xfcb82a;
const ROCKSTAR_ICON = 'https://www.rockstargames.com/favicon.ico';
const MAX_TITLE = 256;
const MAX_DESCRIPTION = 4000;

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
    timestamp: article.publishedAt,
    author: {
      name: 'Rockstar Newswire',
      icon_url: ROCKSTAR_ICON,
    },
    footer: {
      text: 'GTA Online | Rockstar Games',
    },
  };

  if (article.imageUrl) {
    embed.image = { url: article.imageUrl };
  }

  return embed;
}
