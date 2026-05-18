import type { Article } from './fetcher';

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

function normalizeUrl(raw: string): string | null {
  try {
    const normalized = encodeURI(decodeURI(raw));
    new URL(normalized);
    return normalized;
  } catch {
    return null;
  }
}

// Split on double-newline paragraph boundaries; force-split paragraphs > chunkSize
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
        // Force-split oversized paragraph at chunkSize boundaries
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

// Group embeds into message batches: ≤10 embeds, ≤6000 total text chars per message.
// image.url is exempt from the character count per Discord's spec.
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

// Returns an array of message batches; each batch is one POST to the webhook.
export function formatArticleMessages(article: Article): DiscordEmbed[][] {
  const bodyText = sanitize(article.fullText?.trim() || article.excerpt.trim());
  const textChunks = bodyText
    ? splitTextChunks(bodyText, MAX_EMBED_DESC)
    : [`[View full article on Rockstar Newswire](${article.url})`];

  // Collect and deduplicate valid image URLs
  const uniqueImages = [
    ...new Set(
      [article.imageUrl, ...(article.allImages ?? [])]
        .filter(isHttpUrl)
        .map(normalizeUrl)
        .filter((u): u is string => u !== null),
    ),
  ];
  const heroImage = uniqueImages[0] ?? null;
  const extraImages = uniqueImages.slice(1);

  // Build text embeds
  const textEmbeds: DiscordEmbed[] = textChunks.map((chunk, i) => {
    if (i === 0) {
      const embed: DiscordEmbed = {
        title: article.title.slice(0, MAX_TITLE),
        url: article.url,
        description: chunk,
        color: ROCKSTAR_GOLD,
        author: { name: 'Rockstar Newswire', icon_url: ROCKSTAR_ICON },
        footer: { text: 'GTA Online | Rockstar Games' },
      };
      const ts = safeIso(article.publishedAt);
      if (ts) embed.timestamp = ts;
      if (heroImage) embed.image = { url: heroImage };
      return embed;
    }
    // Continuation embeds — no url to avoid Discord deduplication
    return { description: chunk, color: ROCKSTAR_GOLD };
  });

  // Extra images as standalone embeds (0 text chars, free for the message budget)
  const imageEmbeds: DiscordEmbed[] = extraImages.map((url) => ({
    color: ROCKSTAR_GOLD,
    image: { url },
  }));

  const allEmbeds = [...textEmbeds, ...imageEmbeds];
  const messages = packMessages(allEmbeds);

  console.log(
    `  Chunks: ${textChunks.length}, extra images: ${extraImages.length}, ` +
    `messages: ${messages.length}, hero: ${heroImage ?? 'none'}`,
  );

  return messages;
}
