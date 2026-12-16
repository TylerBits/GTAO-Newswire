import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import * as cheerio from 'cheerio';

const LINKS_PATH = join(process.cwd(), 'data', 'vehicle-links.json');
const WIKI_BASE = 'https://gta.wiki/w/';
const WIKI_API = 'https://gta.wiki/api.php';
const FETCH_TIMEOUT_MS = 10000;

export type StoreSlug =
  | 'warstock'
  | 'legendary_motorsport'
  | 'southern_sa_super_autos'
  | 'elitas_travel'
  | 'docktease'
  | 'properties';

export interface VehicleInfo {
  price: number | null;
  image: string | null;
  manufacturer: string | null;
  vehicleClass: string | null;
  store: StoreSlug | null;
  wikiUrl?: string;
}

// ── Manufacturer / model helpers ──────────────────────────────────────────────

// Fold accented characters to ASCII — iGTA may omit/vary diacritics.
function deAccent(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{M}/gu, '');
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

const MANUFACTURERS = [
  'Albany', 'Annis', 'Benefactor', 'BF', 'Bollokan', 'Bravado', 'Brute',
  'Buckingham', 'Canis', 'Chariot', 'Cheval', 'Classique', 'Coil', 'Declasse',
  'Dewbauchee', 'Dinka', 'Dundreary', 'Emperor', 'Enus', 'Fathom', 'Gallivanter',
  'Grotti', 'Hijak', 'HVY', 'Imponte', 'Invetero', 'JoBuilt', 'Jobuilt', 'Karin',
  'Kraken', 'Lampadati', 'LCC', 'Maibatsu', 'Mammoth', 'Maxwell', 'MTL',
  'Nagasaki', 'Obey', 'Ocelot', 'Överflöd', 'Overflod', 'Pegassi', 'Penaud',
  'Pfister', 'Principe', 'Progen', 'RUNE', 'Schyster', 'Shitzu', 'Speedophile',
  'Stanley', 'Toundra', 'Truffade', 'Übermacht', 'Ubermacht', 'Vapid', 'Vulcar',
  'Vysser', 'Weeny', 'Western', 'Willard', 'Zirconium',
];

const MANUFACTURER_BY_NORM = new Map<string, string>();
for (const m of MANUFACTURERS) {
  const norm = normalizeKey(m);
  if (!MANUFACTURER_BY_NORM.has(norm)) {
    MANUFACTURER_BY_NORM.set(norm, m);
  }
}

export function splitManufacturerAndModel(fullName: string): { manufacturer: string | null; model: string } {
  const cleaned = fullName.replace(/\s*\([^)]+\)\s*/g, '').replace(/\*\*/g, '').trim();
  const parts = cleaned.split(/\s+/);
  if (parts.length >= 2) {
    // Check multi-word prefixes like "Western Company" or "Western Motorcycle Company"
    const threeWord = parts.length >= 4 ? normalizeKey(parts.slice(0, 3).join(' ')) : '';
    if (threeWord === 'western motorcycle company') {
      return { manufacturer: 'Western Motorcycle Company', model: parts.slice(3).join(' ') || cleaned };
    }
    const twoWord = normalizeKey(`${parts[0]} ${parts[1]}`);
    if (twoWord === 'western company') {
      return { manufacturer: 'Western Company', model: parts.slice(2).join(' ') || cleaned };
    }
    const oneWord = normalizeKey(parts[0]);
    const matched = MANUFACTURER_BY_NORM.get(oneWord);
    if (matched) {
      return { manufacturer: matched, model: parts.slice(1).join(' ') };
    }
  }
  return { manufacturer: null, model: cleaned };
}

/**
 * Strips duplicate leading manufacturer from a card title when the meta row
 * already displays the manufacturer (e.g., "Mammoth Avenger" → "Avenger",
 * "Western Rat Bike" with manufacturer "Western Motorcycle Company" → "Rat Bike").
 */
export function stripLeadingManufacturer(title: string, manufacturer: string | null | undefined): string {
  const trimmed = title.trim();
  if (!manufacturer || !trimmed) return trimmed;

  const { model } = splitManufacturerAndModel(trimmed);
  if (model && model !== trimmed) {
    const manNorm = normalizeKey(manufacturer);
    const firstWordNorm = normalizeKey(trimmed.split(/\s+/)[0]);
    if (manNorm === firstWordNorm || manNorm.startsWith(`${firstWordNorm} `)) {
      return model;
    }
  }

  // Exact prefix match against manufacturer string (accent-insensitive)
  const normMan = normalizeKey(manufacturer);
  const words = trimmed.split(/\s+/);
  for (let take = Math.min(3, words.length - 1); take >= 1; take--) {
    const prefixNorm = normalizeKey(words.slice(0, take).join(' '));
    if (prefixNorm && (prefixNorm === normMan || normMan.startsWith(`${prefixNorm} `))) {
      const rest = words.slice(take).join(' ').trim();
      if (rest) return rest;
    }
  }

  return trimmed;
}

export function extractModelName(fullName: string): string {
  const { model } = splitManufacturerAndModel(fullName);
  return model.replace(/\s+/g, '_');
}

// ── Vehicle link cache ────────────────────────────────────────────────────────

export interface VehicleLink {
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

function toCanonicalWikiUrl(rawUrl: string): string {
  return rawUrl.replace('https://gta.wiki/wiki/', WIKI_BASE);
}

function loadVehicleLinks(): VehicleLinkFile {
  if (vehicleLinksCache) return vehicleLinksCache;
  try {
    if (existsSync(LINKS_PATH)) {
      const parsed = JSON.parse(readFileSync(LINKS_PATH, 'utf-8')) as VehicleLinkFile;
      // Normalize any legacy /wiki/ URLs to /w/
      for (const link of Object.values(parsed.vehicles ?? {})) {
        link.url = toCanonicalWikiUrl(link.url);
      }
      vehicleLinksCache = parsed;
      return vehicleLinksCache;
    }
  } catch {
    /* fall through to empty cache */
  }
  return { _builtAt: '', vehicles: {} };
}

export function getAllVehicleLinks(): Record<string, VehicleLink> {
  return loadVehicleLinks().vehicles;
}

export function lookupVehicleLink(vehicleName: string): VehicleLink | null {
  const links = loadVehicleLinks();
  const needles = [
    normalizeKey(vehicleName),
    // Wiki pages list model-only (e.g. "Pipistrello"); strip manufacturer prefix.
    normalizeKey(extractModelName(vehicleName).replace(/_/g, ' ')),
  ].filter(Boolean);

  for (const needle of needles) {
    if (links.vehicles[needle]) return links.vehicles[needle];
    for (const [key, link] of Object.entries(links.vehicles)) {
      if (normalizeKey(key) === needle) return link;
    }
  }

  return null;
}

const VEHICLE_CLASSES = new Set([
  'Sports', 'Super', 'Muscle', 'SUV', 'SUVs', 'Off-Road', 'Motorcycle', 'Motorcycles',
  'Sedan', 'Sedans', 'Coupe', 'Coupes', 'Emergency', 'Military', 'Service',
  'Compact', 'Compacts', 'Commercial', 'Van', 'Vans', 'Utility',
  'Sports Classic', 'Sports Classics', 'Boat', 'Boats', 'Helicopter', 'Helicopters',
  'Plane', 'Planes', 'Cycles', 'Open Wheel', 'Industrial',
]);

export async function buildVehicleLinkCache(): Promise<void> {
  console.log('  [links] fetching Vehicles_in_GTA_Online HTML...');
  const url = `${WIKI_API}?action=parse&page=Vehicles_in_GTA_Online&prop=text&format=json&redirects=1`;
  const res = await timedGet(url);
  if (!res) { console.log('  [links] fetch failed, skipping'); return; }

  const json = await res.json() as { parse?: { text?: { '*'?: string } } };
  const html = json?.parse?.text?.['*'] ?? '';
  if (!html) { console.log('  [links] empty HTML'); return; }

  const sectionIdx = html.search(/id="Vehicles_by_class"/);
  let sectionHtml: string;
  if (sectionIdx >= 0) {
    const rest = html.slice(sectionIdx + 10);
    const endIdx = rest.search(/<h2[\s>]/i);
    sectionHtml = endIdx >= 0 ? html.slice(sectionIdx, sectionIdx + 10 + endIdx) : html.slice(sectionIdx);
    console.log(`  [links] "Vehicles by class" section found (${sectionHtml.length} chars)`);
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
    if (text.length < 2) return;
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
  console.log(`  [links] html-scan: added=${added} total=${total}`);

  vehicleLinksCache = { _builtAt: new Date().toISOString(), vehicles };
  try {
    mkdirSync(dirname(LINKS_PATH), { recursive: true });
    writeFileSync(LINKS_PATH, JSON.stringify(vehicleLinksCache, null, 2));
    console.log(`  [links] built cache: ${total} entries`);
  } catch (err) {
    console.log(`  [links] write failed: ${(err as Error).message}`);
  }
}

// ── Wiki URL ──────────────────────────────────────────────────────────────────

export function vehicleWikiUrl(vehicleName: string): string {
  const link = lookupVehicleLink(vehicleName);
  if (link) return toCanonicalWikiUrl(link.url);
  return `${WIKI_BASE}${encodeURI(extractModelName(vehicleName))}`;
}

// ── Store classification ──────────────────────────────────────────────────────

export function detectStoreFromText(text: string): StoreSlug | null {
  const norm = deAccent(text).toLowerCase();
  if (/warstock\s*cache|warstock|arena\s*war/.test(norm)) return 'warstock';
  if (/legendary\s*motorsport/.test(norm)) return 'legendary_motorsport';
  if (/southern\s*san\s*andreas|southern\s*s\.?a\.?|benny'?s\s*original|pedal\s*and\s*metal/.test(norm)) {
    return 'southern_sa_super_autos';
  }
  if (/elitas\s*travel/.test(norm)) return 'elitas_travel';
  if (/docktease|dock\s*tease/.test(norm)) return 'docktease';
  if (/maze\s*bank\s*foreclosures|dynasty\s*8|lenny\s*avery|open\s*road|executive\s*office/.test(norm)) {
    return 'properties';
  }
  return null;
}

export function inferStoreFallback(
  vehicleClass: string | null,
  price: number | null,
  name: string,
): StoreSlug {
  const cls = (vehicleClass ?? '').toLowerCase();
  const n = name.toLowerCase();
  if (cls.includes('boat') || /seashark|dinghy|longfin|tug|yacht|marquis|speeder|squalo|toro|tropic|jetmax|suntrap/.test(n)) {
    return 'docktease';
  }
  if (cls.includes('military') || /weaponized|armored|insurgent|oppressor|deluxo|toreador|vigilante|scramjet|khanjali|apc|half-track|chernobog|stromberg|ruiner 2000|avenger|kosatka|terrorbyte|moc|mobile operations|phantom wedge|ramp buggy|hydra|lazer|raiju|alkonost|b-11|molotok|pyro|rogue|starling|tula|hunter|akula|savage|valkyrie|buzzard|sparrow|cargobob|iron mule|titan|bombushka|volatol|police|cruiser|interceptor|riot|park ranger|gauntlet interceptor|dominator fx interceptor|impaler lx cruiser|impaler sz cruiser|greenwood cruiser|dorado cruiser|buffalo stx pursuit|coquette d10 pursuit|terminus patrol|caracara pursuit|outreach faction/.test(n)) {
    return 'warstock';
  }
  if (cls.includes('plane') || cls.includes('helicopter') || /besra|dodo|duster|howard|luxor|mallard|mammatus|miljet|nimbus|seabreeze|shamal|velum|vestra|volatus|swift|supervolito|frogger|maverick|havok|conada|sea sparrow|alpha-z1|cuban 800|microlight|nakota|streamliner/.test(n)) {
    return 'elitas_travel';
  }
  if (cls.includes('super') || cls.includes('open wheel') || (price !== null && price >= 1_000_000 && !cls.includes('utility') && !cls.includes('van') && !cls.includes('commercial'))) {
    return 'legendary_motorsport';
  }
  return 'southern_sa_super_autos';
}

// ── Infobox & Price parsing ───────────────────────────────────────────────────

const PRICE_PATTERNS: Array<{ re: RegExp; strip: (s: string) => string; label: string; purchaseSpecific?: boolean }> = [
  { label: 'infobox-price', purchaseSpecific: true, re: /infobox-row-label">Price<\/div>\s*<div[^>]*infobox-row-value[^>]*>.*?([0-9,]+)/is, strip: (s) => s.replace(/,/g, '') },
  { label: 'en-available', purchaseSpecific: true, re: /Available for purchase from [^\n]* for \$([0-9,]+)/i, strip: (s) => s.replace(/,/g, '') },
  { label: 'en-purchased', purchaseSpecific: true, re: /can be purchased from [^\n]*\$([0-9,]+)/i, strip: (s) => s.replace(/,/g, '') },
  { label: 'en-for', purchaseSpecific: true, re: /purchased for[^$\n]*\$([0-9,]+)/i, strip: (s) => s.replace(/,/g, '') },
  { label: 'space-$prefix', re: /\$([0-9]{1,3}(?:[\s\u00A0\u202F][0-9]{3})+)/u, strip: (s) => s.replace(/[\s\u00A0\u202F]/g, '') },
  { label: 'dot-$prefix', re: /\$([0-9]{1,3}(?:\.[0-9]{3})+)(?:[^,\d]|$)/, strip: (s) => s.replace(/\./g, '') },
  { label: 'space-$suffix', re: /([0-9]{1,3}(?:[\s\u00A0\u202F][0-9]{3})+)\s*\$/u, strip: (s) => s.replace(/[\s\u00A0\u202F]/g, '') },
  { label: 'comma-$prefix', re: /\$([0-9]{1,3}(?:,[0-9]{3})+)/, strip: (s) => s.replace(/,/g, '') },
];

function cleanInfoboxText(raw: string): string {
  // Remove bracketed citation numbers like [1] and parenthetical game tags like (GTA Online), (GTA VI)
  let s = raw
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\(\s*(?:GTA\s*(?:Online|V|VI|IV|III|SA|VC|LCS|VCS|EFLC)|EV|E&E|DLC|Enhanced|Legacy|Story Mode|single player|formerly|previously)[^)]*\)/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // If multiple values remain (e.g. GTA Online then GTA VI after stripping), keep the first segment before secondary game markers
  s = s.replace(/\s*\(\s*\)\s*/g, ' ').trim();
  return s;
}

interface ParsedInfobox {
  price: number | null;
  manufacturer: string | null;
  vehicleClass: string | null;
  store: StoreSlug | null;
}

function parseInfobox(html: string): ParsedInfobox {
  const $ = cheerio.load(html);
  const rows = new Map<string, string>();

  $('.infobox-row, .pi-item').each((_, el) => {
    const label = $(el).find('.infobox-row-label, .pi-data-label').first().text().trim().toLowerCase();
    const valEl = $(el).find('.infobox-row-value, .pi-data-value').first();
    if (!label || valEl.length === 0) return;
    if (!rows.has(label)) {
      rows.set(label, valEl.text().replace(/\s+/g, ' ').trim());
    }
  });

  // Also fallback regex scan if infobox rows are flat siblings (gta.wiki uses flat divs inside .infobox-data)
  if (rows.size === 0) {
    const rowRe = /infobox-row-label[^>]*>([\s\S]*?)<\/div>\s*<div[^>]*infobox-row-value[^>]*>([\s\S]*?)<\/div>/gi;
    let m: RegExpExecArray | null;
    while ((m = rowRe.exec(html)) !== null) {
      const label = m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
      const val = m[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      if (label && val && !rows.has(label)) rows.set(label, val);
    }
  }

  let price: number | null = null;
  let store: StoreSlug | null = null;

  const priceRow = rows.get('price') ?? rows.get('cost') ?? rows.get('buy price') ?? '';
  if (priceRow) {
    // Prefer GTA Online price if multiple prices are listed; ignore GTA VI prices
    const segments = priceRow.split(/(?=\$)/);
    let bestPrice: number | null = null;
    for (const seg of segments) {
      if (/GTA\s*VI\b/i.test(seg) && !/GTA\s*Online/i.test(seg)) continue;
      const pm = seg.match(/\$\s*([0-9]{1,3}(?:[,.\s\u00A0\u202F][0-9]{3})+|[0-9]{2,9})/);
      if (pm) {
        const parsed = parseInt(pm[1].replace(/[,.\s\u00A0\u202F]/g, ''), 10);
        if (parsed >= 50 && parsed < 100_000_000) {
          if (/GTA\s*Online/i.test(seg)) {
            bestPrice = parsed;
            const s = detectStoreFromText(seg);
            if (s) store = s;
            break;
          }
          if (bestPrice === null) {
            bestPrice = parsed;
            const s = detectStoreFromText(seg);
            if (s) store = s;
          }
        }
      }
    }
    price = bestPrice;
    if (!store) store = detectStoreFromText(priceRow);
  }

  // Check explicit seller/availability rows or first 6000 chars of article HTML for store name
  if (!store) {
    const availRow = rows.get('available from') ?? rows.get('seller') ?? rows.get('website') ?? rows.get('trade price') ?? '';
    store = detectStoreFromText(availRow);
  }
  if (!store) {
    const introSlice = html.slice(0, 8000).replace(/<[^>]+>/g, ' ');
    store = detectStoreFromText(introSlice);
  }

  let manufacturer: string | null = null;
  const rawMan = rows.get('manufacturer') ?? rows.get('make') ?? '';
  if (rawMan) {
    // If "Vom Feuer (GTA Online) Armurie De Belgique (GTA VI)", take the GTA Online entry or first entry
    const gtaoM = rawMan.match(/([A-Za-zÀ-ÖØ-öø-ÿ0-9 &'./-]+?)\s*\([^)]*GTA\s*Online[^)]*\)/i);
    const candidate = cleanInfoboxText(gtaoM ? gtaoM[1] : rawMan.split(/\(\s*GTA\s*VI/i)[0]);
    if (candidate && candidate.length <= 36 && !/^none|unknown|n\/a$/i.test(candidate)) {
      manufacturer = candidate;
    }
  }

  let vehicleClass: string | null = null;
  const rawCls = rows.get('class') ?? rows.get('vehicle class') ?? rows.get('category') ?? '';
  if (rawCls) {
    const gtaoC = rawCls.match(/([A-Za-z0-9 &/-]+?)\s*\([^)]*GTA\s*Online[^)]*\)/i);
    let candidate = cleanInfoboxText(gtaoC ? gtaoC[1] : rawCls.split(/\(\s*GTA\s*VI/i)[0]);
    // Trim trailing secondary classes if multiple concatenated
    candidate = candidate.split(/[,;]/)[0].trim();
    if (candidate && candidate.length <= 32 && !/^none|unknown|n\/a$/i.test(candidate)) {
      vehicleClass = candidate;
    }
  }

  return { price, manufacturer, vehicleClass, store };
}

function matchPrice(text: string, source: string, infoboxPrice: number | null): number | null {
  if (infoboxPrice !== null) {
    if (process.env.DEBUG === '1') {
      console.log(`    [prices] ${source} infobox → $${infoboxPrice.toLocaleString('en-US')}`);
    }
    return infoboxPrice;
  }

  const purchasePrices: number[] = [];
  const allPrices: number[] = [];

  for (const { re, strip, label, purchaseSpecific } of PRICE_PATTERNS) {
    const flags = re.flags.includes('g') ? re.flags : re.flags + 'g';
    const globalRe = new RegExp(re.source, flags);
    let m: RegExpExecArray | null;
    while ((m = globalRe.exec(text)) !== null) {
      const price = parseInt(strip(m[1]), 10);
      if (price > 1_000 && price < 100_000_000) {
        if (process.env.DEBUG === '1') {
          const tag = purchaseSpecific ? ' [purchase]' : ' [generic]';
          console.log(`    [prices] ${source} "${label}"${tag} → $${price.toLocaleString('en-US')}`);
        }
        allPrices.push(price);
        if (purchaseSpecific) purchasePrices.push(price);
      }
    }
  }

  if (allPrices.length === 0) return null;
  // Prefer the first purchase-specific price (base vehicle price) over arbitrary Math.max
  if (purchasePrices.length > 0) return purchasePrices[0];
  return allPrices[0];
}

// ── Image extraction ──────────────────────────────────────────────────────────

function resolveWikiImgUrl(raw: string): string | null {
  if (!raw) return null;
  if (raw.startsWith('//')) return `https:${raw}`;
  if (raw.startsWith('http')) return raw;
  if (raw.startsWith('/')) return `https://gta.wiki${raw}`;
  return null;
}

function bestUrlFromAttrs(attrs: string): string | null {
  const srcset = /\bsrcset="([^"]+)"/.exec(attrs)?.[1];
  const dataSrc = /\bdata-src="([^"]+)"/.exec(attrs)?.[1];
  const src = /\bsrc="([^"]+)"/.exec(attrs)?.[1];

  // Prefer the highest-res 2x thumbnail from srcset (typically 600px on gta.wiki) for crisp 2x DPI cards.
  if (srcset) {
    const entries = srcset
      .split(',')
      .map((e) => e.trim().split(/\s+/)[0])
      .filter(Boolean);
    const best = entries[entries.length - 1];
    const resolved = resolveWikiImgUrl(best);
    if (resolved) return resolved;
  }

  const chosen = dataSrc ?? src;
  return chosen ? resolveWikiImgUrl(chosen) : null;
}

function extractInfoboxImage(html: string): string | null {
  // Strategy 1: prefer GTA Online image inside infobox if multiple tabs exist (e.g. GTA VI + GTAO)
  const infoboxImages = [...html.matchAll(/class="[^"]*infobox-image[^"]*"[\s\S]{0,1200}?<img([^>]+)>/gi)];
  for (const m of infoboxImages) {
    if (/GTAO|GTAOe|GTAOee|GTAV/i.test(m[1]) && !/GTAVI/i.test(m[1])) {
      const url = bestUrlFromAttrs(m[1]);
      if (url) return url;
    }
  }
  if (infoboxImages.length > 0) {
    const url = bestUrlFromAttrs(infoboxImages[0][1]);
    if (url) return url;
  }

  // Strategy 2: fallback — first <img> whose src contains CDN path patterns (skip tiny wiki icons).
  const fallbackRe = /<img([^>]+(?:src|data-src)="[^"]*(?:revision\/latest|\/images\/)[^"]*")[^>]*>/gi;
  let fm: RegExpExecArray | null;
  while ((fm = fallbackRe.exec(html)) !== null) {
    const attrs = fm[1];
    if (/Wiki\.png|Wikipedia-logo|45px-|20px-|Icon/i.test(attrs)) continue;
    const url = bestUrlFromAttrs(attrs);
    if (url) return url;
  }

  return null;
}

// ── API helpers ───────────────────────────────────────────────────────────────

const WIKI_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  Accept: 'application/json',
};

async function timedGet(url: string): Promise<Response | null> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    if (process.env.DEBUG === '1') console.log(`    [prices] GET ${url}`);
    const res = await fetch(url, { signal: ctrl.signal, headers: WIKI_HEADERS });
    clearTimeout(t);
    if (res.status === 403 || res.status === 429) {
      await new Promise((r) => setTimeout(r, 1500));
      return null;
    }
    return res.ok ? res : null;
  } catch (err) {
    clearTimeout(t);
    if (process.env.DEBUG === '1') console.log(`    [prices] → CATCH: ${(err as Error).message}`);
    return null;
  }
}

async function tryParseApi(slug: string): Promise<VehicleInfo> {
  const url = `${WIKI_API}?action=parse&page=${encodeURIComponent(slug)}&prop=text&format=json&redirects=1`;
  const res = await timedGet(url);
  if (!res) return { price: null, image: null, manufacturer: null, vehicleClass: null, store: null };
  const json = await res.json() as { parse?: { text?: { '*'?: string } } };
  const html = json?.parse?.text?.['*'] ?? '';
  if (!html) return { price: null, image: null, manufacturer: null, vehicleClass: null, store: null };

  const infobox = parseInfobox(html);
  const price = matchPrice(html, `parse["${slug}"]`, infobox.price);
  const image = extractInfoboxImage(html);
  return {
    price,
    image,
    manufacturer: infobox.manufacturer,
    vehicleClass: infobox.vehicleClass,
    store: infobox.store,
    wikiUrl: `${WIKI_BASE}${slug}`,
  };
}

const CONVERTIBLE_SUFFIXES: Array<{ match: RegExp; suffix: string }> = [
  { match: /cabrio/i, suffix: '_(cabrio)' },
];

// In-memory memoization across a single run to avoid redundant gta.wiki requests.
const infoMemo = new Map<string, VehicleInfo>();

// ── Main exports ─────────────────────────────────────────────────────────────

export async function fetchVehicleInfo(vehicleName: string): Promise<VehicleInfo> {
  const memoKey = `veh:${normalizeKey(vehicleName)}`;
  const cached = infoMemo.get(memoKey);
  if (cached) return cached;

  const link = lookupVehicleLink(vehicleName);
  const slug = link
    ? decodeURIComponent(toCanonicalWikiUrl(link.url).replace(WIKI_BASE, ''))
    : extractModelName(vehicleName);

  if (!slug) {
    const empty: VehicleInfo = { price: null, image: null, manufacturer: null, vehicleClass: null, store: null };
    infoMemo.set(memoKey, empty);
    return empty;
  }

  let info = await tryParseApi(slug);
  let usedSlug = slug;

  if (info.price === null && info.image === null) {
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
      if (fb.price !== null || fb.image !== null) {
        info = fb;
        usedSlug = fallbackSlug;
        break;
      }
    }
  }

  // Fallback manufacturer from vehicle name prefix if wiki infobox didn't yield one.
  if (!info.manufacturer) {
    const split = splitManufacturerAndModel(vehicleName);
    if (split.manufacturer) info.manufacturer = split.manufacturer;
  }

  // Update in-memory cache with image and/or register synthetic link.
  const cacheData = loadVehicleLinks();
  const resolvedUrl = `${WIKI_BASE}${usedSlug}`;
  info.wikiUrl = link ? toCanonicalWikiUrl(link.url) : resolvedUrl;

  for (const k of [normalizeKey(vehicleName), normalizeKey(usedSlug.replace(/_/g, ' '))]) {
    if (!k) continue;
    if (!cacheData.vehicles[k]) {
      if (info.price !== null || info.image !== null) {
        cacheData.vehicles[k] = { name: vehicleName, url: resolvedUrl, ...(info.image ? { image: info.image } : {}) };
      }
    } else if (info.image && !cacheData.vehicles[k].image) {
      cacheData.vehicles[k].image = info.image;
    }
  }

  console.log(
    `    [prices] "${vehicleName}" → price=${info.price === null ? 'null' : `$${info.price.toLocaleString('en-US')}`} store=${info.store ?? 'infer'} img=${info.image ? 'yes' : 'no'}`,
  );
  infoMemo.set(memoKey, info);
  return info;
}

export async function fetchWikiEntityInfo(name: string, wikiUrl?: string | null): Promise<VehicleInfo> {
  const memoKey = `ent:${normalizeKey(name)}:${wikiUrl ?? ''}`;
  const cached = infoMemo.get(memoKey);
  if (cached) return cached;

  let slug = '';
  if (wikiUrl && wikiUrl.includes('/w/')) {
    slug = decodeURIComponent(wikiUrl.split('/w/')[1].split(/[?#]/)[0]);
  } else if (wikiUrl && wikiUrl.includes('/wiki/')) {
    slug = decodeURIComponent(wikiUrl.split('/wiki/')[1].split(/[?#]/)[0]);
  } else {
    slug = name.trim().replace(/\s+/g, '_');
  }

  if (!slug) {
    const empty: VehicleInfo = { price: null, image: null, manufacturer: null, vehicleClass: null, store: null };
    infoMemo.set(memoKey, empty);
    return empty;
  }

  const info = await tryParseApi(slug);
  infoMemo.set(memoKey, info);
  return info;
}

export interface SalvageYardLookupEntry {
  sellValue: number;
  scrapValue: number;
  isClaimable?: boolean;
}

const SALVAGE_VALUES_PATH = join(process.cwd(), 'assets', 'salvage_values.json');
let salvageTableCache: Map<string, SalvageYardLookupEntry> | null = null;

function loadFallbackSalvageValues(): Map<string, SalvageYardLookupEntry> {
  const out = new Map<string, SalvageYardLookupEntry>();
  try {
    if (existsSync(SALVAGE_VALUES_PATH)) {
      const parsed = JSON.parse(readFileSync(SALVAGE_VALUES_PATH, 'utf-8')) as {
        vehicles?: Record<string, number>;
      };
      for (const [k, v] of Object.entries(parsed.vehicles ?? {})) {
        if (typeof v === 'number' && v > 0) {
          out.set(normalizeKey(k), { sellValue: v, scrapValue: Math.round(v * 0.8) });
        }
      }
    }
  } catch {
    /* ignore fallback read failure */
  }
  return out;
}

/**
 * Fetches the live Salvage_Yard_Robberies table from gta.wiki to resolve the
 * current week's exact Yusuf Max Sell Values (and * claimable flag on top 3 rows),
 * falling back to `assets/salvage_values.json` for any vehicles not yet listed.
 */
export async function fetchSalvageYardValues(): Promise<Map<string, SalvageYardLookupEntry>> {
  if (salvageTableCache) return salvageTableCache;
  const map = loadFallbackSalvageValues();

  try {
    const url = `${WIKI_API}?action=parse&page=Salvage_Yard_Robberies&prop=text&format=json&redirects=1`;
    const res = await timedGet(url);
    if (res) {
      const json = (await res.json()) as { parse?: { text?: { '*'?: string } } };
      const html = json?.parse?.text?.['*'] ?? '';
      if (html) {
        const $ = cheerio.load(html);
        const liveSeen = new Set<string>();
        let liveRowCount = 0;

        $('table tr').each((_, tr) => {
          const cells = $(tr)
            .find('td')
            .map((__, td) => $(td).text().replace(/\s+/g, ' ').trim())
            .get();
          if (cells.length < 4) return;
          const priceIdx = cells.findIndex((c) => /^\$[0-9]{3},[0-9]{3}$/.test(c));
          if (priceIdx < 2) return;
          const sellVal = parseInt(cells[priceIdx].replace(/[^0-9]/g, ''), 10);
          if (sellVal < 150_000 || sellVal > 600_000) return;

          const rawVehCell = (cells[priceIdx - 2] ?? '').trim();
          const hasStar = rawVehCell.endsWith('*');
          const rawVeh = rawVehCell.replace(/\*+$/, '').trim();
          if (!rawVeh || /\d{4}/.test(rawVeh) || /wheeler dealer|second hand/i.test(rawVeh)) return;

          const key = normalizeKey(rawVeh);
          if (!key || liveSeen.has(key)) return;
          liveSeen.add(key);

          // Top 3 rows of the table represent the current week's active targets
          const entry: SalvageYardLookupEntry = {
            sellValue: sellVal,
            scrapValue: Math.round(sellVal * 0.8),
            ...(liveRowCount < 3 ? { isClaimable: hasStar } : {}),
          };
          map.set(key, entry);
          const modelKey = normalizeKey(splitManufacturerAndModel(rawVeh).model);
          if (modelKey && !liveSeen.has(modelKey)) {
            map.set(modelKey, entry);
          }
          liveRowCount++;
        });
      }
    }
  } catch {
    /* keep fallback table */
  }

  salvageTableCache = map;
  return map;
}

export async function fetchVehiclePrice(vehicleName: string): Promise<number | null> {
  return (await fetchVehicleInfo(vehicleName)).price;
}
