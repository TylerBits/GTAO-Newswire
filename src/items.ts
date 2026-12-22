import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { normalizeKey } from './prices';

const ITEMS_PATH = join(process.cwd(), 'data', 'item-links.json');
const WIKI_BASE = 'https://gta.wiki/w/';
const WIKI_API = 'https://gta.wiki/api.php';
const FETCH_TIMEOUT_MS = 8000;

export interface ItemLink {
  name: string;
  url: string;
}

interface ItemLinkFile {
  _builtAt: string;
  items: Record<string, ItemLink>;
}

// Matches the same set excluded by the vehicle link cache builder.
const SKIP_HREF_RE = /[:#]|\/w(?:iki)?\/(Category|Template|File|Special|Help|Talk|User|MediaWiki):/i;

const ITEM_PAGES = ['Weapons_in_GTA_Online', 'Properties_in_GTA_Online'];
const WIKILINK_RE = /\[\[([^\]|#]+?)(?:\|([^\]]+?))?\]\]/g;

const WIKI_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  Accept: 'application/json',
};

let itemsCache: ItemLinkFile | null = null;

function loadItems(): ItemLinkFile {
  if (itemsCache) return itemsCache;
  try {
    if (existsSync(ITEMS_PATH)) {
      itemsCache = JSON.parse(readFileSync(ITEMS_PATH, 'utf-8')) as ItemLinkFile;
      return itemsCache;
    }
  } catch {
    /* fall through to empty */
  }
  return { _builtAt: '', items: {} };
}

export function lookupItemLink(name: string): ItemLink | null {
  const items = loadItems().items;
  const key = normalizeKey(name);
  if (!key) return null;
  if (items[key]) return items[key];
  for (const [k, link] of Object.entries(items)) {
    if (normalizeKey(k) === key) return link;
  }
  return null;
}

export function getAllItemLinks(): Record<string, ItemLink> {
  return loadItems().items;
}

async function timedGet(url: string): Promise<Response | null> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    console.log(`    [items] GET ${url}`);
    const res = await fetch(url, { signal: ctrl.signal, headers: WIKI_HEADERS });
    clearTimeout(t);
    console.log(`    [items] → HTTP ${res.status}`);
    if (!res.ok) return null;
    return res;
  } catch (err) {
    clearTimeout(t);
    console.log(`    [items] CATCH: ${(err as Error).message}`);
    return null;
  }
}

async function fetchPageLinks(page: string): Promise<Record<string, ItemLink>> {
  const url = `${WIKI_API}?action=parse&page=${page}&prop=wikitext&format=json&redirects=1`;
  const res = await timedGet(url);
  if (!res) {
    console.log(`  [items] WARN: fetch ${page} failed, skipping`);
    return {};
  }
  const json = (await res.json()) as { parse?: { wikitext?: { '*'?: string } } };
  const wikitext = json?.parse?.wikitext?.['*'] ?? '';
  if (!wikitext) {
    console.log(`  [items] WARN: ${page} returned empty wikitext, skipping`);
    return {};
  }

  const out: Record<string, ItemLink> = {};
  let added = 0;
  let m: RegExpExecArray | null;
  WIKILINK_RE.lastIndex = 0;
  while ((m = WIKILINK_RE.exec(wikitext)) !== null) {
    const rawPage = m[1].trim().replace(/^[Ww]iki[:/]/, '');
    const displayName = (m[2] ?? rawPage).trim();
    if (!rawPage || !displayName) continue;
    if (SKIP_HREF_RE.test(rawPage)) continue;
    const slug = rawPage.replace(/ /g, '_');
    const key = normalizeKey(displayName);
    if (!key) continue;
    if (!out[key]) {
      out[key] = { name: displayName, url: `${WIKI_BASE}${slug}` };
      added++;
    }
  }
  console.log(`  [items] ${page}: parsed ${added} link(s)`);
  return out;
}

export async function buildItemLinkCache(): Promise<void> {
  console.log('  [items] building item link cache...');
  const items: Record<string, ItemLink> = {};
  for (const page of ITEM_PAGES) {
    const pageItems = await fetchPageLinks(page);
    for (const [k, v] of Object.entries(pageItems)) {
      if (!items[k]) items[k] = v;
    }
  }
  const total = Object.keys(items).length;
  console.log(`  [items] total entries: ${total}`);

  itemsCache = { _builtAt: new Date().toISOString(), items };
  try {
    mkdirSync(dirname(ITEMS_PATH), { recursive: true });
    writeFileSync(ITEMS_PATH, JSON.stringify(itemsCache, null, 2));
    console.log(`  [items] wrote ${ITEMS_PATH}`);
  } catch (err) {
    console.log(`  [items] write failed: ${(err as Error).message}`);
  }
}

// Batch-validate a list of titles via action=query (50 max per call).
// Returns map of normalized display name → resolved URL.
export async function batchValidateTitles(titles: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (titles.length === 0) return out;
  const unique = Array.from(new Set(titles.filter(Boolean)));
  for (let i = 0; i < unique.length; i += 50) {
    const chunk = unique.slice(i, i + 50);
    const titleParam = chunk.map((t) => t.replace(/ /g, '_')).join('|');
    const url = `${WIKI_API}?action=query&titles=${encodeURIComponent(titleParam)}&format=json&redirects=1`;
    const res = await timedGet(url);
    if (!res) continue;
    try {
      const json = (await res.json()) as { query?: { pages?: Record<string, { missing?: string; title?: string }> } };
      const pages = json?.query?.pages ?? {};
      for (const p of Object.values(pages)) {
        if (p.missing !== undefined || !p.title) continue;
        const slug = p.title.replace(/ /g, '_');
        out.set(normalizeKey(p.title), `${WIKI_BASE}${slug}`);
      }
    } catch (err) {
      console.log(`  [items] batch parse failed: ${(err as Error).message}`);
    }
  }
  return out;
}
