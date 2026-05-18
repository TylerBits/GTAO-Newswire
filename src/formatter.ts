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

// Strip "GTA Online" or "Grand Theft Auto Online" category prefix from article titles.
// These appear as leading text when the heading concatenates category + date + title.
function cleanTitle(raw: string): string {
  return raw
    .replace(/^(GTA Online|Grand Theft Auto Online)\s*[:–\-]?\s*/i, '')
    .replace(/[A-Z][a-z]+ \d{1,2},?\s*\d{4}\s*/g, '') // strip embedded date strings
    .trim();
}

// Split text on paragraph boundaries (double newlines), keeping each chunk ≤ chunkSize.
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

// Pack embeds into message batches: ≤10 embeds and ≤6000 total text chars per message.
// image.url is exempt from the 6000-char budget per Discord spec.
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
): DiscordEmbed[] {
  const allEmbeds: DiscordEmbed[] = [];
  let isFirst = true;

  for (const section of sections) {
    const rawText = sanitize(section.text ?? '');
    const descParts: string[] = [];
    if (isFirst && readableDate) descParts.push(`-# ${readableDate}`);
    if (rawText) descParts.push(rawText);

    const fullDesc = descParts.join('\n\n');
    const chunks = fullDesc ? splitTextChunks(fullDesc, MAX_EMBED_DESC) : [];

    // Image: use section's own image; first section falls back to hero from listing
    const sectionImg = normalizeUrl(section.image) ?? (isFirst ? heroImageUrl : null);

    if (chunks.length === 0 && !sectionImg) continue; // nothing to show

    const textChunks = chunks.length > 0 ? chunks : [''];

    textChunks.forEach((chunk, chunkIdx) => {
      const embed: DiscordEmbed = { color: ROCKSTAR_GOLD };

      if (chunk) embed.description = chunk;

      // Image attached only to first chunk of this section
      if (chunkIdx === 0 && sectionImg) embed.image = { url: sectionImg };

      if (isFirst && chunkIdx === 0) {
        embed.title = title;
        embed.url = article.url;
        embed.author = { name: 'Rockstar Newswire', icon_url: ROCKSTAR_ICON };
        embed.footer = { text: 'GTA Online | Rockstar Games' };
        const ts = safeIso(article.publishedAt);
        if (ts) embed.timestamp = ts;
      }

      allEmbeds.push(embed);
    });

    isFirst = false;
  }

  return allEmbeds;
}

// Returns array of message batches; each batch is one POST to the webhook.
export function formatArticleMessages(article: Article): DiscordEmbed[][] {
  const title = cleanTitle(article.title).slice(0, MAX_TITLE) || article.title.slice(0, MAX_TITLE);
  const readableDate = formatReadableDate(article.publishedAt);
  const heroImageUrl = normalizeUrl(article.imageUrl);

  const sections = article.sections ?? [];

  let allEmbeds: DiscordEmbed[];

  if (sections.length > 0) {
    allEmbeds = buildSectionEmbeds(article, sections, title, readableDate, heroImageUrl);
  } else {
    // Fallback: no section data, build a single embed from whatever text we have
    const bodyText = sanitize(article.allImages ? '' : '');
    const descParts: string[] = [];
    if (readableDate) descParts.push(`-# ${readableDate}`);
    descParts.push(`[View full article on Rockstar Newswire](${article.url})`);

    const chunks = splitTextChunks(descParts.join('\n\n'), MAX_EMBED_DESC);
    allEmbeds = chunks.map((chunk, i) => {
      const embed: DiscordEmbed = { description: chunk, color: ROCKSTAR_GOLD };
      if (i === 0) {
        embed.title = title;
        embed.url = article.url;
        embed.author = { name: 'Rockstar Newswire', icon_url: ROCKSTAR_ICON };
        embed.footer = { text: 'GTA Online | Rockstar Games' };
        const ts = safeIso(article.publishedAt);
        if (ts) embed.timestamp = ts;
        if (heroImageUrl) embed.image = { url: heroImageUrl };
      }
      return embed;
    });
  }

  const messages = packMessages(allEmbeds);

  const withImages = allEmbeds.filter((e) => e.image).length;
  console.log(
    `  Sections: ${sections.length}, embeds: ${allEmbeds.length} (${withImages} with image), messages: ${messages.length}`,
  );

  return messages;
}
