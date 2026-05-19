import type { Article } from './fetcher';

const TIMEOUT_MS = 8000;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

interface PriceData {
  original: number;
  discounted: number;
}

function parseDollar(s: string): number {
  return parseInt(s.replace(/[,$]/g, ''), 10);
}

function normalizeVehicle(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
}

async function timedFetch(url: string, headers?: Record<string, string>): Promise<Response> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    return await fetch(url, { headers, signal: ctrl.signal });
  } finally {
    clearTimeout(t);
  }
}

const ARTICLE_HREF_RE = /href="(https?:\/\/(?:www\.)?pcquest\.com\/gaming\/gta-online-weekly-update-[^"]+)"/;

async function findPCQuestUrl(): Promise<string | null> {
  // Try the category listing page first — most recent article is linked at the top.
  try {
    const listRes = await timedFetch('https://www.pcquest.com/gaming/gta-online-weekly-update', {
      'User-Agent': UA,
      'Accept': 'text/html',
    });
    if (listRes.ok) {
      const m = (await listRes.text()).match(ARTICLE_HREF_RE);
      if (m) {
        const articleUrl = m[1];
        const check = await timedFetch(articleUrl, { 'User-Agent': UA });
        if (check.ok) return articleUrl;
      }
    }
  } catch { /* fall through */ }

  // Fall back to site search.
  try {
    const searchRes = await timedFetch(
      'https://www.pcquest.com/?s=gta+online+weekly+update',
      { 'User-Agent': UA, 'Accept': 'text/html' },
    );
    if (searchRes.ok) {
      const m = (await searchRes.text()).match(ARTICLE_HREF_RE);
      if (m) return m[1];
    }
  } catch { /* fall through */ }

  console.log('  [pcquest] no article URL found');
  return null;
}

async function fetchPCQuestPrices(url: string): Promise<Map<string, PriceData>> {
  const prices = new Map<string, PriceData>();

  const res = await timedFetch(url, { 'User-Agent': UA });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);

  const html = await res.text();
  const text = html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#\d+;/g, ' ');

  // "Vehicle Name (down from $1,234,567 to $987,654)"
  const re = /([A-Z][A-Za-z0-9 '&./-]{2,60})\s*\(down from \$([0-9,]+) to \$([0-9,]+)\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const original = parseDollar(m[2]);
    const discounted = parseDollar(m[3]);
    if (original > 0 && discounted > 0 && discounted < original) {
      prices.set(normalizeVehicle(m[1]), { original, discounted });
    }
  }

  return prices;
}

// Matches discount lines in raw (pre-bold) section text.
// Handles both "– 40% off" (raw scraped) and "– **40% off**" (if already bolded).
const DISC_LINE_RE = /^((?:[-•]\s+)?([A-Z][A-Za-z0-9 '&.-]{2,60})\s*(?:\([^)]+\))?\s*[–—]\s*(?:\*\*)?\d+(?:\.\d+)?%\s*off(?:\*\*)?)/gm;

const NON_VEHICLE_RE = /properties|upgrades?|modifications?|membership|tire smoke|performance upgrade|conversion|tuning|\bhorn\b|livery|clothing|suits?|helmet|\bfree\b/i;
const VEHICLE_CLASS_RE = /Sports Classic|Sports|Super|Muscle|SUV|Off-Road|Motorcycle|Sedan|Coupe|Emergency|Military|Service|Compact/i;
const TWO_CAPS_RE = /[A-Z][a-z]+\s+[A-Z][a-z]/;

function injectPrices(text: string, prices: Map<string, PriceData>): string {
  return text.replace(DISC_LINE_RE, (match, line: string, vehicleName: string) => {
    if (line.includes('~~')) return match;
    if (NON_VEHICLE_RE.test(line)) return match;
    if (!VEHICLE_CLASS_RE.test(line) && !TWO_CAPS_RE.test(vehicleName)) return match;
    const p = prices.get(normalizeVehicle(vehicleName));
    if (!p) return match;
    const fmt = (n: number) => `$${n.toLocaleString('en-US')}`;
    return `${line} ~~${fmt(p.original)}~~ **${fmt(p.discounted)}**`;
  });
}

export async function enrichWithPCQuest(article: Article): Promise<Article> {
  if (!article.sections?.length) return article;

  try {
    const url = await findPCQuestUrl();
    if (!url) return article;
    console.log(`  [pcquest] found: ${url}`);

    const prices = await fetchPCQuestPrices(url);
    console.log(`  [pcquest] ${prices.size} vehicle price(s)`);
    if (prices.size === 0) return article;

    return {
      ...article,
      sections: article.sections.map((s) => ({ ...s, text: injectPrices(s.text, prices) })),
    };
  } catch (err) {
    console.log(`  [pcquest] error: ${(err as Error).message}`);
    return article;
  }
}
