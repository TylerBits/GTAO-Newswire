import type { Article } from './fetcher';

// ── Discord Embed types ───────────────────────────────────────────────────────

export interface DiscordEmbed {
  title?: string;
  description?: string;
  url?: string;
  color?: number;
  timestamp?: string;
  author?: { name: string; icon_url?: string };
  image?: { url: string };
  footer?: { text: string };
}

// ── Constants ─────────────────────────────────────────────────────────────────

const ROCKSTAR_GOLD = 0xfcb82a;
const MAX_DESC = 4000;
const MAX_EMBEDS_PER_MSG = 10;

// ── Helpers ───────────────────────────────────────────────────────────────────

function safeIso(raw: string): string | undefined {
  try {
    const d = new Date(raw);
    return isNaN(d.getTime()) ? undefined : d.toISOString();
  } catch {
    return undefined;
  }
}

function sanitize(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
}

function normalizeUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    return encodeURI(decodeURI(raw));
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

function applyBold(text: string): string {
  return text
    .replace(/\b(\d+(?:\.\d+)?[Xx])\b/g, '**$1**')
    .replace(/\b(\d+(?:\.\d+)?%\s*off)\b/gi, (m) => `**${m}**`);
}

// ── Section text → embed description ─────────────────────────────────────────
//
// isFirst=true: skip leading `# title` (already in embed.title), render
// the next `## subtitle` as *italic*.
// Other sections: `# ` / `## ` headings → **bold heading**.

function sectionToDescription(rawText: string, isFirst: boolean): string {
  const paras = sanitize(rawText).split('\n\n').map((p) => p.trim()).filter(Boolean);
  const out: string[] = [];
  let prevSkippedTitle = false;

  for (const para of paras) {
    const isH1 = para.startsWith('# ');
    const isH2 = para.startsWith('## ');

    if (isFirst && isH1) {
      prevSkippedTitle = true;
      continue;
    }
    if (isH2 && prevSkippedTitle) {
      // Subtitle directly after article title → italic
      out.push(`*${para.slice(3).trim()}*`);
    } else if (isH1) {
      out.push(`**${para.slice(2).trim()}**`);
    } else if (isH2) {
      out.push(`**${para.slice(3).trim()}**`);
    } else {
      out.push(para);
    }
    prevSkippedTitle = false;
  }

  const full = applyBold(out.join('\n\n'));
  return full.length > MAX_DESC ? full.slice(0, MAX_DESC - 1) + '…' : full;
}

// ── Main export ───────────────────────────────────────────────────────────────
//
// Each section produces up to two embeds:
//   1. Image-only embed (comes FIRST, so image appears above text)
//   2. Text embed (author/title/timestamp on the first section)
//
// Messages are capped at MAX_EMBEDS_PER_MSG embeds each.

export function formatArticleMessages(article: Article): DiscordEmbed[][] {
  const title = (cleanTitle(article.title) || article.title).slice(0, 256);
  const breadcrumb = article.tags.length > 0
    ? `Newswire / ${article.tags.join(' / ')}`
    : 'Rockstar Newswire';
  const timestamp = safeIso(article.publishedAt);

  const allEmbeds: DiscordEmbed[] = [];
  let headerSet = false;

  for (const section of article.sections ?? []) {
    const imgUrl = normalizeUrl(section.image);
    const hasText = section.text.trim().length > 0;

    if (!headerSet) {
      // First section: one embed with title metadata + body text + image (at bottom)
      allEmbeds.push({
        color: ROCKSTAR_GOLD,
        author: { name: breadcrumb },
        title,
        url: article.url,
        timestamp,
        description: hasText ? sectionToDescription(section.text, true) : undefined,
        image: imgUrl ? { url: imgUrl } : undefined,
      });
      headerSet = true;
    } else {
      // Subsequent sections: one embed per section — text + image together
      if (hasText || imgUrl) {
        allEmbeds.push({
          color: ROCKSTAR_GOLD,
          description: hasText ? sectionToDescription(section.text, false) : undefined,
          image: imgUrl ? { url: imgUrl } : undefined,
        });
      }
    }
  }

  // Fallback: no sections scraped
  if (!headerSet) {
    const heroUrl = normalizeUrl(article.imageUrl);
    if (heroUrl) allEmbeds.push({ color: ROCKSTAR_GOLD, image: { url: heroUrl } });
    allEmbeds.push({
      color: ROCKSTAR_GOLD,
      author: { name: breadcrumb },
      title,
      url: article.url,
      timestamp,
      description: `[View full article on Rockstar Newswire](${article.url})`,
    });
  }

  // Footer on the last embed
  if (allEmbeds.length > 0) {
    allEmbeds[allEmbeds.length - 1].footer = { text: 'GTA Online | Rockstar Games' };
  }

  console.log(
    `  Embeds: ${allEmbeds.length} ` +
    `(${allEmbeds.filter((e) => e.image).length} images, ` +
    `${allEmbeds.filter((e) => e.description).length} text)`,
  );

  const messages: DiscordEmbed[][] = [];
  for (let i = 0; i < allEmbeds.length; i += MAX_EMBEDS_PER_MSG) {
    messages.push(allEmbeds.slice(i, i + MAX_EMBEDS_PER_MSG));
  }
  return messages;
}
