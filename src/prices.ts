import { existsSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import * as cheerio from 'cheerio';

const LINKS_PATH = join(process.cwd(), 'data', 'vehicle-links.json');
const WIKI_BASE = 'https://gta.wiki/wiki/';
const WIKI_API = 'https://gta.wiki/api.php';
const FETCH_TIMEOUT_MS = 8000;
const LINKS_MAX_AGE_MS = 90 * 86_400_000;

// ── Manufacturer / model helpers ──────────────────────────────────────────────

// Fold accented characters to ASCII — iGTA may omit/vary diacritics.
function deAccent(s: string): string {
  return s
    .replace(/[öÖ]/g, 'o').replace(/[üÜ]/g, 'u').replace(/[äÄ]/g, 'a')
    .replace(/[éÉèÈêÊ]/g, 'e').replace(/[íÍìÌîÎ]/g, 'i').replace(/[ñÑ]/g, 'n');
}

const MANUFACTURERS = new Set([
  'Bravado', 'Nagasaki', 'Överflöd', 'Pipistrello', 'Canis', 'Grotti', 'Lampadati',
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
}

interface VehicleLinkFile {
  _builtAt: string;
  vehicles: Record<string, VehicleLink>;
}

const SKIP_HREF_RE = /[:#]|\/w(?:iki)?\/(Category|Template|File|Special|Help|Talk|User|MediaWiki):/i;

const VEHICLE_CLASSES = new Set([
  'Sports', 'Super', 'Muscle', 'SUV', 'Off-Road', 'Motorcycle', 'Sedan', 'Coupe',
  'Emergency', 'Military', 'Service', 'Compact', 'Commercial', 'Van', 'Utility',
  'Sports Classic', 'Boat', 'Boats', 'Helicopter', 'Helicopters', 'Plane', 'Planes',
  'Cycles', 'Open Wheel', 'Industrial',
]);

function normLink(s: string): string {
  return s.replace(/_/g, ' ').replace(/\([^)]+\)/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

function isLikelyVehicle(text: string, href: string): boolean {
  if (SKIP_HREF_RE.test(href)) return false;
  const t = text.trim();
  if (t.length < 3 || !/^[A-Z0-9]/.test(t)) return false;
  if (VEHICLE_CLASSES.has(t)) return false;
  if (/^(GTA|Grand Theft Auto|Vehicles in|List of|Navigation|The |Contents)/i.test(t)) return false;
  return true;
}

let vehicleLinksCache: VehicleLinkFile | null = null;

function loadVehicleLinks(): VehicleLinkFile {
  if (vehicleLinksCache) return vehicleLinksCache;
  try {
    if (existsSync(LINKS_PATH)) {
      vehicleLinksCache = JSON.parse(readFileSync(LINKS_PATH, 'utf-8')) as VehicleLinkFile;
      return vehicleLinksCache;
    }
  } catch {}
  return { _builtAt: '', vehicles: {} };
}

export function lookupVehicleLink(vehicleName: string): VehicleLink | null {
  const links = loadVehicleLinks();
  const clean = vehicleName.replace(/\s*\([^)]+\)\s*/g, '').trim();
  const words = clean.split(/\s+/);

  // Ordered candidate keys — first match wins.
  const candidates: string[] = [];

  const push = (k: string) => {
    // Each candidate: normalized (spaces), deaccented, and underscore→space variants.
    const n = normLink(k);
    const nu = n.replace(/_/g, ' ');
    const da = deAccent(n);
    const dau = deAccent(nu);
    for (const c of [n, nu, da, dau]) { if (c) candidates.push(c); }
  };

  // Full name (e.g. "Buckingham Luxor Deluxe" may be the wiki slug)
  push(clean);

  // Model-only via MANUFACTURERS-set strip
  push(extractModelName(vehicleName));

  // Strip each leading word in turn — catches manufacturer names absent from (or
  // spelled differently in) the MANUFACTURERS set, e.g. "Überflöd Pipistrello",
  // "Karin 190z", "Dewbauchee JB 700".
  for (let i = 1; i < words.length; i++) {
    push(words.slice(i).join(' '));
  }

  for (const key of candidates) {
    if (key && links.vehicles[key]) return links.vehicles[key];
  }
  return null;
}

export async function buildVehicleLinkCache(force = false): Promise<void> {
  if (!force && existsSync(LINKS_PATH)) {
    const data = loadVehicleLinks();
    if (data._builtAt) {
      const age = Date.now() - new Date(data._builtAt).getTime();
      if (age < LINKS_MAX_AGE_MS) {
        console.log(`  [links] cache fresh (${Math.round(age / 86_400_000)}d old), ${Object.keys(data.vehicles).length} entries`);
        return;
      }
    }
  }

  console.log('  [links] fetching Vehicles_in_GTA_Online wiki page...');
  const url = `${WIKI_API}?action=parse&page=Vehicles_in_GTA_Online&prop=text&format=json&redirects=1`;
  const res = await timedGet(url);
  if (!res) { console.log('  [links] fetch failed, skipping'); return; }

  const json = await res.json() as { parse?: { text?: { '*'?: string } } };
  const html = json?.parse?.text?.['*'] ?? '';
  if (!html) { console.log('  [links] empty HTML'); return; }

  // Search for id="Vehicles_by_class" — skips the TOC <span> which also contains the text.
  const sectionIdx = html.search(/id="Vehicles_by_class"/);
  let sectionHtml: string;
  if (sectionIdx >= 0) {
    const rest = html.slice(sectionIdx + 10);
    const endIdx = rest.search(/<h2[\s>]|Gallery/i);
    sectionHtml = endIdx >= 0 ? html.slice(sectionIdx, sectionIdx + 10 + endIdx) : html.slice(sectionIdx);
    console.log(`  [links] "Vehicles by class" section found (${sectionHtml.length} chars)`);
  } else {
    sectionHtml = html;
    console.log('  [links] "Vehicles by class" NOT FOUND — scanning full page');
  }

  console.log(`  [links] section HTML preview:\n${sectionHtml.slice(0, 3000)}`);

  const $ = cheerio.load(sectionHtml);
  // Select ALL anchors — gta.wiki may use /w/ or /wiki/ prefixes.
  const allAnchors = $('a');
  const totalAnchors = allAnchors.length;

  let wikiCount = 0;
  let wCount = 0;
  let otherCount = 0;
  let passCount = 0;
  let filteredCount = 0;
  const vehicles: Record<string, VehicleLink> = {};

  allAnchors.each((_, el) => {
    const href = $(el).attr('href') ?? '';
    // Direct text only — excludes <small> DLC badge siblings inside the <a>.
    const text = $(el).clone().children().remove().end().text().trim();

    // Count prefix types for diagnostics.
    if (href.startsWith('/wiki/')) wikiCount++;
    else if (href.startsWith('/w/')) wCount++;
    else otherCount++;

    const validPrefix = href.startsWith('/wiki/') || href.startsWith('/w/');
    if (!validPrefix) {
      console.log(`  [links] SKIP href="${href.slice(0, 60)}" text="${text.slice(0, 40)}" — not /wiki/ or /w/`);
      filteredCount++;
      return;
    }

    if (SKIP_HREF_RE.test(href)) {
      console.log(`  [links] SKIP href="${href.slice(0, 60)}" text="${text.slice(0, 40)}" — SKIP_HREF_RE`);
      filteredCount++;
      return;
    }
    if (text.length < 3) {
      console.log(`  [links] SKIP href="${href.slice(0, 60)}" text="${text.slice(0, 40)}" — too short`);
      filteredCount++;
      return;
    }
    if (!/^[A-Z0-9]/.test(text)) {
      console.log(`  [links] SKIP href="${href.slice(0, 60)}" text="${text.slice(0, 40)}" — no capital/digit start`);
      filteredCount++;
      return;
    }
    if (VEHICLE_CLASSES.has(text)) {
      console.log(`  [links] SKIP href="${href.slice(0, 60)}" text="${text.slice(0, 40)}" — vehicle class name`);
      filteredCount++;
      return;
    }
    if (/^(GTA|Grand Theft Auto|Vehicles in|List of|Navigation|The |Contents)/i.test(text)) {
      console.log(`  [links] SKIP href="${href.slice(0, 60)}" text="${text.slice(0, 40)}" — excluded prefix`);
      filteredCount++;
      return;
    }

    // Normalize slug → always store as /wiki/ URL so fetchVehiclePrice slug extraction works.
    const slug = href.replace(/^\/w(?:iki)?\//, '');
    const key = normLink(slug);
    if (!vehicles[key]) {
      console.log(`  [links] ADD  href="${href.slice(0, 60)}" text="${text.slice(0, 40)}" key="${key}"`);
      vehicles[key] = { name: text, url: `${WIKI_BASE}${slug}` };
      passCount++;
    }
  });

  const addedCount = Object.keys(vehicles).length;
  const first5 = Object.values(vehicles).slice(0, 5).map((v) => v.name);
  console.log(`  [links] href prefixes: /wiki/=${wikiCount} /w/=${wCount} other=${otherCount}`);
  console.log(`  [links] <a> total=${totalAnchors} valid-prefix=${wikiCount + wCount} passed=${passCount} filtered=${filteredCount} added=${addedCount}`);
  if (first5.length > 0) console.log(`  [links] first 5: ${first5.join(', ')}`);

  vehicleLinksCache = { _builtAt: new Date().toISOString(), vehicles };
  try {
    writeFileSync(LINKS_PATH, JSON.stringify(vehicleLinksCache, null, 2));
    console.log(`  [links] built cache: ${addedCount} entries`);
  } catch (err) {
    console.log(`  [links] write failed: ${(err as Error).message}`);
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
        console.log(`    [prices] ${source} "${label}"${tag} → $${price.toLocaleString('en-US')}`);
        allPrices.push(price);
        if (purchaseSpecific) purchasePrices.push(price);
      }
    }
  }

  if (allPrices.length === 0) {
    console.log(`    [prices] ${source} — no pattern matched`);
    return null;
  }

  if (purchasePrices.length > 0) {
    const max = Math.max(...purchasePrices);
    console.log(`    [prices] ${source} — ${purchasePrices.length} purchase price(s) of ${allPrices.length} total, selected $${max.toLocaleString('en-US')} [purchase-specific]`);
    return max;
  }

  const max = Math.max(...allPrices);
  console.log(`    [prices] ${source} — ${allPrices.length} generic price(s), selected max $${max.toLocaleString('en-US')} [highest-fallback]`);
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

async function tryParseApi(slug: string): Promise<number | null> {
  // No &redirects=1 — redirects can land on non-English wiki pages where number formats differ.
  const url = `${WIKI_API}?action=parse&page=${encodeURIComponent(slug)}&prop=text&format=json`;
  const res = await timedGet(url);
  if (!res) return null;
  const json = await res.json() as { parse?: { text?: { '*'?: string } } };
  const html = json?.parse?.text?.['*'] ?? '';
  console.log(`    [prices] parse["${slug}"] html ${html ? `${html.length} chars` : 'EMPTY'}`);
  return html ? matchPrice(html, `parse["${slug}"]`) : null;
}

// ── Main export ───────────────────────────────────────────────────────────────

export async function fetchVehiclePrice(vehicleName: string): Promise<number | null> {
  console.log(`    [prices] ENTER fetchVehiclePrice("${vehicleName}")`);

  // Resolve wiki slug: prefer link cache (exact ASCII slug), fall back to extractModelName.
  const link = lookupVehicleLink(vehicleName);
  const slug = link
    ? decodeURIComponent(link.url.replace(WIKI_BASE, ''))
    : extractModelName(vehicleName);

  console.log(`    [prices] slug → "${slug}" (${link ? 'link cache' : 'extractModelName'})`);
  if (!slug) return null;

  const price = await tryParseApi(slug);

  console.log(`    [prices] RESULT "${vehicleName}" → ${price === null ? 'null' : `$${price.toLocaleString('en-US')}`}`);
  return price;
}
