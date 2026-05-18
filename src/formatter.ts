import type { Article, ArticleSection } from './fetcher';

// ── Components V2 types ───────────────────────────────────────────────────────

interface TextDisplay {
  type: 10;
  content: string;
}

interface MediaGallery {
  type: 12;
  items: Array<{ media: { url: string }; description?: string }>;
}

interface Button {
  type: 2;
  style: 5;
  label: string;
  url: string;
  emoji?: { name: string };
}

interface ActionRow {
  type: 1;
  components: Button[];
}

type ContainerChild = TextDisplay | MediaGallery | ActionRow;

export interface Container {
  type: 17;
  accent_color?: number;
  components: ContainerChild[];
}

// ── Constants ─────────────────────────────────────────────────────────────────

const ROCKSTAR_ORANGE = 0xf39200;
const MAX_COMPONENTS_PER_MSG = 40;
const MAX_TEXT_CHARS_PER_MSG = 4000;
const GTA_PLUS_URL = 'https://www.rockstargames.com/gtaonline/gtaplus';

// ── Helpers ───────────────────────────────────────────────────────────────────

function sanitize(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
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
    .replace(/^(GTA Online|Grand Theft Auto Online)\s*[:–-]?\s*/i, '')
    .replace(/[A-Z][a-z]+ \d{1,2},?\s*\d{4}\s*/g, '')
    .trim();
}

function formatDate(raw: string): string {
  try {
    const d = new Date(raw);
    return isNaN(d.getTime())
      ? raw
      : d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
  } catch {
    return raw;
  }
}

function applyBold(text: string): string {
  return text
    .replace(/\b(Double|Triple|Quadruple|Quintuple|Sextuple)(?:\s+[\w$]+)?/gi, (m) => `**${m.trim()}**`)
    .replace(/\b(\d+(?:\.\d+)?[Xx])\b/g, '**$1**')
    .replace(/\b(\d+(?:\.\d+)?%\s*off)\b/gi, (m) => `**${m}**`);
}

function isGtaPlus(text: string): boolean {
  return text.includes('GTA+') || /gta\s*plus/i.test(text);
}

// Sum length of all TextDisplay content strings within a container.
function countTextChars(container: Container): number {
  let n = 0;
  for (const child of container.components) {
    if (child.type === 10) n += child.content.length;
  }
  return n;
}

// Count all component objects in a Container across all nesting levels.
function countComponents(container: Container): number {
  let n = 1; // container itself
  for (const child of container.components) {
    n++; // child itself (TextDisplay, MediaGallery, ActionRow)
    if (child.type === 1) {
      n += child.components.length; // Button children of ActionRow
    }
  }
  return n;
}

function td(content: string): TextDisplay {
  return { type: 10, content: sanitize(content) };
}

// ── Section text parsers ──────────────────────────────────────────────────────

// Extract subtitle from first section; skip h1 (shown as separate TD); demote remaining headings.
function parseFirst(rawText: string): { subtitle?: string; body: string } {
  const paras = sanitize(rawText).split('\n\n').map((p) => p.trim()).filter(Boolean);
  let subtitle: string | undefined;
  const body: string[] = [];
  let titleSkipped = false;
  let subtitleDone = false;

  for (const para of paras) {
    if (!titleSkipped && para.startsWith('# ')) {
      titleSkipped = true;
    } else if (titleSkipped && !subtitleDone && para.startsWith('## ')) {
      subtitle = para.slice(3).trim();
      subtitleDone = true;
    } else {
      body.push(para.startsWith('# ') ? `## ${para.slice(2).trim()}` : para);
    }
  }

  return { subtitle, body: applyBold(body.join('\n\n')) };
}

// Demote h1 → h2 for non-first sections; apply bold.
function parseBody(rawText: string): string {
  const paras = sanitize(rawText).split('\n\n').map((p) => p.trim()).filter(Boolean);
  return applyBold(
    paras.map((p) => (p.startsWith('# ') ? `## ${p.slice(2).trim()}` : p)).join('\n\n'),
  );
}

// ── Component builders ────────────────────────────────────────────────────────

function gtaPlusButton(): ActionRow {
  return {
    type: 1,
    components: [
      {
        type: 2,
        style: 5,
        label: 'Learn more and sign up at the GTA+ site.',
        url: GTA_PLUS_URL,
        emoji: { name: '⭐' },
      },
    ],
  };
}

function buildFirstContainer(
  section: ArticleSection,
  breadcrumb: string,
  title: string,
  date: string,
): Container {
  const imgUrl = normalizeUrl(section.image);
  const { subtitle, body } = parseFirst(section.text);

  const children: ContainerChild[] = [
    td(`-# ${breadcrumb}`),
    td(`# ${title}`),
  ];
  if (subtitle) children.push(td(`*${subtitle}*`));
  children.push(td(`-# ${date}`));

  if (imgUrl) children.push({ type: 12, items: [{ media: { url: imgUrl } }] });
  if (body) children.push(td(body));

  if (isGtaPlus(section.text)) children.push(gtaPlusButton());

  return { type: 17, accent_color: ROCKSTAR_ORANGE, components: children };
}

function buildNextContainer(section: ArticleSection): Container {
  const imgUrl = normalizeUrl(section.image);
  const body = parseBody(section.text);

  const children: ContainerChild[] = [];
  if (imgUrl) children.push({ type: 12, items: [{ media: { url: imgUrl } }] });
  if (body) children.push(td(body));
  if (isGtaPlus(section.text)) children.push(gtaPlusButton());

  return { type: 17, accent_color: ROCKSTAR_ORANGE, components: children };
}

// ── Main export ───────────────────────────────────────────────────────────────

export function formatArticleMessages(article: Article): Container[][] {
  const title = (cleanTitle(article.title) || article.title).slice(0, 256);
  const breadcrumb = article.tags.length > 0
    ? `Newswire / ${article.tags.join(' / ')}`
    : 'Rockstar Newswire';
  const date = formatDate(article.publishedAt);

  const containers: Container[] = [];
  let first = true;

  for (const section of article.sections ?? []) {
    if (first) {
      containers.push(buildFirstContainer(section, breadcrumb, title, date));
      first = false;
    } else {
      if (parseBody(section.text).trim().length === 0) continue;
      containers.push(buildNextContainer(section));
    }
  }

  // Fallback when no sections scraped
  if (first) {
    const heroUrl = normalizeUrl(article.imageUrl);
    const children: ContainerChild[] = [
      td(`-# ${breadcrumb}`),
      td(`# ${title}`),
      td(`-# ${date}`),
      td(`[View full article on Rockstar Newswire](${article.url})`),
    ];
    if (heroUrl) children.push({ type: 12, items: [{ media: { url: heroUrl } }] });
    containers.push({ type: 17, accent_color: ROCKSTAR_ORANGE, components: children });
  }

  const messages: Container[][] = [];
  let current: Container[] = [];
  let currentCount = 0;
  let currentChars = 0;

  for (const c of containers) {
    const cc = countComponents(c);
    const tc = countTextChars(c);
    if (current.length > 0 && (currentCount + cc > MAX_COMPONENTS_PER_MSG || currentChars + tc > MAX_TEXT_CHARS_PER_MSG)) {
      messages.push(current);
      current = [];
      currentCount = 0;
      currentChars = 0;
    }
    current.push(c);
    currentCount += cc;
    currentChars += tc;
  }
  if (current.length > 0) messages.push(current);
  const filtered = messages.filter((m) => m.length > 0);

  console.log(`  Components V2: ${containers.length} container(s) → ${filtered.length} message(s)`);
  filtered.forEach((msg, i) => {
    const total = msg.reduce((s, c) => s + countComponents(c), 0);
    const chars = msg.reduce((s, c) => s + countTextChars(c), 0);
    console.log(`    msg[${i + 1}]: ${msg.length} container(s), ${total} component(s), ${chars} text chars`);
  });

  return filtered;
}
