import type { Article, ArticleSection } from './fetcher';

export interface DiscordEmbed {
  title?: string;
  url?: string;
  description?: string;
  color?: number;
  timestamp?: string;
  image?: { url: string };
  author?: { name: string; icon_url: string };
  footer?: { text: string };
}

const ROCKSTAR_GOLD = 0xfcb82a;
const ROCKSTAR_ICON = 'https://www.rockstargames.com/favicon.ico';
const MAX_TITLE = 256;
const MAX_EMBED_DESC = 4000;
const MAX_EMBEDS_PER_MSG = 10;
const MAX_MSG_CHARS = 6000;

function safeIso(raw: string): string | undefined {
  try {
    const d = new Date(raw);
    return isNaN(d.getTime()) ? undefined : d.toISOString();
  } catch {
    return undefined;
  }
}

function formatReadableDate(raw: string): string | null {
  try {
    const d = new Date(raw);
    if (isNaN(d.getTime())) return null;
    const months = [
      'January', 'February', 'March', 'April', 'May', 'June',
      'July', 'August', 'September', 'October', 'November', 'December',
    ];
    return `${months[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
  } catch {
    return null;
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

function normalizeUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const normalized = encodeURI(decodeURI(raw));
    new URL(normalized);
    return normalized;
  } catch {
    return null;
  }
}

function cleanTitle(raw: string): string {
  return raw
    .replace(/^(GTA Online|Grand Theft Auto Online)\s*[:–\-]?\s*/i, '')
    .replace(/[A-Z][a-z]+ \d{1,2},?\s*\d{4}\s*/g, '')
    .trim();
}

// Bold multipliers like "4X", "2X", "3.5X" and discount phrases like "50% off"
function applyBoldFormatting(text: string): string {
  return text
    .replace(/\b(\d+(?:\.\d+)?[Xx])\b/g, '**$1**')
    .replace(/\b(\d+(?:\.\d+)?%\s*off)\b/gi, (m) => `**${m}**`);
}

function splitTextChunks(text: string, chunkSize: number): string[] {
  if (text.length <= chunkSize) return [text];

  const paragraphs = text.split('\n\n').map((p) => p.trim()).filter(Boolean);
  const chunks: string[] = [];
  let current = '';

  for (const para of paragraphs) {
    const candidate = current ? `${current}\n\n${para}` : para;
    if (candidate.length <= chunkSize) {
      current = candidate;
    } else {
      if (current) chunks.push(current);
      if (para.length > chunkSize) {
        let rem = para;
        while (rem.length > chunkSize) {
          chunks.push(rem.slice(0, chunkSize));
          rem = rem.slice(chunkSize);
        }
        current = rem;
      } else {
        current = para;
      }
    }
  }
  if (current) chunks.push(current);
  return chunks.length ? chunks : [text.slice(0, chunkSize)];
}

function embedCharCount(e: DiscordEmbed): number {
  return (e.title?.length ?? 0) +
    (e.description?.length ?? 0) +
    (e.author?.name.length ?? 0) +
    (e.footer?.text.length ?? 0);
}

function packMessages(embeds: DiscordEmbed[]): DiscordEmbed[][] {
  const messages: DiscordEmbed[][] = [];
  let batch: DiscordEmbed[] = [];
  let charCount = 0;

  for (const embed of embeds) {
    const len = embedCharCount(embed);
    if (batch.length > 0 && (charCount + len > MAX_MSG_CHARS || batch.length >= MAX_EMBEDS_PER_MSG)) {
      messages.push(batch);
      batch = [];
      charCount = 0;
    }
    batch.push(embed);
    charCount += len;
  }

  if (batch.length > 0) messages.push(batch);
  return messages;
}

function buildSectionEmbeds(
  article: Article,
  sections: ArticleSection[],
  title: string,
  readableDate: string | null,
  heroImageUrl: string | null,
  breadcrumb: string,
): DiscordEmbed[] {
  const allEmbeds: DiscordEmbed[] = [];
  let metadataAssigned = false;

  for (const section of sections) {
    // Resolve image: use section's own, or fall back to hero for the very first section
    const rawImg = section.image ?? (!metadataAssigned ? (article.imageUrl ?? null) : null);
    const sectionImg = normalizeUrl(rawImg);

    const hasImage = sectionImg !== null;
    const hasText = section.text.trim().length > 0;

    if (!hasImage && !hasText) continue;

    // IMAGE EMBED — always comes first so image appears above the text
    if (hasImage) {
      allEmbeds.push({ color: ROCKSTAR_GOLD, image: { url: sectionImg! } });
    }

    // TEXT EMBED
    if (hasText) {
      const processedText = applyBoldFormatting(sanitize(section.text));
      const descParts: string[] = [];

      if (!metadataAssigned) {
        // Breadcrumb + date as -# subtext above the body
        if (breadcrumb) descParts.push(`-# ${breadcrumb}`);
        if (readableDate) descParts.push(`-# ${readableDate}`);
      }

      descParts.push(processedText);
      const fullDesc = descParts.join('\n');

      const chunks = splitTextChunks(fullDesc, MAX_EMBED_DESC);

      chunks.forEach((chunk, chunkIdx) => {
        const embed: DiscordEmbed = { color: ROCKSTAR_GOLD };
        if (chunk) embed.description = chunk;

        if (!metadataAssigned && chunkIdx === 0) {
          embed.title = title;
          embed.url = article.url;
          embed.author = { name: 'Rockstar Newswire', icon_url: ROCKSTAR_ICON };
          embed.footer = { text: 'GTA Online | Rockstar Games' };
          const ts = safeIso(article.publishedAt);
          if (ts) embed.timestamp = ts;
          metadataAssigned = true;
        }

        allEmbeds.push(embed);
      });
    } else if (!metadataAssigned) {
      // Section is image-only but it's first — put metadata on the image embed
      // by modifying the embed we just pushed
      const imgEmbed = allEmbeds[allEmbeds.length - 1];
      imgEmbed.title = title;
      imgEmbed.url = article.url;
      imgEmbed.author = { name: 'Rockstar Newswire', icon_url: ROCKSTAR_ICON };
      imgEmbed.footer = { text: 'GTA Online | Rockstar Games' };
      const ts = safeIso(article.publishedAt);
      if (ts) imgEmbed.timestamp = ts;
      // Add breadcrumb + date as description on the image embed if available
      const metaParts: string[] = [];
      if (breadcrumb) metaParts.push(`-# ${breadcrumb}`);
      if (readableDate) metaParts.push(`-# ${readableDate}`);
      if (metaParts.length) imgEmbed.description = metaParts.join('\n');
      metadataAssigned = true;
    }
  }

  // If nothing was assigned metadata (e.g. no sections at all), add a minimal embed
  if (!metadataAssigned && allEmbeds.length === 0) {
    const metaParts: string[] = [];
    if (breadcrumb) metaParts.push(`-# ${breadcrumb}`);
    if (readableDate) metaParts.push(`-# ${readableDate}`);
    metaParts.push(`[View full article on Rockstar Newswire](${article.url})`);
    allEmbeds.push({
      title,
      url: article.url,
      description: metaParts.join('\n'),
      color: ROCKSTAR_GOLD,
      author: { name: 'Rockstar Newswire', icon_url: ROCKSTAR_ICON },
      footer: { text: 'GTA Online | Rockstar Games' },
      ...(heroImageUrl ? { image: { url: heroImageUrl } } : {}),
    });
  }

  return allEmbeds;
}

export function formatArticleMessages(article: Article): DiscordEmbed[][] {
  const title = (cleanTitle(article.title) || article.title).slice(0, MAX_TITLE);
  const readableDate = formatReadableDate(article.publishedAt);
  const heroImageUrl = normalizeUrl(article.imageUrl);

  // Breadcrumb from listing-page tags (e.g. ["GTA Online","Content Updates"] → "Newswire / GTA Online / Content Updates")
  const breadcrumb = article.tags.length > 0 ? `Newswire / ${article.tags.join(' / ')}` : 'Newswire';

  const sections = article.sections ?? [];
  const allEmbeds = buildSectionEmbeds(article, sections, title, readableDate, heroImageUrl, breadcrumb);
  const messages = packMessages(allEmbeds);

  const withImages = allEmbeds.filter((e) => e.image).length;
  console.log(
    `  Sections: ${sections.length}, embeds: ${allEmbeds.length} (${withImages} with image), messages: ${messages.length}`,
  );

  return messages;
}
