import type { Article, ArticleSection } from './fetcher';

// ── Components V2 types ───────────────────────────────────────────────────────

interface TextDisplay {
  type: 10;
  content: string;
}

interface Thumbnail {
  type: 11;
  media: { url: string };
  description?: string;
}

interface SectionComp {
  type: 9;
  components: TextDisplay[];
  accessory?: Thumbnail;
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
  emoji?: { name: string; id?: string | null };
}

interface ActionRow {
  type: 1;
  components: Button[];
}

type ContainerChild = TextDisplay | SectionComp | MediaGallery | ActionRow;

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
    .replace(/\b(\d+(?:\.\d+)?%\s*off)\b/gi, (m) => `**${m}**`)
    .replace(/\b(FREE|free)\b/g, '**$1**');
}

function isGtaPlus(text: string): boolean {
  return text.includes('GTA+') || /gta\s*plus/i.test(text);
}

function addEmoji(text: string): string {
  return text
    .replace(/GTA\$/g, '💵 GTA$')
    .replace(/\bRP\b/g, '🌐 RP');
}

// Keep a paragraph if ≥50 chars OR it contains at least one recognised game term.
const GAME_TERMS_RE =
  /GTA\$|\bRP\b|%|\boff\b|\bX\b|\bSports\b|\bSuper\b|\bMuscle\b|\bSUV\b|Off-Road|\bMotorcycle\b|\bSedan\b|\bCoupe\b|\bEmergency\b|\bMilitary\b|\bService\b|Sports Classic|\bCompact\b|Salvage Yard|Auto Shop|\bGarage\b|LS Car Meet|\bRace\b|Time Trial|Contact Mission|\bRobbery\b|\bRewards?\b|\bBonus\b|\bunlock\b|\bclaim\b|\breceive\b|\bearn\b|[A-Z][a-z]+\s+[A-Z0-9]/;

function stripFiller(text: string): string {
  return text
    .split('\n\n')
    .filter((p) => p.trim().length >= 50 || GAME_TERMS_RE.test(p))
    .join('\n\n');
}

// Sentence fragments separated by ". " where each starts with a capital → Discord bullet list.
const ITEM_FRAGMENT_RE = /GTA\$|\bRP\b|%|\boff\b|\bfree\b|\bBonus\b|\bReward|\d+[Xx]|[A-Z][a-z]+\s+[A-Z0-9]/;

function bulletize(text: string): string {
  return text
    .split('\n\n')
    .map((para) => {
      if (/^[#\-•]/.test(para)) return para;
      const parts = para.split(/\.\s+/);
      const cleaned = parts.map((f) => f.replace(/\.$/, '').trim()).filter(Boolean);
      if (
        cleaned.length >= 3 &&
        cleaned.every((f) => /^[A-Z]/.test(f)) &&
        cleaned.every((f) => f.length < 50) &&
        cleaned.some((f) => ITEM_FRAGMENT_RE.test(f))
      ) {
        return cleaned.map((f) => `- ${f}`).join('\n\n');
      }
      return para;
    })
    .join('\n\n');
}

function promoteWeeklyChallenge(text: string): string {
  return text
    .split('\n\n')
    .map((para) => (/^Weekly Challenge:/i.test(para) ? `### ${para}` : para))
    .join('\n\n');
}

// Sum length of all TextDisplay content strings within a container.
function countTextChars(container: Container): number {
  let n = 0;
  for (const child of container.components) {
    if (child.type === 10) {
      n += child.content.length;
    } else if (child.type === 9) {
      for (const inner of child.components) n += inner.content.length;
    }
  }
  return n;
}

// Count all component objects in a Container across all nesting levels.
function countComponents(container: Container): number {
  let n = 1; // container itself
  for (const child of container.components) {
    n++;
    if (child.type === 1) {
      n += child.components.length;
    } else if (child.type === 9) {
      n += child.components.length;
      if (child.accessory) n++;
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
  const paras = sanitize(rawText).replace(/\n(?!\n)/g, '\n\n').split('\n\n').map((p) => p.trim()).filter(Boolean);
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

  return { subtitle, body: bulletize(promoteWeeklyChallenge(stripFiller(addEmoji(applyBold(body.join('\n\n')))))) };
}

// Demote h1 → h2 for non-first sections; apply bold.
function parseBody(rawText: string): string {
  const paras = sanitize(rawText).replace(/\n(?!\n)/g, '\n\n').split('\n\n').map((p) => p.trim()).filter(Boolean);
  const normalized = paras.map((p) => (p.startsWith('# ') ? `## ${p.slice(2).trim()}` : p)).join('\n\n');
  return bulletize(promoteWeeklyChallenge(stripFiller(addEmoji(applyBold(normalized)))));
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
        emoji: { name: '🌐', id: null },
      },
    ],
  };
}

function buildGtaPlusBody(body: string, sectionImgUrl: string | null, articleImgUrl: string | null): ContainerChild[] {
  const result: ContainerChild[] = [];
  if (sectionImgUrl) {
    result.push({ type: 9, components: body ? [td(body)] : [], accessory: { type: 11, media: { url: sectionImgUrl } } });
  } else if (body) {
    result.push(td(body));
  }
  if (articleImgUrl) result.push({ type: 12, items: [{ media: { url: articleImgUrl } }] });
  result.push(gtaPlusButton());
  return result;
}

function buildFirstContainer(
  section: ArticleSection,
  breadcrumb: string,
  title: string,
  date: string,
  articleImgUrl: string | null,
): Container {
  const imgUrl = normalizeUrl(section.image);
  const { subtitle, body } = parseFirst(section.text);

  const children: ContainerChild[] = [
    td(`-# ${breadcrumb}`),
    td(`# ${title}`),
  ];
  if (subtitle) children.push(td(`*${subtitle}*`));
  children.push(td(`-# ${date}`));

  if (isGtaPlus(section.text)) {
    children.push(...buildGtaPlusBody(body, imgUrl, articleImgUrl));
  } else {
    if (imgUrl) children.push({ type: 12, items: [{ media: { url: imgUrl } }] });
    if (body) children.push(td(body));
  }
  children.push(td('​'));

  return { type: 17, accent_color: ROCKSTAR_ORANGE, components: children };
}

function buildNextContainer(section: ArticleSection, articleImgUrl: string | null): Container {
  const imgUrl = normalizeUrl(section.image);
  const body = parseBody(section.text);

  const children: ContainerChild[] = [];
  if (isGtaPlus(section.text)) {
    children.push(...buildGtaPlusBody(body, imgUrl, articleImgUrl));
  } else {
    if (imgUrl) children.push({ type: 12, items: [{ media: { url: imgUrl } }] });
    if (body) children.push(td(body));
  }
  children.push(td('​'));

  return { type: 17, accent_color: ROCKSTAR_ORANGE, components: children };
}

// ── Main export ───────────────────────────────────────────────────────────────

export function formatArticleMessages(article: Article): Container[][] {
  const title = (cleanTitle(article.title) || article.title).slice(0, 256);
  const breadcrumb = article.tags.length > 0
    ? `Newswire / ${article.tags.join(' / ')}`
    : 'Rockstar Newswire';
  const date = formatDate(article.publishedAt);
  const articleImgUrl = normalizeUrl(article.imageUrl);

  const containers: Container[] = [];
  let first = true;

  for (const section of article.sections ?? []) {
    if (first) {
      containers.push(buildFirstContainer(section, breadcrumb, title, date, articleImgUrl));
      first = false;
    } else {
      if (parseBody(section.text).trim().length === 0) continue;
      containers.push(buildNextContainer(section, articleImgUrl));
    }
  }

  // Fallback when no sections scraped
  if (first) {
    const heroUrl = articleImgUrl;
    const children: ContainerChild[] = [
      td(`-# ${breadcrumb}`),
      td(`# ${title}`),
      td(`-# ${date}`),
      td(`[View full article on Rockstar Newswire](${article.url})`),
    ];
    if (heroUrl) children.push({ type: 12, items: [{ media: { url: heroUrl } }] });
    children.push(td('​'));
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
