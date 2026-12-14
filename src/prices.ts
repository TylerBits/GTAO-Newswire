import { existsSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import * as cheerio from 'cheerio';

const LINKS_PATH = join(process.cwd(), 'data', 'vehicle-links.json');
const WIKI_BASE = 'https://gta.wiki/w/';
const WIKI_API = 'https://gta.wiki/api.php';
const FETCH_TIMEOUT_MS = 8000;

// ── Manufacturer / model helpers ──────────────────────────────────────────────

// Fold accented characters to ASCII — sources may omit/vary diacritics.
function deAccent(s: string): string {
  return s
    .replace(/[öÖ]/g, 'o').replace(/[üÜ]/g, 'u').replace(/[äÄ]/g, 'a')
    .replace(/[éÉèÈêÊ]/g, 'e').replace(/[íÍìÌîÎ]/g, 'i').replace(/[ñÑ]/g, 'n');
}

// Canonical cache key: lowercase, NFD-stripped accents, non-alphanumeric → spaces.
export function normalizeKey(name: string): string {
  return name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const MANUFACTURERS = new Set([
  'Truffade', 'Vysser', 'Classique', 'Principe', 'LCC', 'Shitzu', 'Hijak', 'Bravado', 'Nagasaki', 'Överflöd', 'Pipistrello', 'Canis', 'Grotti', 'Lampadati',
  'Dewbauchee', 'Western', 'Karin', 'Declasse', 'Coil', 'Übermacht', 'HVY', 'Pegassi',
  'Vapid', 'Emperor', 'Enus', 'Benefactor', 'Invetero', 'Progen', 'Pfister', 'Ocelot',
  'Annis', 'Dinka', 'Maibatsu', 'Vulcar', 'Gallivanter', 'Maxwell', 'Imponte', 'Weeny',
  'RUNE', 'Zirconium', 'Fathom', 'Obey', 'Bollokan', 'Cheval', 'Willard', 'Albany',
  'Schyster', 'Buckingham', 'Mammoth', 'Jobuilt', 'Brute', 'MTL', 'Stanley', 'Dock',
]);

// Deaccented version of MANUFACTURERS for case-insensitive diacritic-tolerant matching.
const MANUFACTURERS_DA = new Set([...MANUFACTURERS].map(deAccent));

export function extractModelName(fullName: string): string {
  let name = fullName.replace(/\s*\([^)]+\)\s*/g, '').replace(/\*\*/g, '').trim();
  const firstWord = name.split(' ')[0];
  const isManufacturer = MANUFACTURERS.has(firstWord) || MANUFACTURERS_DA.has(deAccent(firstWord));
  if (isManufacturer && name.length > firstWord.length) {
    name = name.slice(firstWord.length).trim();
  }
  return name.replace(/\s+/g, '_');
}

// ── Vehicle link cache ────────────────────────────────────────────────────────

interface VehicleLink {
  name: string;
  url: string;
  image?: string;
}

interface VehicleLinkFile {
  _builtAt: string;
  vehicles: Record<string, VehicleLink>;
}

const SKIP_HREF_RE = /[:#]|\/w(?:iki)?\/(Category|Template|File|Special|Help|Talk|User|MediaWiki):/i;

let vehicleLinksCache: VehicleLinkFile | null = null;

function loadVehicleLinks(): VehicleLinkFile {
  if (vehicleLinksCache) return vehicleLinksCache;
  try {
    if (existsSync(LINKS_PATH)) {
      vehicleLinksCache = JSON.parse(readFileSync(LINKS_PATH, 'utf-8')) as VehicleLinkFile;
      return vehicleLinksCache;
    }
  } catch {
    /* fall through to empty cache */
  }
  return { _builtAt: '', vehicles: {} };
}

export function lookupVehicleLink(vehicleName: string): VehicleLink | null {
  const links = loadVehicleLinks();
  const needles = [
    normalizeKey(vehicleName),
    // Wiki pages list model-only (e.g. "Pipistrello"); strip manufacturer prefix.
    normalizeKey(extractModelName(vehicleName).replace(/_/g, ' ')),
  ].filter(Boolean);

  for (const needle of needles) {
    // Direct lookup (cache keys already normalized after rebuild).
    if (links.vehicles[needle]) return links.vehicles[needle];
    // Normalize each stored key — handles caches built before normalization.
    for (const [key, link] of Object.entries(links.vehicles)) {
      if (normalizeKey(key) === needle) return link;
    }
  }

  return null;
}

const VEHICLE_CLASSES = new Set([
  'Sports', 'Super', 'Muscle', 'SUV', 'Off-Road', 'Motorcycle', 'Sedan', 'Coupe',
  'Emergency', 'Military', 'Service', 'Compact', 'Commercial', 'Van', 'Utility',
  'Sports Classic', 'Boat', 'Boats', 'Helicopter', 'Helicopters', 'Plane', 'Planes',
  'Cycles', 'Open Wheel', 'Industrial',
]);

export async function buildVehicleLinkCache(): Promise<void> {
  const url = `${WIKI_API}?action=parse&page=Vehicles_in_GTA_Online&prop=text&format=json&redirects=1`;
  const res = await timedGet(url);
  if (!res) { console.log('  [links] fetch failed, skipping'); return; }

  const json = await res.json() as { parse?: { text?: { '*'?: string } } };
  const html = json?.parse?.text?.['*'] ?? '';
  if (!html) { console.log('  [links] empty HTML'); return; }

  // Find the "Vehicles by class" section by its heading id; fall back to full page.
  const sectionIdx = html.search(/id="Vehicles_by_class"/);
  let sectionHtml: string;
  if (sectionIdx >= 0) {
    const rest = html.slice(sectionIdx + 10);
    const endIdx = rest.search(/<h2[\s>]/i);
    sectionHtml = endIdx >= 0 ? html.slice(sectionIdx, sectionIdx + 10 + endIdx) : html.slice(sectionIdx);
  } else {
    sectionHtml = html;
    console.log('  [links] "Vehicles by class" NOT FOUND — scanning full page');
  }

  const $ = cheerio.load(sectionHtml);
  const vehicles: Record<string, VehicleLink> = {};
  let added = 0;

  $('a').each((_, el) => {
    const href = $(el).attr('href') ?? '';
    if (!href.startsWith('/w/') && !href.startsWith('/wiki/')) return;
    if (SKIP_HREF_RE.test(href)) return;

    // Direct text only — excludes nested <small> DLC badge elements.
    const text = $(el).clone().children().remove().end().text().trim();
    if (text.length < 3) return;
    if (!/^[A-Z0-9]/.test(text)) return;
    if (VEHICLE_CLASSES.has(text)) return;
    if (/^(GTA|Grand Theft Auto|Vehicles in|List of|Navigation|The |Contents)/i.test(text)) return;

    const slug = href.replace(/^\/w(?:iki)?\//, '');
    const key = normalizeKey(text);
    if (!key) return;
    if (!vehicles[key]) {
      vehicles[key] = { name: text, url: `${WIKI_BASE}${slug}` };
      added++;
    }
  });

  const total = Object.keys(vehicles).length;

  vehicleLinksCache = { _builtAt: new Date().toISOString(), vehicles };
  try {
    writeFileSync(LINKS_PATH, JSON.stringify(vehicleLinksCache, null, 2));
    console.log(`  [links] built cache: ${total} entries`);
  } catch (err) {
  }
}

// ── Wiki URL ──────────────────────────────────────────────────────────────────

export function vehicleWikiUrl(vehicleName: string): string {
  const link = lookupVehicleLink(vehicleName);
  if (link) return link.url;
  return `${WIKI_BASE}${encodeURI(extractModelName(vehicleName))}`;
}

// ── Price patterns (ordered most-specific → least-specific) ──────────────────

const PRICE_PATTERNS: Array<{ re: RegExp; strip: (s: string) => string; label: string; purchaseSpecific?: boolean }> = [
  { label: 'infobox-price', purchaseSpecific: true, re: /infobox-row-label">Price<\/div>\s*<div[^>]*infobox-row-value[^>]*>.*?([0-9,]+)/is, strip: (s) => s.replace(/,/g, '') },
  { label: 'en-available', purchaseSpecific: true, re: /Available for purchase from [^\n]* for \$([0-9,]+)/i,   strip: (s) => s.replace(/,/g, '') },
  { label: 'en-purchased',  purchaseSpecific: true, re: /can be purchased from [^\n]*\$([0-9,]+)/i,              strip: (s) => s.replace(/,/g, '') },
  { label: 'en-for',        purchaseSpecific: true, re: /purchased for[^$\n]*\$([0-9,]+)/i,                      strip: (s) => s.replace(/,/g, '') },
  { label: 'space-$prefix', re: /\$([0-9]{1,3}(?:[   ][0-9]{3})+)/u,          strip: (s) => s.replace(/[   ]/g, '') },
  { label: 'dot-$prefix',   re: /\$([0-9]{1,3}(?:\.[0-9]{3})+)(?:[^,\d]|$)/,           strip: (s) => s.replace(/\./g, '') },
  { label: 'space-$suffix', re: /([0-9]{1,3}(?:[   ][0-9]{3})+)\s*\$/u,       strip: (s) => s.replace(/[   ]/g, '') },
  { label: 'comma-$prefix', re: /\$([0-9]{1,3}(?:,[0-9]{3})+)/,                        strip: (s) => s.replace(/,/g, '') },
];

function matchPrice(text: string, source: string): number | null {
  const purchasePrices: number[] = [];
  const allPrices: number[] = [];

  for (const { re, strip, label, purchaseSpecific } of PRICE_PATTERNS) {
    const flags = re.flags.includes('g') ? re.flags : re.flags + 'g';
    const globalRe = new RegExp(re.source, flags);
    let m: RegExpExecArray | null;
    while ((m = globalRe.exec(text)) !== null) {
      const price = parseInt(strip(m[1]), 10);
      if (price > 1_000 && price < 100_000_000) {
        const tag = purchaseSpecific ? ' [purchase]' : ' [generic]';
        allPrices.push(price);
        if (purchaseSpecific) purchasePrices.push(price);
      }
    }
  }

  if (allPrices.length === 0) {
    return null;
  }

  if (purchasePrices.length > 0) {
    const max = Math.max(...purchasePrices);
    return max;
  }

  const max = Math.max(...allPrices);
  return max;
}

// ── Image extraction ──────────────────────────────────────────────────────────

function extractInfoboxImage(html: string): string | null {
  // Strategy 1: infobox-image class → first <img> inside it.
  const infoboxRe = /class="[^"]*infobox-image[^"]*"[\s\S]{0,600}?<img([^>]+)>/i;
  const infoboxM = infoboxRe.exec(html);

  const imgAttrs = infoboxM?.[1] ?? null;

  // Strategy 2: fallback — first <img> whose src contains CDN path patterns.
  let fallbackAttrs: string | null = null;
  if (!imgAttrs) {
    const fallbackRe = /<img([^>]+(?:src|data-src)="[^"]*(?:revision\/latest|\/images\/)[^"]*")[^>]*>/i;
    const fallbackM = fallbackRe.exec(html);
    fallbackAttrs = fallbackM?.[1] ?? null;
  }

  const attrs = imgAttrs ?? fallbackAttrs;
  if (!attrs) return null;

  const dataSrc = /\bdata-src="([^"]+)"/.exec(attrs)?.[1];
  const src = /\bsrc="([^"]+)"/.exec(attrs)?.[1];
  const srcset = /\bsrcset="([^"]+)"/.exec(attrs)?.[1];

  const chosen = dataSrc ?? src ?? srcset?.split(/[\s,]+/)[0];
  if (!chosen) return null;
  let result: string;
  if (chosen.startsWith('//')) result = `https:${chosen}`;
  else if (chosen.startsWith('http')) result = chosen;
  else if (chosen.startsWith('/')) result = `https://gta.wiki${chosen}`;
  else return null;
  return result;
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
    const res = await fetch(url, { signal: ctrl.signal, headers: WIKI_HEADERS });
    clearTimeout(t);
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

// "Sports_Classics" -> "Sports Classic"; "Sports" stays.
function extractClass(html: string): string | undefined {
  const name = html.match(/Category:([A-Za-z_-]+?)_class"/)?.[1].replace(/_/g, ' ');
  return name && (name === 'Sports' ? name : name.replace(/s$/, ''));
}

async function tryParseApi(slug: string): Promise<{ price: number | null; image: string | null; cls?: string }> {
  const url = `${WIKI_API}?action=parse&page=${encodeURIComponent(slug)}&prop=text&format=json&redirects=1`;
  const res = await timedGet(url);
  if (!res) return { price: null, image: null };
  const json = await res.json() as { parse?: { text?: { '*'?: string } } };
  const html = json?.parse?.text?.['*'] ?? '';
  return {
    price: html ? matchPrice(html, `parse["${slug}"]`) : null,
    image: html ? extractInfoboxImage(html) : null,
    cls: extractClass(html),
  };
}

// gta.wiki names convertible variants with a lowercase parenthetical suffix, e.g.
// "Rapid_GT_(cabrio)". If a model slug returns empty HTML and the vehicle name
// contains "cabrio", retry with that suffix. Expand this list if future
// roadster/spyder/targa variants fail similarly.
const CONVERTIBLE_SUFFIXES: Array<{ match: RegExp; suffix: string }> = [
  { match: /cabrio/i, suffix: '_(cabrio)' },
];

// ── Main exports ─────────────────────────────────────────────────────────────

export async function fetchVehicleInfo(vehicleName: string): Promise<{ price: number | null; image: string | null; cls?: string }> {

  const link = lookupVehicleLink(vehicleName);

  const slug = link
    ? decodeURIComponent(link.url.replace(WIKI_BASE, ''))
    : extractModelName(vehicleName);

  if (!slug) return { price: null, image: null };

  let { price, image, cls } = await tryParseApi(slug);
  let usedSlug = slug;

  if (price === null) {
    const fallbacks: string[] = [];

    for (const { match, suffix } of CONVERTIBLE_SUFFIXES) {
      if (match.test(vehicleName)) {
        const baseSlug = slug.replace(new RegExp(`_?${match.source}_?$`, 'i'), '').replace(/_+$/, '');
        fallbacks.push(`${baseSlug}${suffix}`);
      }
    }

    const slugParts = slug.split('_');
    if (slugParts.length > 1) {
      fallbacks.push(slugParts.slice(0, -1).join('_'));
    }

    for (const fallbackSlug of fallbacks) {
      if (!fallbackSlug || fallbackSlug === slug) continue;
      const fb = await tryParseApi(fallbackSlug);
      if (fb.price !== null) { price = fb.price; image = fb.image; cls = fb.cls; usedSlug = fallbackSlug; break; }
    }
  }

  // Update in-memory cache with image and/or register synthetic link.
  const cacheData = loadVehicleLinks();
  const resolvedUrl = `${WIKI_BASE}${usedSlug}`;
  for (const k of [normalizeKey(vehicleName), normalizeKey(usedSlug.replace(/_/g, ' '))]) {
    if (!k) continue;
    if (!cacheData.vehicles[k]) {
      if (price !== null) {
        cacheData.vehicles[k] = { name: vehicleName, url: resolvedUrl, ...(image ? { image } : {}) };
      }
    } else if (image && !cacheData.vehicles[k].image) {
      cacheData.vehicles[k].image = image;
    }
  }

  console.log(`    [prices] RESULT "${vehicleName}" → price=${price === null ? 'null' : `$${price.toLocaleString('en-US')}`} image=${image ? 'yes' : 'null'}`);
  return { price, image, cls };
}
