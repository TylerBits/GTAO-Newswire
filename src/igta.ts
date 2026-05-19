import axios from 'axios';
import * as cheerio from 'cheerio';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const TIMEOUT_MS = 12000;
const BASE_URL = 'https://www.igrandtheftauto.com/gtaonline/news';

export interface IGTABonus {
  multiplier: string;
  activity: string;
}

export interface IGTADiscount {
  pct: number;
  vehicles: string[];
}

export interface IGTAData {
  weekDates?: string;
  bonuses: IGTABonus[];
  discounts: IGTADiscount[];
  weeklyChallenge?: string;
  gunVan?: string;
  salvageYard?: string;
  freeVehicles: string[];
  imageUrls: string[];
  sourceUrl: string;
  rawText: string;
}

// ── URL construction ──────────────────────────────────────────────────────────

const MONTH_NAMES = [
  'january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december',
];

function urlForDate(d: Date): string {
  const month = MONTH_NAMES[d.getUTCMonth()];
  const day = d.getUTCDate();
  const year = d.getUTCFullYear();
  return `${BASE_URL}/this-week-in-gta-online-${month}-${day}-${year}`;
}

function parsePublishedAtAsUTC(publishedAt: string): Date | null {
  // ISO strings (e.g. "2026-05-14T10:00:00Z") are already UTC-safe
  if (/^\d{4}-\d{2}-\d{2}T/.test(publishedAt)) {
    const d = new Date(publishedAt);
    return isNaN(d.getTime()) ? null : d;
  }
  // Locale strings like "5/14/26, 10:00 AM" — extract date portion only, treat as UTC
  const m = publishedAt.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
  if (m) {
    const month = parseInt(m[1], 10) - 1;
    const day = parseInt(m[2], 10);
    let year = parseInt(m[3], 10);
    if (year < 100) year += 2000;
    return new Date(Date.UTC(year, month, day));
  }
  // Fallback: parse as-is
  const d = new Date(publishedAt);
  return isNaN(d.getTime()) ? null : d;
}

async function resolveIGTAUrl(publishedAt: string): Promise<string | null> {
  const d = parsePublishedAtAsUTC(publishedAt);
  if (!d) return null;

  console.log(`  [igta] parsed date: ${MONTH_NAMES[d.getUTCMonth()]} ${d.getUTCDate()} ${d.getUTCFullYear()} (from "${publishedAt}")`);

  const dayBefore = new Date(d);
  dayBefore.setUTCDate(d.getUTCDate() - 1);

  const candidates = [urlForDate(d), urlForDate(dayBefore)];

  for (const url of candidates) {
    try {
      const res = await axios.head(url, {
        headers: { 'User-Agent': UA },
        timeout: TIMEOUT_MS,
        validateStatus: () => true,
      });
      console.log(`  [igta] HEAD ${url} → ${res.status}`);
      if (res.status === 200) return url;
    } catch (err) {
      console.log(`  [igta] HEAD ${url} failed: ${(err as Error).message}`);
    }
  }
  return null;
}

// ── HTML → markdown-ish text ──────────────────────────────────────────────────

const BODY_SELECTORS = [
  'article .article-body',
  'article .post-content',
  'article .entry-content',
  'article main',
  'article',
  'main .content',
  '.article-content',
  '.post-content',
  'main',
];

function findArticleBody($: cheerio.CheerioAPI): cheerio.Cheerio<any> | null {
  for (const sel of BODY_SELECTORS) {
    const el = $(sel).first();
    if (el.length > 0 && el.text().trim().length > 200) {
      console.log(`  [igta] body selector matched: ${sel}`);
      return el;
    }
  }
  return null;
}

// Convert relevant elements within the body to a flat markdown-ish line list.
function bodyToMarkdown($: cheerio.CheerioAPI, body: cheerio.Cheerio<any>): string {
  const lines: string[] = [];

  body.find('h1,h2,h3,h4,h5,h6,p,li,blockquote').each((_, el) => {
    const tag = (el as any).tagName?.toLowerCase?.() ?? '';
    const text = $(el).text().replace(/\s+/g, ' ').trim();
    if (!text) return;

    if (tag === 'li') {
      lines.push(`- ${text}`);
    } else if (/^h[1-6]$/.test(tag)) {
      lines.push(`## ${text}`);
    } else {
      // Detect already-markdown headers in plain paragraphs
      if (/^##\s+/.test(text)) lines.push(text);
      else if (/^-\s+/.test(text)) lines.push(text);
      else lines.push(text);
    }
  });

  return lines.join('\n');
}

function extractImages($: cheerio.CheerioAPI, body: cheerio.Cheerio<any>): string[] {
  const urls: string[] = [];
  body.find('img').each((_, el) => {
    const src = $(el).attr('data-src') || $(el).attr('data-lazy-src') || $(el).attr('src') || '';
    if (!src) return;
    if (/icon|logo|avatar|emoji|sprite/i.test(src)) return;
    const absolute = src.startsWith('http') ? src : `https://www.igrandtheftauto.com${src.startsWith('/') ? '' : '/'}${src}`;
    urls.push(absolute);
  });
  return [...new Set(urls)];
}

// ── Section-based parser ──────────────────────────────────────────────────────

const EMOJI_RE = /[\u{1F000}-\u{1FFFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/gu;
const WEEK_DATES_RE = /\b([A-Z][a-z]+ \d{1,2}\s*[-–]\s*(?:[A-Z][a-z]+ )?\d{1,2})\b/;

function stripMarkdown(s: string): string {
  return s
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\*\*/g, '')
    .replace(/\*/g, '')
    .replace(/~~.+?~~/g, '')
    .replace(EMOJI_RE, '')
    .trim();
}

type SectionKey = 'none' | 'bonuses' | 'discounts' | 'challenge' | 'gunvan' | 'salvage' | 'free' | 'mixed';

function detectSection(rawLine: string): { key: SectionKey; pct?: number } | null {
  if (!rawLine.startsWith('## ')) return null;
  const header = rawLine.slice(3).replace(/\*\*/g, '').replace(/:?\s*$/, '').trim().toLowerCase();

  // Bonus sections: "Bonuses", "Motor Madness Bonuses (Through May 20)", etc.
  if (/bonus|rewards?/.test(header) && !/discount/.test(header)) return { key: 'bonuses' };
  // Discount sections: "Discounts (40% OFF)", "Variety Discounts (Through May 20)", "Gun Van Discounts"
  if (/gun.+van.*discount/.test(header)) return { key: 'gunvan' };
  if (/discount/.test(header)) {
    const pctM = header.match(/\((\d+(?:\.\d+)?)%/);
    return { key: 'discounts', pct: pctM ? parseFloat(pctM[1]) : undefined };
  }
  if (/weekly.+challenge/.test(header)) return { key: 'challenge' };
  if (/gun.+van/.test(header)) return { key: 'gunvan' };
  if (/salvage.+yard/.test(header)) return { key: 'salvage' };
  if (/free.+vehicle|showroom/.test(header)) return { key: 'free' };
  if (/motor.+madness/.test(header)) return { key: 'mixed' };
  return null;
}

// Bullet patterns commonly seen on iGTA
const BONUS_INLINE_RE = /^(\d+(?:\.\d+)?[xX])\s+(GTA\$(?:\s*(?:[&+]|and)\s*RP)?|RP)\s+(?:on\s+|[–—-]\s*)(.+)/i;
const BONUS_HEADER_RE = /^(\d+(?:\.\d+)?[xX])\s+(GTA\$(?:\s*(?:[&+]|and)\s*RP)?|RP)\s*$/i;
const PCT_OFF_RE = /(\d+(?:\.\d+)?)%\s+off/i;
const FREE_RE = /\bfree\b/i;

function parseContent(text: string, imageUrls: string[], sourceUrl: string): IGTAData {
  const data: IGTAData = {
    bonuses: [],
    discounts: [],
    freeVehicles: [],
    imageUrls,
    sourceUrl,
    rawText: text,
  };

  const dateM = text.match(WEEK_DATES_RE);
  if (dateM) data.weekDates = dateM[1].trim();

  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);

  let section: SectionKey = 'none';
  let currentMultiplier = '';
  let pendingSectionPct: number | null = null;

  for (const rawLine of lines) {
    const sec = detectSection(rawLine);
    if (sec !== null) {
      section = sec.key;
      currentMultiplier = '';
      pendingSectionPct = null;
      if (section === 'discounts' && sec.pct !== undefined) {
        pendingSectionPct = sec.pct;
        data.discounts.push({ pct: sec.pct, vehicles: [] });
      }
      continue;
    }

    const isBullet = /^-\s+/.test(rawLine);
    const bare = stripMarkdown(isBullet ? rawLine.slice(2) : rawLine).trim();
    if (!bare) continue;

    switch (section) {
      case 'bonuses': {
        const inlineM = bare.match(BONUS_INLINE_RE);
        if (inlineM) {
          data.bonuses.push({
            multiplier: `${inlineM[1].toUpperCase()} ${inlineM[2].trim()}`,
            activity: inlineM[3].trim(),
          });
          currentMultiplier = '';
          break;
        }
        const headerM = bare.match(BONUS_HEADER_RE);
        if (headerM) {
          currentMultiplier = `${headerM[1].toUpperCase()} ${headerM[2].trim()}`;
          break;
        }
        if (currentMultiplier && isBullet) {
          data.bonuses.push({ multiplier: currentMultiplier, activity: bare });
        }
        break;
      }

      case 'discounts': {
        if (!isBullet) break;
        // Per-item pct in line (e.g. "Vehicle (Sports) - 40% off")
        const lineM = bare.match(PCT_OFF_RE);
        if (lineM) {
          const pct = parseFloat(lineM[1]);
          const name = bare.replace(/\s*[-–—]\s*\d+(?:\.\d+)?%\s+off.*$/i, '').trim();
          data.discounts.push({ pct, vehicles: [name] });
        } else if (FREE_RE.test(bare)) {
          const name = bare.replace(/\s*[-–—]\s*free.*$/i, '').trim();
          data.discounts.push({ pct: 100, vehicles: [name] });
        } else if (pendingSectionPct !== null && data.discounts.length > 0) {
          data.discounts[data.discounts.length - 1].vehicles.push(bare);
        }
        break;
      }

      case 'challenge': {
        data.weeklyChallenge = data.weeklyChallenge ? `${data.weeklyChallenge}\n${bare}` : bare;
        break;
      }

      case 'gunvan': {
        const value = isBullet ? bare : bare;
        data.gunVan = data.gunVan ? `${data.gunVan}\n${value}` : value;
        break;
      }

      case 'salvage': {
        data.salvageYard = data.salvageYard ? `${data.salvageYard}\n${bare}` : bare;
        break;
      }

      case 'free': {
        if (isBullet) data.freeVehicles.push(bare);
        break;
      }

      case 'mixed': {
        if (!isBullet) break;
        const discM = bare.match(/(\d+(?:\.\d+)?)%\s+off\s+(.+)/i);
        if (discM) {
          data.discounts.push({
            pct: parseFloat(discM[1]),
            vehicles: [discM[2].replace(/\s*\([^)]*\)/g, '').trim()],
          });
          break;
        }
        const inlineM = bare.match(BONUS_INLINE_RE);
        if (inlineM) {
          data.bonuses.push({
            multiplier: `${inlineM[1].toUpperCase()} ${inlineM[2].trim()}`,
            activity: inlineM[3].trim(),
          });
        }
        break;
      }
    }
  }

  return data;
}

// ── Main export ───────────────────────────────────────────────────────────────

export async function fetchIGTAData(publishedAt: string): Promise<IGTAData | null> {
  const url = await resolveIGTAUrl(publishedAt);
  if (!url) {
    console.log(`  [igta] no matching iGTA article found for publishedAt="${publishedAt}"`);
    return null;
  }
  console.log(`  [igta] GET ${url}`);

  try {
    const res = await axios.get<string>(url, {
      headers: { 'User-Agent': UA, Accept: 'text/html' },
      timeout: TIMEOUT_MS,
      responseType: 'text',
      validateStatus: () => true,
    });
    console.log(`  [igta] → HTTP ${res.status}`);

    if (res.status !== 200 || typeof res.data !== 'string') {
      console.log(`  [igta] unexpected response`);
      return null;
    }

    const $ = cheerio.load(res.data);
    const body = findArticleBody($);
    if (!body) {
      console.log('  [igta] could not locate article body');
      return null;
    }

    const text = bodyToMarkdown($, body);
    const imageUrls = extractImages($, body);
    console.log(`  [igta] body: ${text.length} chars, ${imageUrls.length} image(s)`);

    const data = parseContent(text, imageUrls, url);
    console.log(`  [igta] parsed: bonuses:${data.bonuses.length} discounts:${data.discounts.length} freeVehicles:${data.freeVehicles.length}`);
    return data;
  } catch (err) {
    console.log(`  [igta] fetch failed: ${(err as Error).message}`);
    return null;
  }
}
