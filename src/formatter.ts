import type { Article } from './fetcher';

// ── Discord Components V2 types ───────────────────────────────────────────────

export interface TextComponent {
  type: 10;
  content: string;
}

export interface MediaGalleryComponent {
  type: 12;
  items: Array<{
    media: { url: string };
    description: string | null;
    spoiler: false;
  }>;
}

export type SectionComponent = TextComponent | MediaGalleryComponent;

export interface ContainerComponent {
  type: 17;
  accent_color: number;
  spoiler: false;
  components: SectionComponent[];
}

// ── Constants ─────────────────────────────────────────────────────────────────

export const COMPONENTS_V2_FLAG = 32768; // IS_COMPONENTS_V2 message flag
const ROCKSTAR_GOLD = 0xfcb82a;
const MAX_TEXT = 4000; // Discord TextDisplay max chars

// ── Helpers ───────────────────────────────────────────────────────────────────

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

// Bold multipliers (4X, 2.5X) and discounts (50% off)
function applyBoldFormatting(text: string): string {
  return text
    .replace(/\b(\d+(?:\.\d+)?[Xx])\b/g, '**$1**')
    .replace(/\b(\d+(?:\.\d+)?%\s*off)\b/gi, (m) => `**${m}**`);
}

function splitChunks(text: string, max: number): string[] {
  if (text.length <= max) return [text];
  const chunks: string[] = [];
  let remaining = text;
  while (remaining.length > max) {
    // Try to break at a double-newline within the limit
    const boundary = remaining.lastIndexOf('\n\n', max);
    const cut = boundary > 0 ? boundary : max;
    chunks.push(remaining.slice(0, cut).trimEnd());
    remaining = remaining.slice(cut).trimStart();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

function txt(content: string): TextComponent {
  return { type: 10, content };
}

function mediaGallery(url: string): MediaGalleryComponent {
  return { type: 12, items: [{ media: { url }, description: null, spoiler: false }] };
}

// ── Section text → TextDisplay components ────────────────────────────────────
//
// For the first text section (isFirst=true), `meta` provides the article-level
// header block (breadcrumb, title, date) which is prepended.
// In this section:  # lines = article title (skip, already in meta)
//                  ## / ### lines immediately after title = italic subtitle
// In other sections: # / ## lines = section headers

interface FirstSectionMeta {
  title: string;
  breadcrumb: string;
  date: string | null;
}

function sectionTextToComponents(
  rawText: string,
  isFirst: boolean,
  meta: FirstSectionMeta | null,
): TextComponent[] {
  const text = sanitize(rawText);
  const components: TextComponent[] = [];

  // Prepend article-level header block
  if (meta) {
    if (meta.breadcrumb) components.push(txt(`-# ${meta.breadcrumb}`));
    components.push(txt(`# ${meta.title}`));
  }

  const paragraphs = text.split('\n\n').map((p) => p.trim()).filter(Boolean);
  let prevWasHeaderOrTitle = meta !== null; // true after we've just added # title
  let dateInserted = !meta?.date;
  const bodyBuffer: string[] = [];

  function flushBody() {
    if (!bodyBuffer.length) return;
    const full = applyBoldFormatting(bodyBuffer.join('\n\n'));
    splitChunks(full, MAX_TEXT).forEach((chunk) => components.push(txt(chunk)));
    bodyBuffer.length = 0;
  }

  function insertDateIfNeeded() {
    if (!dateInserted && meta?.date) {
      components.push(txt(`-# ${meta.date}`));
      dateInserted = true;
    }
  }

  for (const para of paragraphs) {
    const isH1 = para.startsWith('# ');
    const isH2orH3 = para.startsWith('## ') || para.startsWith('### ');

    if (isH1) {
      if (isFirst) {
        // Article title — already added via meta, skip duplicate
        prevWasHeaderOrTitle = true;
      } else {
        flushBody();
        components.push(txt(para));
        prevWasHeaderOrTitle = true;
      }
    } else if (isH2orH3) {
      flushBody();
      const headingText = para.replace(/^#+\s*/, '');
      if (prevWasHeaderOrTitle) {
        // Subtitle directly after title → italic
        components.push(txt(`*${headingText}*`));
        insertDateIfNeeded();
        prevWasHeaderOrTitle = false;
      } else {
        // Mid-section subheader → section header
        components.push(txt(`# ${headingText}`));
        prevWasHeaderOrTitle = true;
      }
    } else {
      // Body paragraph
      insertDateIfNeeded();
      bodyBuffer.push(para);
      prevWasHeaderOrTitle = false;
    }
  }

  flushBody();

  // Edge case: date was never inserted (article had no body text)
  if (!dateInserted && meta?.date) {
    components.push(txt(`-# ${meta.date}`));
  }

  return components;
}

// ── Main export ───────────────────────────────────────────────────────────────

export function formatArticleContainers(article: Article): ContainerComponent[] {
  const title = (cleanTitle(article.title) || article.title).slice(0, 256);
  const readableDate = formatReadableDate(article.publishedAt);
  const breadcrumb = article.tags.length > 0
    ? `Newswire / ${article.tags.join(' / ')}`
    : 'Newswire';
  const heroImageUrl = normalizeUrl(article.imageUrl);

  const sections = article.sections ?? [];
  const containerComponents: SectionComponent[] = [];
  let metadataAssigned = false;

  for (const section of sections) {
    const sectionImg = normalizeUrl(section.image) ?? (!metadataAssigned ? heroImageUrl : null);

    // Image component (full-width, comes before text)
    if (sectionImg) {
      containerComponents.push(mediaGallery(sectionImg));
    }

    if (section.text.trim()) {
      const meta: FirstSectionMeta | null = !metadataAssigned
        ? { title, breadcrumb, date: readableDate }
        : null;
      const textComps = sectionTextToComponents(section.text, !metadataAssigned, meta);
      containerComponents.push(...textComps);
      metadataAssigned = true;
    } else if (!metadataAssigned && sectionImg) {
      // Image-only first section — add header metadata as text after the image
      if (breadcrumb) containerComponents.push(txt(`-# ${breadcrumb}`));
      containerComponents.push(txt(`# ${title}`));
      if (readableDate) containerComponents.push(txt(`-# ${readableDate}`));
      metadataAssigned = true;
    }
  }

  // Fallback: no sections scraped
  if (!metadataAssigned) {
    if (heroImageUrl) containerComponents.push(mediaGallery(heroImageUrl));
    if (breadcrumb) containerComponents.push(txt(`-# ${breadcrumb}`));
    containerComponents.push(txt(`# ${title}`));
    if (readableDate) containerComponents.push(txt(`-# ${readableDate}`));
    containerComponents.push(txt(`[View full article on Rockstar Newswire](${article.url})`));
  }

  console.log(
    `  Container components: ${containerComponents.length} ` +
    `(${containerComponents.filter((c) => c.type === 12).length} images, ` +
    `${containerComponents.filter((c) => c.type === 10).length} text blocks)`,
  );

  return [{
    type: 17,
    accent_color: ROCKSTAR_GOLD,
    spoiler: false,
    components: containerComponents,
  }];
}
