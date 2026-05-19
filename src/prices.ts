import { existsSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';

const CACHE_PATH = join(process.cwd(), 'data', 'vehicle-prices.json');
const WIKI_BASE = 'https://gta.fandom.com/wiki/';
const WIKI_API = 'https://gta.fandom.com/api.php';
const FETCH_TIMEOUT_MS = 8000;

const MANUFACTURERS = new Set([
  'Bravado', 'Nagasaki', 'Överflöd', 'Pipistrello', 'Canis', 'Grotti', 'Lampadati',
  'Dewbauchee', 'Western', 'Karin', 'Declasse', 'Coil', 'Übermacht', 'HVY', 'Pegassi',
  'Vapid', 'Emperor', 'Enus', 'Benefactor', 'Invetero', 'Progen', 'Pfister', 'Ocelot',
  'Annis', 'Dinka', 'Maibatsu', 'Vulcar', 'Gallivanter', 'Maxwell', 'Imponte', 'Weeny',
  'RUNE', 'Zirconium', 'Fathom', 'Obey', 'Bollokan', 'Cheval', 'Willard', 'Albany',
  'Schyster', 'Buckingham', 'Mammoth', 'Jobuilt', 'Brute', 'MTL', 'Stanley', 'Dock',
]);

export function extractModelName(fullName: string): string {
  // Strip class parentheses and bold markers
  let name = fullName.replace(/\s*\([^)]+\)\s*/g, '').replace(/\*\*/g, '').trim();
  // Strip leading manufacturer only when more words follow (avoids stripping standalone model names)
  const firstWord = name.split(' ')[0];
  if (MANUFACTURERS.has(firstWord) && name.length > firstWord.length) {
    name = name.slice(firstWord.length).trim();
  }
  return name.replace(/\s+/g, '_');
}

export function vehicleWikiUrl(vehicleName: string): string {
  return `${WIKI_BASE}${encodeURI(extractModelName(vehicleName))}`;
}

// ── Price patterns (ordered most-specific → least-specific) ──────────────────

const PRICE_PATTERNS: Array<{ re: RegExp; strip: (s: string) => string; label: string }> = [
  // English contextual
  { label: 'en-available', re: /Available for purchase from [^\n]* for \$([0-9,]+)/i,   strip: (s) => s.replace(/,/g, '') },
  { label: 'en-purchased',  re: /can be purchased from [^\n]*\$([0-9,]+)/i,              strip: (s) => s.replace(/,/g, '') },
  { label: 'en-for',        re: /purchased for[^$\n]*\$([0-9,]+)/i,                      strip: (s) => s.replace(/,/g, '') },
  // Non-breaking / regular space thousands: $1 234 567 or $1 234 567
  { label: 'space-$prefix', re: /\$([0-9]{1,3}(?:[   ][0-9]{3})+)/u,          strip: (s) => s.replace(/[   ]/g, '') },
  // Dot-separated: $1.234.567
  { label: 'dot-$prefix',   re: /\$([0-9]{1,3}(?:\.[0-9]{3})+)(?:[^,\d]|$)/,           strip: (s) => s.replace(/\./g, '') },
  // Trailing dollar (FR/PL): 1 234 567 $
  { label: 'space-$suffix', re: /([0-9]{1,3}(?:[   ][0-9]{3})+)\s*\$/u,       strip: (s) => s.replace(/[   ]/g, '') },
  // Comma fallback: for $1,234,567
  { label: 'comma-$prefix', re: /\$([0-9]{1,3}(?:,[0-9]{3})+)/,                        strip: (s) => s.replace(/,/g, '') },
];

function matchPrice(text: string, source: string): number | null {
  const allPrices: number[] = [];
  for (const { re, strip, label } of PRICE_PATTERNS) {
    // Run each pattern globally to collect every dollar figure on the page
    const flags = re.flags.includes('g') ? re.flags : re.flags + 'g';
    const globalRe = new RegExp(re.source, flags);
    let m: RegExpExecArray | null;
    while ((m = globalRe.exec(text)) !== null) {
      const price = parseInt(strip(m[1]), 10);
      if (price > 1_000 && price < 100_000_000) {
        console.log(`    [prices] ${source} "${label}" → $${price.toLocaleString('en-US')}`);
        allPrices.push(price);
      }
    }
  }
  if (allPrices.length === 0) {
    console.log(`    [prices] ${source} — no pattern matched`);
    return null;
  }
  // Purchase price is always the largest figure; upgrades/mods are lower
  const max = Math.max(...allPrices);
  console.log(`    [prices] ${source} — ${allPrices.length} price(s), taking max $${max.toLocaleString('en-US')}`);
  return max;
}

// ── API helpers ───────────────────────────────────────────────────────────────

const WIKI_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Accept': 'application/json',
};

async function timedGet(url: string): Promise<Response | null> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    console.log(`    [prices] GET ${url}`);
    const res = await fetch(url, { signal: ctrl.signal, headers: WIKI_HEADERS });
    clearTimeout(t);
    console.log(`    [prices] → HTTP ${res.status}`);
    if (res.status === 403) {
      await new Promise((r) => setTimeout(r, 2000));
      return null;
    }
    return res.ok ? res : null;
  } catch (err) {
    clearTimeout(t);
    console.log(`    [prices] → CATCH: ${(err as Error).message}`);
    return null;
  }
}

async function tryParseApi(slug: string, redirects = false): Promise<number | null> {
  const r = redirects ? '&redirects=1' : '';
  const url = `${WIKI_API}?action=parse&page=${encodeURIComponent(slug)}&prop=text&format=json${r}`;
  const res = await timedGet(url);
  if (!res) return null;
  const json = await res.json() as { parse?: { text?: { '*'?: string } } };
  const html = json?.parse?.text?.['*'] ?? '';
  console.log(`    [prices] parse["${slug}"${redirects ? '+redir' : ''}] html ${html ? `${html.length} chars` : 'EMPTY'}`);
  return html ? matchPrice(html, `parse["${slug}"]`) : null;
}

async function tryExtractApi(slug: string): Promise<number | null> {
  const url = `${WIKI_API}?action=query&prop=extracts&exintro=1&titles=${encodeURIComponent(slug)}&format=json&explaintext=1&redirects=1`;
  const res = await timedGet(url);
  if (!res) return null;
  const json = await res.json() as { query?: { pages?: Record<string, { extract?: string }> } };
  const pages = json?.query?.pages ?? {};
  const text = Object.values(pages)[0]?.extract ?? '';
  console.log(`    [prices] extract["${slug}"] text ${text ? `${text.length} chars` : 'EMPTY'}`);
  return text ? matchPrice(text, `extract["${slug}"]`) : null;
}

// ── Cache ─────────────────────────────────────────────────────────────────────

type PriceCache = Record<string, number | null>;

const priceCache: PriceCache = loadCache();

function loadCache(): PriceCache {
  try {
    if (existsSync(CACHE_PATH)) {
      return JSON.parse(readFileSync(CACHE_PATH, 'utf-8')) as PriceCache;
    }
  } catch {}
  return {};
}

function saveCache(): void {
  try {
    writeFileSync(CACHE_PATH, JSON.stringify(priceCache, null, 2));
  } catch {}
}

// ── Main export ───────────────────────────────────────────────────────────────

export async function fetchVehiclePrice(vehicleName: string): Promise<number | null> {
  console.log(`    [prices] ENTER fetchVehiclePrice("${vehicleName}")`);

  const key = vehicleName.toLowerCase().trim();
  if (key in priceCache) {
    const cached = priceCache[key];
    console.log(`    [prices] cache hit → ${cached === null ? 'null' : `$${cached.toLocaleString('en-US')}`}`);
    return cached;
  }

  const slug = extractModelName(vehicleName);
  console.log(`    [prices] slug → "${slug}"`);
  if (!slug) return null;

  // Strategy 1: direct slug, no redirects (avoids cross-game page resolution)
  let price = await tryParseApi(slug);

  // Strategy 2: same slug with redirects (catches alternate capitalisations)
  if (price === null) price = await tryParseApi(slug, true);

  // Strategy 3: extracts API — returns English plain-text even on non-EN wiki hits
  if (price === null) price = await tryExtractApi(slug);

  // Strategy 4: GTA V disambiguation suffix
  if (price === null) price = await tryParseApi(`${slug}_(V)`);

  priceCache[key] = price;
  saveCache();
  console.log(`    [prices] RESULT "${vehicleName}" → ${price === null ? 'null' : `$${price.toLocaleString('en-US')}`}`);
  return price;
}
