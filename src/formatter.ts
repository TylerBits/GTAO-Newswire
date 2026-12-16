import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import type { Article, ArticleSection } from './fetcher';
import {
  fetchVehicleInfo,
  fetchWikiEntityInfo,
  normalizeKey,
  splitManufacturerAndModel,
  stripLeadingManufacturer,
  inferStoreFallback,
  type StoreSlug,
  type VehicleInfo,
} from './prices';
import { lookupItemLink } from './items';
import type { IGTAData, IGTABonus, IGTADiscount, IGTARaceSubgroup } from './igta';
import {
  renderStoreVehicleGrid,
  renderWeaponGrid,
  renderRoleVehicleGrid,
  renderBonusesInfographic,
  renderRotatingTrialsInfographic,
  type BadgeSpec,
  type BadgeTone,
  type StoreVehicleCardData,
  type WeaponCardData,
  type RoleVehicleCardData,
  type BonusActivityCardData,
  type BonusPayoutDisplay,
  type RotatingHighlightItem,
  type TrialCardData,
} from './renderer';

// ── Discord Payload Types ─────────────────────────────────────────────────────

export interface DiscordEmbedField {
  name: string;
  value: string;
  inline?: boolean;
}

export interface DiscordEmbed {
  title?: string;
  description?: string;
  url?: string;
  color?: number;
  thumbnail?: { url: string };
  image?: { url: string };
  footer?: { text: string; icon_url?: string };
  fields?: DiscordEmbedField[];
}

export interface DiscordAttachment {
  filename: string;
  buffer: Buffer;
  contentType: string;
}

export interface DiscordLinkButton {
  type: 2;
  style: 5;
  label: string;
  url: string;
  emoji?: { name: string; id?: string | null };
}

export interface DiscordActionRow {
  type: 1;
  components: DiscordLinkButton[];
}

export interface DiscordMessagePayload {
  content: string;
  allowed_mentions?: { parse: string[]; roles?: string[] };
  embeds: DiscordEmbed[];
  attachments: DiscordAttachment[];
  components?: DiscordActionRow[];
}

// ── Discord Limits & Constants ────────────────────────────────────────────────

const MAX_EMBEDS_PER_MSG = 10;
const MAX_ATTACHMENTS_PER_MSG = 10;
const MAX_EMBED_CHARS_HARD = 6000;
const MAX_DESC_CHARS = 4096;
const MAX_CONTENT_CHARS = 2000;

const GTAWEB_MAP_URL = 'https://gtaweb.eu/gtao-map/ls/0';
const GTA_PLUS_URL = 'https://www.rockstargames.com/gtaonline/gtaplus';

const STORE_ORDER: StoreSlug[] = [
  'warstock',
  'legendary_motorsport',
  'southern_sa_super_autos',
  'elitas_travel',
  'docktease',
  'properties',
];

// ── Store Config & Thumbnail Reachability ─────────────────────────────────────

interface StoreConfigEntry {
  name: string;
  slug: string;
  color: string;
  location: string;
  logo_url: string;
}

type StoreConfigMap = Record<string, StoreConfigEntry>;

const DEFAULT_STORE_CONFIG: StoreConfigMap = {
  bonuses: {
    name: 'Weekly Bonuses & Challenge',
    slug: 'bonuses',
    color: '#F5B82E',
    location: '',
    logo_url: '',
  },
  warstock: {
    name: 'Warstock Cache & Carry',
    slug: 'warstock',
    color: '#8B9A46',
    location: 'Phone → Internet → Travel and Transport → Warstock Cache & Carry',
    logo_url: '',
  },
  legendary_motorsport: {
    name: 'Legendary Motorsport',
    slug: 'legendary_motorsport',
    color: '#D92B2B',
    location: 'Phone → Internet → Travel and Transport → Legendary Motorsport',
    logo_url: '',
  },
  southern_sa_super_autos: {
    name: 'Southern San Andreas Super Autos',
    slug: 'southern_sa_super_autos',
    color: '#F5B82E',
    location: 'Phone → Internet → Travel and Transport → Southern S.A. Super Autos',
    logo_url: '',
  },
  elitas_travel: {
    name: 'Elitás Travel',
    slug: 'elitas_travel',
    color: '#3B82F6',
    location: 'Phone → Internet → Travel and Transport → Elitás Travel',
    logo_url: '',
  },
  docktease: {
    name: 'DockTease',
    slug: 'docktease',
    color: '#0EA5E9',
    location: 'Phone → Internet → Travel and Transport → DockTease',
    logo_url: '',
  },
  properties: {
    name: 'Properties & Upgrades',
    slug: 'properties',
    color: '#A855F7',
    location: 'Phone → Internet → Money and Services → Maze Bank Foreclosures / Dynasty 8',
    logo_url: '',
  },
  gun_van: {
    name: 'Gun Van Inventory & Discounts',
    slug: 'gun_van',
    color: '#76E04A',
    location: 'Daily Rotating Map Location (check GTAWeb Map)',
    logo_url: '',
  },
  pdm: {
    name: 'Premium Deluxe Motorsport',
    slug: 'pdm',
    color: '#1E5BC6',
    location: "Power St & Adam's Apple Blvd, Pillbox Hill (Simeon's Dealership)",
    logo_url: '',
  },
  luxury_autos: {
    name: 'Luxury Autos',
    slug: 'luxury_autos',
    color: '#C8A951',
    location: 'Portola Dr, Rockford Hills (across from Record A Studios)',
    logo_url: '',
  },
  free_test: {
    name: 'Free & Test Vehicles',
    slug: 'free_test',
    color: '#A855F7',
    location: 'The Diamond Casino (East Vinewood) & LS Car Meet (Cypress Flats)',
    logo_url: '',
  },
  salvage_yard: {
    name: 'Salvage Yard Robberies',
    slug: 'salvage_yard',
    color: '#EA580C',
    location: 'Your Salvage Yard Planning Computer',
    logo_url: '',
  },
  rotating_trials: {
    name: 'Rotating Content & Weekly Trials',
    slug: 'rotating_trials',
    color: '#06B6D4',
    location: '',
    logo_url: '',
  },
};

let storeConfigCache: StoreConfigMap | null = null;

function loadStoreConfig(): StoreConfigMap {
  if (storeConfigCache) return storeConfigCache;
  const cfgPath = join(process.cwd(), 'store_config.json');
  try {
    if (existsSync(cfgPath)) {
      const parsed = JSON.parse(readFileSync(cfgPath, 'utf-8')) as StoreConfigMap;
      storeConfigCache = { ...DEFAULT_STORE_CONFIG, ...parsed };
      return storeConfigCache;
    }
  } catch (err) {
    console.warn(`  [fmt] WARN: failed to parse store_config.json: ${(err as Error).message}`);
  }
  storeConfigCache = DEFAULT_STORE_CONFIG;
  return storeConfigCache;
}

function getStoreConfig(key: string): StoreConfigEntry {
  const map = loadStoreConfig();
  return (
    map[key] ??
    DEFAULT_STORE_CONFIG[key] ?? {
      name: key,
      slug: key,
      color: '#F5B82E',
      location: '',
      logo_url: '',
    }
  );
}

function hexToInt(hex: string): number {
  const cleaned = hex.replace(/^#/, '');
  const n = parseInt(cleaned, 16);
  return Number.isNaN(n) ? 0xf5b82e : n;
}

const thumbnailReachabilityCache = new Map<string, boolean>();

async function resolveValidThumbnail(rawUrl: string | undefined): Promise<{ url: string } | undefined> {
  const trimmed = (rawUrl ?? '').trim();
  if (!trimmed || !trimmed.startsWith('https://')) return undefined;

  if (thumbnailReachabilityCache.has(trimmed)) {
    return thumbnailReachabilityCache.get(trimmed) ? { url: trimmed } : undefined;
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 4500);
  try {
    let res = await fetch(trimmed, {
      method: 'HEAD',
      signal: ctrl.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; GTAOWeeklyBot/2.1)' },
    });
    if (res.status === 405) {
      res = await fetch(trimmed, {
        method: 'GET',
        signal: ctrl.signal,
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; GTAOWeeklyBot/2.1)' },
      });
    }
    clearTimeout(timer);
    const ok = res.ok;
    thumbnailReachabilityCache.set(trimmed, ok);
    return ok ? { url: trimmed } : undefined;
  } catch {
    clearTimeout(timer);
    thumbnailReachabilityCache.set(trimmed, false);
    return undefined;
  }
}

// ── Activity Payout Engine & 3-Tier Artwork Resolver ──────────────────────────

type PayoutSchema =
  | { aliases: string[]; type: 'fixed'; base: number; flatBonus?: number; scope: string }
  | { aliases: string[]; type: 'range'; min: number; max: number; flatBonus?: number; approx?: boolean; scope: string }
  | { aliases: string[]; type: 'cap'; max: number; flatBonus?: number; scope: string }
  | { aliases: string[]; type: 'variable'; scope: string };

interface ActivityArtEntry {
  aliases: string[];
  url: string;
}

let payoutsDbCache: PayoutSchema[] | null = null;
let activityArtDbCache: ActivityArtEntry[] | null = null;

function loadPayoutsDb(): PayoutSchema[] {
  if (payoutsDbCache) return payoutsDbCache;
  try {
    const p = join(process.cwd(), 'assets', 'activity_payouts.json');
    if (existsSync(p)) {
      const parsed = JSON.parse(readFileSync(p, 'utf-8')) as { activities?: PayoutSchema[] };
      payoutsDbCache = parsed.activities ?? [];
      return payoutsDbCache;
    }
  } catch (err) {
    console.warn(`  [fmt] WARN: failed to load activity_payouts.json: ${(err as Error).message}`);
  }
  payoutsDbCache = [];
  return payoutsDbCache;
}

function loadActivityArtDb(): ActivityArtEntry[] {
  if (activityArtDbCache) return activityArtDbCache;
  try {
    const p = join(process.cwd(), 'assets', 'activity_art.json');
    if (existsSync(p)) {
      const parsed = JSON.parse(readFileSync(p, 'utf-8')) as { activities?: ActivityArtEntry[] };
      activityArtDbCache = parsed.activities ?? [];
      return activityArtDbCache;
    }
  } catch (err) {
    console.warn(`  [fmt] WARN: failed to load activity_art.json: ${(err as Error).message}`);
  }
  activityArtDbCache = [];
  return activityArtDbCache;
}

function matchByAlias<T extends { aliases: string[] }>(activityName: string, list: T[]): T | null {
  const needle = normalizeKey(activityName);
  if (!needle) return null;

  // Pass 1: exact normalized alias match
  for (const item of list) {
    for (const a of item.aliases) {
      if (normalizeKey(a) === needle) return item;
    }
  }
  // Pass 2: longest substring containment (e.g. "all air freight cargo sell missions" → "air freight cargo")
  let best: { item: T; score: number } | null = null;
  for (const item of list) {
    for (const a of item.aliases) {
      const na = normalizeKey(a);
      if (!na || na.length < 4) continue;
      if (needle.includes(na) || na.includes(needle)) {
        const score = Math.min(needle.length, na.length);
        if (!best || score > best.score) best = { item, score };
      }
    }
  }
  return best?.item ?? null;
}

/**
 * Auto-abbreviates large dollar values so payout rows stay crisp on 3-col cards:
 *   $600,000 → $600K | $2,550,000 → $2.55M | $5,100,000 → $5.1M | $12,000 → $12K
 */
export function abbreviateDollars(amount: number): string {
  const n = Math.round(amount);
  if (n >= 1_000_000) {
    const m = n / 1_000_000;
    const str = Number.isInteger(m) ? String(m) : m.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
    return `$${str}M`;
  }
  if (n >= 10_000) {
    const k = n / 1_000;
    const str = Number.isInteger(k) ? String(k) : k.toFixed(1).replace(/\.0$/, '');
    return `$${str}K`;
  }
  return `$${n.toLocaleString('en-US')}`;
}

export function resolveActivityPayout(activityName: string, multiplier: number): BonusPayoutDisplay {
  const entry = matchByAlias(activityName, loadPayoutsDb());
  const multStr = Number.isInteger(multiplier) ? `${multiplier}X` : `${multiplier}X`;

  if (!entry || entry.type === 'variable') {
    const scope = entry?.type === 'variable' ? entry.scope : 'Varies by lobby & rank';
    return {
      boostedText: null,
      baseText: null,
      scopeText: `${multStr} Pay • ${scope}`,
    };
  }

  const flat = entry.flatBonus ?? 0;

  if (entry.type === 'fixed') {
    const orig = entry.base + flat;
    const boosted = entry.base * multiplier + flat;
    return {
      boostedText: abbreviateDollars(boosted),
      baseText: abbreviateDollars(orig),
      scopeText: entry.scope,
    };
  }

  if (entry.type === 'range') {
    const origMin = entry.min + flat;
    const origMax = entry.max + flat;
    const boostMin = entry.min * multiplier + flat;
    const boostMax = entry.max * multiplier + flat;
    const prefix = entry.approx ? '~' : '';
    return {
      boostedText: `${prefix}${abbreviateDollars(boostMin)}–${abbreviateDollars(boostMax)}`,
      baseText: `${abbreviateDollars(origMin)}–${abbreviateDollars(origMax)}`,
      scopeText: entry.scope,
    };
  }

  // cap
  const origCap = entry.max + flat;
  const boostCap = entry.max * multiplier + flat;
  return {
    boostedText: `Up to ${abbreviateDollars(boostCap)}`,
    baseText: abbreviateDollars(origCap),
    scopeText: entry.scope,
  };
}

/**
 * 3-Tier Activity Artwork Resolver:
 *  1. Scraped Rockstar Newswire section artwork matching activity tokens
 *  2. Curated `assets/activity_art.json` alias map
 *  3. null (renderer draws a clean multiplier-tinted diagonal gradient)
 */
function resolveActivityArtwork(activityName: string, sections: ArticleSection[]): string | null {
  // Tier 1: Rockstar Newswire section image matching strong activity words
  const tokens = normalizeKey(activityName)
    .split(/\s+/)
    .filter((t) => t.length >= 4 && !['missions', 'series', 'sell', 'daily', 'income', 'bonus', 'bonuses', 'lessons'].includes(t));

  if (tokens.length > 0) {
    for (const sec of sections) {
      if (!sec.image || !sec.text) continue;
      const heading = normalizeKey(sec.text.split('\n')[0] ?? '');
      if (heading && tokens.some((t) => heading.includes(t))) {
        return sec.image;
      }
    }
  }

  // Tier 2: Curated `assets/activity_art.json`
  const curated = matchByAlias(activityName, loadActivityArtDb());
  if (curated?.url) return curated.url;

  // Tier 3: Fallback gradient handled in renderer.ts
  return null;
}

// ── Static Maps & Pools (Preserved from existing codebase) ────────────────────

const FALLBACK_ITEM_MAP: Record<string, string> = {
  'tire smoke': 'https://gta.wiki/w/Tire_Smoke',
  'tire smokes': 'https://gta.wiki/w/Tire_Smoke',
  'racing suit': 'https://gta.wiki/w/Racing_Outfits',
  'racing suits': 'https://gta.wiki/w/Racing_Outfits',
  horn: 'https://gta.wiki/w/Horns',
  horns: 'https://gta.wiki/w/Horns',
  'horn customization': 'https://gta.wiki/w/Horns',
  "benny's upgrades": 'https://gta.wiki/w/Benny%27s_Original_Motor_Works',
  "benny's original motor works": 'https://gta.wiki/w/Benny%27s_Original_Motor_Works',
  'hsw upgrades': 'https://gta.wiki/w/Hao%27s_Special_Works',
  "hao's special works": 'https://gta.wiki/w/Hao%27s_Special_Works',
  'turbo tuning': 'https://gta.wiki/w/Turbo_Tuning',
  turbo: 'https://gta.wiki/w/Turbo',
  'ls car meet membership': 'https://gta.wiki/w/LS_Car_Meet',
  'ls car meet': 'https://gta.wiki/w/LS_Car_Meet',
  'eclipse blvd garage': 'https://gta.wiki/w/Eclipse_Blvd_Garage',
  'salvage yard': 'https://gta.wiki/w/Salvage_Yard',
  'salvage yard property': 'https://gta.wiki/w/Salvage_Yard',
  'salvage yard properties': 'https://gta.wiki/w/Salvage_Yard',
  'salvage yard upgrades': 'https://gta.wiki/w/Salvage_Yard',
  'auto shop': 'https://gta.wiki/w/Auto_Shop',
  'auto shop properties': 'https://gta.wiki/w/Auto_Shop',
  'auto shop upgrades': 'https://gta.wiki/w/Auto_Shop',
  garage: 'https://gta.wiki/w/Garages',
  garages: 'https://gta.wiki/w/Garages',
  agency: 'https://gta.wiki/w/Agency',
  arcade: 'https://gta.wiki/w/Arcade',
  nightclub: 'https://gta.wiki/w/Nightclub',
  'nightclub properties': 'https://gta.wiki/w/Nightclubs',
  bunker: 'https://gta.wiki/w/Bunker',
  'mc clubhouse': 'https://gta.wiki/w/Clubhouse',
  kosatka: 'https://gta.wiki/w/Kosatka',
  facility: 'https://gta.wiki/w/Facility',
  hangar: 'https://gta.wiki/w/Hangar',
  apartment: 'https://gta.wiki/w/Apartments',
  apartments: 'https://gta.wiki/w/Apartments',
  'hands on car wash': 'https://gta.wiki/w/Hands_On_Car_Wash',
  'higgins helitours': 'https://gta.wiki/w/Higgins_Helitours',
  'smoke on the water': 'https://gta.wiki/w/Smoke_on_the_Water',
  'smoke on the water dispensary': 'https://gta.wiki/w/Smoke_on_the_Water',
  'garment factory': 'https://gta.wiki/w/Darnell_Bros_Garment_Factory',
  'bail office': 'https://gta.wiki/w/Bail_Enforcement_Office',
  vinewood: 'https://gta.wiki/w/Vinewood_Club_Garage',
  'vinewood club garage': 'https://gta.wiki/w/Vinewood_Club_Garage',
};

// Standard GTA Online base prices for weapons, melee & throwables when wiki infobox omits/mismatches.
const GUN_VAN_FALLBACK_PRICES: Record<string, number> = {
  'combat shotgun': 295000,
  railgun: 730000,
  'battle rifle': 497500,
  'heavy rifle': 450000,
  'service carbine': 370000,
  'military rifle': 397500,
  'precision rifle': 450000,
  'tactical smg': 325000,
  'up n atomizer': 399000,
  widowmaker: 499000,
  'unholy hellbringer': 449000,
  'compact emp launcher': 525000,
  'stun gun': 375000,
  rpg: 26250,
  'homing launcher': 75000,
  'grenade launcher': 32400,
  'compact grenade launcher': 45000,
  minigun: 50000,
  'micro smg': 3750,
  'machine pistol': 6250,
  'mini smg': 8900,
  smg: 7500,
  'assault smg': 12550,
  'combat pdw': 11750,
  nightstick: 400,
  'baseball bat': 0,
  bat: 0,
  crowbar: 0,
  'golf club': 0,
  knife: 400,
  hammer: 500,
  hatchet: 750,
  machete: 8900,
  switchblade: 1950,
  'battle axe': 9500,
  'pool cue': 6250,
  wrench: 7150,
  'brass knuckles': 7500,
  'knuckle duster': 7500,
  'broken bottle': 300,
  'antique cavalry dagger': 2000,
  flashlight: 5750,
  'tear gas': 150,
  molotovs: 200,
  'molotov cocktail': 200,
  'proximity mines': 1000,
  'sticky bomb': 600,
  'pipe bomb': 500,
  grenade: 250,
};

const GUN_VAN_WEAPON_POOL: string[] = Array.from(new Set([
  'Marksman Rifle Mk II',
  'Heavy Sniper Mk II',
  'Special Carbine Mk II',
  'Carbine Rifle Mk II',
  'Assault Rifle Mk II',
  'Bullpup Rifle Mk II',
  'Combat MG Mk II',
  'Heavy Revolver Mk II',
  'Pump Shotgun Mk II',
  'SNS Pistol Mk II',
  'Pistol Mk II',
  'SMG Mk II',
  'Marksman Rifle',
  'Heavy Sniper',
  'Sniper Rifle',
  'Special Carbine',
  'Carbine Rifle',
  'Assault Rifle',
  'Bullpup Rifle',
  'Advanced Rifle',
  'Compact Rifle',
  'Service Carbine',
  'Military Rifle',
  'Battle Rifle',
  'Precision Rifle',
  'Heavy Rifle',
  'El Strickler Military Rifle',
  'Combat MG',
  'Heavy Pistol',
  'Vintage Pistol',
  'Combat Pistol',
  'AP Pistol',
  'Marksman Pistol',
  'Ceramic Pistol',
  'Perico Pistol',
  'Stun Gun',
  'Heavy Revolver',
  'Double Action Revolver',
  'Navy Revolver',
  'SNS Pistol',
  'Pistol',
  'Heavy Shotgun',
  'Combat Shotgun',
  'Bullpup Shotgun',
  'Pump Shotgun',
  'Sawed-Off Shotgun',
  'Sweeper Shotgun',
  'Assault Shotgun',
  'Tactical SMG',
  'Combat PDW',
  'Mini SMG',
  'Machine Pistol',
  'Assault SMG',
  'Micro SMG',
  'SMG',
  'Minigun',
  'MG',
  'Up-n-Atomizer',
  'Railgun',
  'Widowmaker',
  'Unholy Hellbringer',
  'Compact EMP Launcher',
  'Compact Grenade Launcher',
  'Grenade Launcher',
  'Homing Launcher',
  'RPG',
  'Flare Gun',
  'Fire Extinguisher',
  'Jerry Can',
  'Sticky Bomb',
  'Pipe Bomb',
  'Proximity Mines',
  'Molotov Cocktail',
  'Molotovs',
  'Tear Gas',
  'Grenade',
  'Antique Cavalry Dagger',
  'Stone Hatchet',
  'Battle Axe',
  'Brass Knuckles',
  'Knuckle Duster',
  'Broken Bottle',
  'Switchblade',
  'Pool Cue',
  'Golf Club',
  'Nightstick',
  'Machete',
  'Crowbar',
  'Hatchet',
  'Wrench',
  'Hammer',
  'Flashlight',
  'Knife',
  'Baseball Bat',
  'Bat',
])).sort((a, b) => b.length - a.length);

// Standalone properties (excludes standalone vehicle upgrades like "Avenger Upgrades and Modifications")
const STANDALONE_PROPERTY_RE =
  /propert(?:y|ies)|car wash|helitours|dispensary|nightclub|bunker|hangar|arcade|agency|facility|clubhouse|salvage yard|auto shop|bail office|garment factory|executive office|warehouse|apartment|penthouse|garage|garages|meth|cocaine|counterfeit|weed farm|document forgery|acid lab/i;

const NON_VEHICLE_MISC_RE =
  /membership|tire smoke|performance upgrade|conversion|tuning|\bhorn\b|livery|clothing|suits?|helmet|\bservice\b/i;

const VEHICLE_UPGRADE_LINE_RE =
  /^(.+?)\s+(?:upgrades?(?:\s+(?:and|&)\s+modifications?)?|modifications?|renovations?)$/i;

const INLINE_UPGRADE_SUFFIX_RE =
  /\s*(?:,?\s*including|\s+(?:and|&|\+))\s+(?:its\s+)?(?:upgrades?(?:\s+(?:and|&)\s+modifications?)?|modifications?|renovations?)$/i;

// ── Utility Helpers ───────────────────────────────────────────────────────────

function cleanWikiUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(encodeURI(decodeURI(raw.trim())));
    if (u.hostname.endsWith('gta.wiki') || u.hostname.endsWith('rockstargames.com')) {
      u.search = '';
      u.hash = '';
    }
    return u.toString().replace('https://gta.wiki/wiki/', 'https://gta.wiki/w/');
  } catch {
    return null;
  }
}

function resolveItemWikiUrl(name: string): string | null {
  const key = normalizeKey(name);
  if (key && FALLBACK_ITEM_MAP[key]) return cleanWikiUrl(FALLBACK_ITEM_MAP[key]);
  const itemLink = lookupItemLink(name);
  if (itemLink) return cleanWikiUrl(itemLink.url);
  return null;
}

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T, idx: number) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let cursor = 0;
  async function worker(): Promise<void> {
    while (cursor < items.length) {
      const i = cursor++;
      out[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return out;
}

function cleanTitle(raw: string): string {
  return raw
    .replace(/^(GTA Online|Grand Theft Auto Online)\s*[:–-]?\s*/i, '')
    .replace(/[A-Z][a-z]+ \d{1,2},?\s*\d{4}\s*/g, '')
    .trim();
}

// ── Date Range, Countdown & Real Role Ping Helpers ────────────────────────────

const MONTH_INDEX: Record<string, number> = {
  january: 0, jan: 0,
  february: 1, feb: 1,
  march: 2, mar: 2,
  april: 3, apr: 3,
  may: 4,
  june: 5, jun: 5,
  july: 6, jul: 6,
  august: 7, aug: 7,
  september: 8, sep: 8, sept: 8,
  october: 9, oct: 9,
  november: 10, nov: 10,
  december: 11, dec: 11,
};

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function parsePublishedAtUTC(publishedAt: string): Date {
  if (/^\d{4}-\d{2}-\d{2}T/.test(publishedAt)) {
    const d = new Date(publishedAt);
    if (!isNaN(d.getTime())) return d;
  }
  const m = publishedAt.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
  if (m) {
    const month = parseInt(m[1], 10) - 1;
    const day = parseInt(m[2], 10);
    let year = parseInt(m[3], 10);
    if (year < 100) year += 2000;
    return new Date(Date.UTC(year, month, day, 9, 0, 0));
  }
  const d = new Date(publishedAt);
  return isNaN(d.getTime()) ? new Date() : d;
}

function computeEventTiming(
  publishedAt: string,
  igta: IGTAData | null,
): { dateRange: string; endUnix: number } {
  const start = parsePublishedAtUTC(publishedAt);
  const startYear = start.getUTCFullYear();
  const startMonth = start.getUTCMonth();

  const headerPool = [
    ...(igta?.bonusGroups ?? []).map((g) => g.headerLabel),
    ...(igta?.discountGroups ?? []).map((g) => g.headerLabel),
    igta?.weekDates ?? '',
    igta?.summary ?? '',
  ].join(' | ');

  let endDateUTC: Date | null = null;
  const throughM = headerPool.match(/through\s+([A-Z][a-z]+)\s+(\d{1,2})/i);
  if (throughM) {
    const mon = MONTH_INDEX[throughM[1].toLowerCase()];
    const day = parseInt(throughM[2], 10);
    if (mon !== undefined && day >= 1 && day <= 31) {
      const year = mon < startMonth && startMonth >= 10 ? startYear + 1 : startYear;
      endDateUTC = new Date(Date.UTC(year, mon, day + 1, 9, 0, 0));
    }
  }

  if (!endDateUTC) {
    endDateUTC = new Date(Date.UTC(startYear, startMonth, start.getUTCDate() + 7, 9, 0, 0));
  }

  const displayEnd = new Date(endDateUTC.getTime() - 24 * 60 * 60 * 1000);
  const sMon = MONTH_SHORT[start.getUTCMonth()];
  const sDay = start.getUTCDate();
  const eMon = MONTH_SHORT[displayEnd.getUTCMonth()];
  const eDay = displayEnd.getUTCDate();
  const eYear = displayEnd.getUTCFullYear();

  const dateRange =
    sMon === eMon
      ? `${sMon} ${sDay} – ${eDay}, ${eYear}`
      : `${sMon} ${sDay} – ${eMon} ${eDay}, ${eYear}`;

  return { dateRange, endUnix: Math.floor(endDateUTC.getTime() / 1000) };
}

/**
 * Returns 1–2 complete sentences — NEVER truncates mid-sentence with ellipsis.
 */
function buildThemeSummary(article: Article, igta: IGTAData | null): string {
  let raw = igta?.summary?.trim() || '';
  if (!raw && article.sections?.[0]?.text) {
    const lines = article.sections[0].text
      .split('\n\n')
      .map((p) => p.replace(/^#{1,6}\s+/, '').trim())
      .filter((p) => p.length > 30 && !p.startsWith('•'));
    raw = lines.slice(1, 3).join(' ') || lines[0] || '';
  }
  if (!raw) raw = article.excerpt?.trim() || cleanTitle(article.title);

  const normalized = raw.replace(/\s+/g, ' ').trim();
  const sentences = (normalized.match(/[^.!?]+[.!?]+/g) ?? [normalized])
    .map((s) => s.trim())
    .filter(Boolean);

  if (sentences.length === 0) return '';
  if (sentences.length >= 2) {
    const two = `${sentences[0]} ${sentences[1]}`;
    if (two.length <= 360) return two;
  }
  // Always return a complete sentence (never chop mid-sentence!)
  const first = sentences[0];
  return /[.!?]$/.test(first) ? first : `${first}.`;
}

let cachedAutoRoleId: string | null | undefined;

async function resolveDiscordRoleId(): Promise<string | null> {
  if (process.env.DISABLE_PING === 'true') return null;

  // 1. Explicit numeric DISCORD_PING_ROLE_ID
  const explicitId = (process.env.DISCORD_PING_ROLE_ID ?? '').trim();
  if (/^\d{15,22}$/.test(explicitId)) return explicitId;

  // 2. Explicit DISCORD_PING_MENTION if formatted as <@&ROLE_ID> or numeric snowflake
  const mentionEnv = (process.env.DISCORD_PING_MENTION ?? '').trim();
  if (/^\d{15,22}$/.test(mentionEnv)) return mentionEnv;
  const tagM = mentionEnv.match(/^<@&(\d{15,22})>$/);
  if (tagM) return tagM[1];

  // 3. Auto-resolve real role ID via DISCORD_BOT_TOKEN + DISCORD_WEBHOOK_URL guild lookup
  if (cachedAutoRoleId !== undefined) return cachedAutoRoleId;
  const botToken = process.env.DISCORD_BOT_TOKEN;
  const webhookUrl = process.env.DISCORD_WEBHOOK_URL;
  if (!botToken || !webhookUrl) {
    cachedAutoRoleId = null;
    return null;
  }

  try {
    const whRes = await fetch(webhookUrl);
    if (!whRes.ok) {
      cachedAutoRoleId = null;
      return null;
    }
    const wh = (await whRes.json()) as { guild_id?: string };
    if (!wh.guild_id) {
      cachedAutoRoleId = null;
      return null;
    }
    const rolesRes = await fetch(`https://discord.com/api/v10/guilds/${wh.guild_id}/roles`, {
      headers: { Authorization: `Bot ${botToken}` },
    });
    if (!rolesRes.ok) {
      cachedAutoRoleId = null;
      return null;
    }
    const roles = (await rolesRes.json()) as Array<{ id: string; name: string }>;
    const preferredPatterns = [
      /^ping\s*gta\s*online$/i,
      /^gta\s*weekly$/i,
      /^gta\s*updates?$/i,
      /gta\s*online/i,
    ];
    for (const pat of preferredPatterns) {
      const hit = roles.find((r) => pat.test(r.name.trim()));
      if (hit) {
        cachedAutoRoleId = hit.id;
        console.log(`  [fmt] resolved Discord ping role "${hit.name}" (<@&${hit.id}>)`);
        return hit.id;
      }
    }
  } catch {
    /* ignore lookup failure */
  }

  cachedAutoRoleId = null;
  return null;
}

async function buildPingHeader(
  article: Article,
  igta: IGTAData | null,
): Promise<{ content: string; allowed_mentions: { parse: string[]; roles?: string[] } }> {
  const { dateRange, endUnix } = computeEventTiming(article.publishedAt, igta);
  const summary = buildThemeSummary(article, igta);
  const roleId = await resolveDiscordRoleId();

  const allowedMentions: { parse: string[]; roles?: string[] } = roleId
    ? { parse: [], roles: [roleId] }
    : { parse: [] };

  const headline = roleId
    ? `<@&${roleId}> — **GTA Online Weekly Update** (${dateRange})`
    : `**GTA Online Weekly Update** (${dateRange})`;

  const lines = [headline, `⏳ Ends <t:${endUnix}:f> (<t:${endUnix}:R>)`];
  if (summary) lines.push(`> ${summary}`);

  return {
    content: lines.join('\n').slice(0, MAX_CONTENT_CHARS),
    allowed_mentions: allowedMentions,
  };
}

// ── Section Builder Internal Model ────────────────────────────────────────────

interface SectionEntry {
  key: string;
  title: string;
  color: number;
  location: string;
  footerText: string;
  thumbnail?: { url: string };
  attachment: DiscordAttachment;
}

function calcEmbedChars(embed: DiscordEmbed): number {
  let total = 0;
  if (embed.title) total += embed.title.length;
  if (embed.description) total += embed.description.length;
  if (embed.footer?.text) total += embed.footer.text.length;
  for (const f of embed.fields ?? []) {
    total += f.name.length + f.value.length;
  }
  return total;
}

function sectionToEmbed(sec: SectionEntry): DiscordEmbed {
  const embed: DiscordEmbed = {
    title: sec.title.slice(0, 256),
    color: sec.color,
    image: { url: `attachment://${sec.attachment.filename}` },
    footer: { text: sec.footerText.slice(0, 2048) },
  };
  // Only include concise 📍 Location on dealerships, showrooms, Gun Van, Free & Test, and Salvage Yard.
  // Never emit per-embed wiki link bars or redundant `author` headers.
  if (sec.location.trim()) {
    embed.description = `📍 **Location:** ${sec.location.trim()}`.slice(0, MAX_DESC_CHARS);
  }
  if (sec.thumbnail) {
    embed.thumbnail = sec.thumbnail;
  }
  return embed;
}

// ── Section Parsing Helpers ───────────────────────────────────────────────────

function multVal(m: string): number {
  return parseFloat(m.match(/^(\d+(?:\.\d+)?)/)?.[1] ?? '0');
}

function parseWeeklyChallenge(
  raw: string,
  sections: ArticleSection[],
): {
  title: string;
  subtext: string | null;
  rewardPill: string;
  imageUrl: string | null;
} {
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  const rewardM = cleaned.match(/\b(GTA\$[0-9,]+|\$[0-9,]+)/i);
  let rewardPill = 'GTA$100,000';
  if (rewardM) {
    const val = rewardM[1].trim();
    rewardPill = val.toUpperCase().startsWith('GTA$') ? val.toUpperCase() : `GTA${val}`;
  }

  // Split concise bold objective from trailing "to earn..." subtext when possible
  const toEarnM = cleaned.match(/^(.+?)\s+to\s+(?:earn|receive|unlock|get)\s+(.+?)\.?$/i);
  let title = cleaned;
  let subtext: string | null = null;
  if (toEarnM && toEarnM[1].length >= 12) {
    title = toEarnM[1].trim();
    subtext = `Earn ${toEarnM[2].trim()}`;
  }

  const imageUrl = resolveActivityArtwork(cleaned, sections);
  return { title, subtext, rewardPill, imageUrl };
}

// ── Gun Van Parsing (Dual Standard + GTA+ Badges & Fallback Prices) ──────────

interface ParsedGunVanWeapon {
  name: string;
  matched: boolean;
  standardPct: number | null;
  standardFree: boolean;
  gtaPlusPct: number | null;
  gtaPlusFree: boolean;
}

function findRockstarSectionText(sections: ArticleSection[], pattern: RegExp): string | null {
  for (let i = 1; i < sections.length; i++) {
    const sec = sections[i];
    const headingMatch = sec.text.match(/^##\s+(.+)$/m);
    const heading = headingMatch?.[1] ?? sec.text.split('\n')[0];
    if (pattern.test(heading)) {
      return sec.text.replace(/^##\s+.+\n?/m, '').trim();
    }
  }
  return null;
}

function parseGunVanChunkDiscounts(chunk: string): {
  standardPct: number | null;
  standardFree: boolean;
  gtaPlusPct: number | null;
  gtaPlusFree: boolean;
} {
  let standardPct: number | null = null;
  let standardFree = false;
  let gtaPlusPct: number | null = null;
  let gtaPlusFree = false;

  const gtaPlusFreeRe = /(?:free\s+(?:for|with)\s+gta\+|gta\+\s*(?:members?)?\s*[:–-]?\s*free)/i;
  const gtaPlusPctRe = /(?:(\d+(?:\.\d+)?)%\s*off\s*(?:for|with)\s+gta\+|gta\+\s*(?:members?)?\s*[:–-]?\s*(\d+(?:\.\d+)?)%\s*off)/i;

  if (gtaPlusFreeRe.test(chunk)) gtaPlusFree = true;
  const gpPctM = chunk.match(gtaPlusPctRe);
  if (gpPctM) {
    gtaPlusPct = parseFloat(gpPctM[1] ?? gpPctM[2]);
  }

  const withoutGtaPlus = chunk
    .replace(/(?:free|\d+(?:\.\d+)?%\s*off)\s*(?:for|with)\s+gta\+(?:\s*members?)?/gi, '')
    .replace(/gta\+(?:\s*members?)?\s*[:–-]?\s*(?:free|\d+(?:\.\d+)?%\s*off)/gi, '');

  const stdPctM = withoutGtaPlus.match(/(\d+(?:\.\d+)?)%\s*off/i);
  if (stdPctM) {
    standardPct = parseFloat(stdPctM[1]);
  } else if (/\bfree\b/i.test(withoutGtaPlus)) {
    standardFree = true;
  }

  return { standardPct, standardFree, gtaPlusPct, gtaPlusFree };
}

function parseGunVanText(text: string): ParsedGunVanWeapon[] {
  if (!text) return [];
  let chunks = text.split('|').map((s) => s.trim()).filter(Boolean);
  if (chunks.length <= 1) chunks = text.split(/\n+/).map((s) => s.trim()).filter(Boolean);
  if (chunks.length <= 1) chunks = text.split(/\.\s+/).map((s) => s.trim().replace(/\.$/, '')).filter(Boolean);

  const items: ParsedGunVanWeapon[] = [];

  for (const rawChunk of chunks) {
    const chunk = rawChunk.replace(/^[-•*]\s+/, '').trim();
    if (!chunk) continue;
    let matchedName: string | null = null;
    for (const w of GUN_VAN_WEAPON_POOL) {
      const escaped = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
      const re = new RegExp(`\\b${escaped}\\b`, 'i');
      if (re.test(chunk)) {
        matchedName = w;
        break;
      }
    }
    const parsedDisc = parseGunVanChunkDiscounts(chunk);
    const fallbackName = chunk
      .replace(/\s*\([^)]*(?:%|off|free|gta\+)[^)]*\)\s*/gi, '')
      .replace(/\s*[–—-]\s*(?:\d+%\s*off|free).*$/i, '')
      .trim();

    items.push({
      name: matchedName ?? (fallbackName || chunk),
      matched: Boolean(matchedName),
      ...parsedDisc,
    });
  }

  return items;
}

function mergeGunVanWeapons(
  rockstar: ParsedGunVanWeapon[],
  igta: ParsedGunVanWeapon[],
): ParsedGunVanWeapon[] {
  const out = new Map<string, ParsedGunVanWeapon>();

  const upsert = (item: ParsedGunVanWeapon, prefer: boolean) => {
    const key = normalizeKey(item.name);
    if (!key) return;
    const ex = out.get(key);
    if (!ex) {
      out.set(key, { ...item });
      return;
    }
    if (prefer || ex.standardPct === null) {
      if (item.standardPct !== null) ex.standardPct = item.standardPct;
    }
    if (item.standardFree) ex.standardFree = true;
    if (item.gtaPlusFree) ex.gtaPlusFree = true;
    if (prefer || ex.gtaPlusPct === null) {
      if (item.gtaPlusPct !== null) ex.gtaPlusPct = item.gtaPlusPct;
    }
    if (!ex.matched && item.matched) {
      ex.name = item.name;
      ex.matched = true;
    }
  };

  for (const r of rockstar) upsert(r, true);
  for (const i of igta) upsert(i, false);
  const all = Array.from(out.values());
  const matchedOnly = all.filter((w) => w.matched);
  return matchedOnly.length > 0 ? matchedOnly : all;
}

// ── Showroom / Car Meet / Salvage Yard Parsers ────────────────────────────────

function dedupShowroomLivery(line: string): { text: string; livery: string | null } {
  const stripped = line.replace(/^[-•*]\s+/, '').trim();
  const m = stripped.match(/^(.+?)\s+with\s+(?:the\s+)?(.+?)\s+(?:livery|design|vanity\s+plate|plate)\b(.*)$/i);
  if (!m) return { text: stripped, livery: null };
  const base = m[1].trim();
  const suffixWord = /plate/i.test(stripped) ? 'Plate' : 'Livery';
  return { text: base, livery: `${m[2].trim()} ${suffixWord}` };
}

function parseVehicleLine(raw: string): { name: string; vehicleClass: string | null; subtitle: string | null } {
  const cleanedRaw = raw.replace(/[.]+$/, '').trim();
  const { text, livery } = dedupShowroomLivery(cleanedRaw);
  const clsM = text.match(/\s*\(([^)]+)\)\s*$/);
  const vehicleClass = clsM && !/claimable/i.test(clsM[1]) ? clsM[1].trim() : null;
  const name = clsM ? text.slice(0, text.length - clsM[0].length).trim() : text.trim();
  return { name, vehicleClass, subtitle: livery };
}

function parseLuckyWheelLine(raw: string): { name: string; vehicleClass: string | null; subtitle: string | null } {
  const podiumM = raw.match(/(?:podium\s+vehicle,?\s+(?:the\s+)?|win\s+(?:the\s+)?)([A-Z][^.,;]+?)(?:\.|$)/i);
  if (podiumM) {
    return parseVehicleLine(podiumM[1].trim());
  }
  return parseVehicleLine(raw);
}

function splitShowrooms(freeVehicles: string[]): { pdm: string[]; luxury: string[] } {
  const pdm: string[] = [];
  const luxury: string[] = [];
  let bucket: 'pdm' | 'luxury' = 'pdm';

  for (const line of freeVehicles) {
    if (line.startsWith('**')) {
      const h = line.replace(/\*\*/g, '').toLowerCase();
      if (/luxury\s*autos/.test(h)) bucket = 'luxury';
      else if (/premium\s*deluxe|simeon/.test(h)) bucket = 'pdm';
      continue;
    }
    if (bucket === 'luxury') luxury.push(line);
    else pdm.push(line);
  }
  return { pdm, luxury };
}

interface ParsedSalvageTarget {
  robberyName: string;
  vehicleRawName: string;
  vehicleClass: string | null;
  subtitle: string | null;
  claimable: boolean;
}

function parseSalvageLine(line: string): ParsedSalvageTarget {
  const cleaned = line.replace(/^[-•*]\s+/, '').trim();
  const claimable = /\(claimable\)|[—–-]\s*claimable\b|\bclaimable\b/i.test(cleaned);

  let robberyName = 'SALVAGE ROBBERY';
  let rest = cleaned;
  const robM = cleaned.match(/^(?:The\s+)?([A-Za-z\s]+?Robbery)\s*[:–—-]\s*(.+)$/i);
  if (robM) {
    robberyName = robM[1].trim().toUpperCase();
    rest = robM[2].trim();
  }

  rest = rest.replace(/\s*\(claimable\)\s*/gi, ' ').replace(/\s*[–—-]\s*claimable\b.*$/i, '').trim();

  let subtitle: string | null = null;
  const withM = rest.match(/\s+with\s+(.+)$/i);
  if (withM) {
    subtitle = withM[1].trim();
    rest = rest.slice(0, withM.index).trim();
  }

  const clsM = rest.match(/\s*\(([^)]+)\)\s*$/);
  const vehicleClass = clsM ? clsM[1].trim() : null;
  const vehicleRawName = clsM ? rest.slice(0, rest.length - clsM[0].length).trim() : rest.trim();

  return { robberyName, vehicleRawName, vehicleClass, subtitle, claimable };
}

function parseRaceLine(line: string): { name: string; restrictions: string | null } {
  const m = line.match(/^(.+?)\s*\(([^)]+)\)\s*$/);
  return m ? { name: m[1].trim(), restrictions: m[2].trim() } : { name: line.trim(), restrictions: null };
}

// ── Discount Store Enrichment, Upgrade Merging & Cross-Referencing ────────────

interface RawDiscountEntry {
  raw: string;
  pct: number;
  hasUpgrades?: boolean;
}

interface EnrichedDiscountItem {
  rawName: string;
  displayTitle: string;
  pct: number;
  isFree: boolean;
  isProperty: boolean;
  store: StoreSlug;
  manufacturer: string | null;
  vehicleClass: string | null;
  subtitle: string | null;
  price: number | null;
  salePrice: number | null;
  image: string | null;
}

type ActiveDiscountLookup = Map<string, { pct: number; isFree: boolean }>;

/**
 * Deduplicates discounts AND merges vehicle upgrade entries (both inline
 * "Mammoth Avenger including Upgrades and Modifications" and sibling lines like
 * "Avenger Upgrades and Modifications") into their parent vehicle card so no
 * phantom Properties & Upgrades card is created.
 */
function collectAndMergeRawDiscounts(igta: IGTAData): RawDiscountEntry[] {
  const effective: IGTADiscount[] =
    igta.discountGroups.length > 0
      ? igta.discountGroups.flatMap((g) => g.items)
      : igta.discounts;

  const dedup = new Map<string, RawDiscountEntry>();
  for (const d of effective) {
    for (const rawItem of d.vehicles) {
      const clean = rawItem.trim();
      if (!clean) continue;
      let normalizedRaw = clean;
      let hasUpgrades = false;

      if (INLINE_UPGRADE_SUFFIX_RE.test(normalizedRaw)) {
        normalizedRaw = normalizedRaw.replace(INLINE_UPGRADE_SUFFIX_RE, '').trim();
        hasUpgrades = true;
      }

      const key = normalizeKey(normalizedRaw);
      if (!key) continue;
      const prev = dedup.get(key);
      if (!prev) {
        dedup.set(key, { raw: normalizedRaw, pct: d.pct, hasUpgrades });
      } else {
        if (d.pct > prev.pct) prev.pct = d.pct;
        if (hasUpgrades) prev.hasUpgrades = true;
      }
    }
  }

  const allEntries = Array.from(dedup.values());
  const upgradeOnlyIndices = new Set<number>();

  // Identify standalone "<Vehicle> Upgrades and Modifications" entries and merge into parent vehicle
  for (let i = 0; i < allEntries.length; i++) {
    const entry = allEntries[i];
    if (STANDALONE_PROPERTY_RE.test(entry.raw)) continue;
    const upgM = entry.raw.match(VEHICLE_UPGRADE_LINE_RE);
    if (!upgM) continue;

    const baseKey = normalizeKey(upgM[1]);
    if (!baseKey || baseKey.length < 3) continue;

    const parent = allEntries.find((candidate, ci) => {
      if (ci === i) return false;
      const candKey = normalizeKey(candidate.raw.replace(/\s*\([^)]+\)\s*/g, ' '));
      return candKey === baseKey || candKey.includes(baseKey);
    });

    if (parent) {
      parent.hasUpgrades = true;
      upgradeOnlyIndices.add(i);
      console.log(`  [fmt] merged "${entry.raw}" → "${parent.raw}" (Incl. Upgrades & Mods)`);
    }
  }

  return allEntries.filter((_, idx) => !upgradeOnlyIndices.has(idx));
}

async function enrichDiscountItem(entry: RawDiscountEntry): Promise<EnrichedDiscountItem | null> {
  const { raw, pct, hasUpgrades } = entry;
  const isFree = pct >= 100;
  const cm = raw.match(/\s*\(([^)]+)\)\s*$/);
  const parsedCls = cm ? cm[1].trim() : null;
  const name = cm ? raw.slice(0, raw.length - cm[0].length).trim() : raw;
  const subtitle = hasUpgrades ? 'Incl. Upgrades & Mods' : null;

  const isStandaloneProperty = STANDALONE_PROPERTY_RE.test(raw) && !/\bkosatka\b/i.test(raw);
  const isMiscNonVehicle = NON_VEHICLE_MISC_RE.test(raw);
  const isUnmatchedUpgrade = !isStandaloneProperty && VEHICLE_UPGRADE_LINE_RE.test(name);

  if (isUnmatchedUpgrade || isMiscNonVehicle) {
    // Only keep genuine standalone properties in Properties & Upgrades; drop orphan upgrade stubs
    if (!isStandaloneProperty) return null;
  }

  if (isStandaloneProperty) {
    const wikiUrl = resolveItemWikiUrl(name) ?? resolveItemWikiUrl(raw);
    const info: VehicleInfo = wikiUrl
      ? await fetchWikiEntityInfo(name, wikiUrl).catch(
          () => ({ price: null, image: null, manufacturer: null, vehicleClass: null, store: null }) as VehicleInfo,
        )
      : { price: null, image: null, manufacturer: null, vehicleClass: null, store: null };
    const salePrice = isFree ? 0 : info.price !== null ? Math.round(info.price * (1 - pct / 100)) : null;

    return {
      rawName: name,
      displayTitle: name,
      pct,
      isFree,
      isProperty: true,
      store: 'properties',
      manufacturer: null,
      vehicleClass: 'Property',
      subtitle,
      price: info.price,
      salePrice,
      image: info.image,
    };
  }

  const info = await fetchVehicleInfo(name).catch(
    () => ({ price: null, image: null, manufacturer: null, vehicleClass: null, store: null }) as VehicleInfo,
  );

  const split = splitManufacturerAndModel(name);
  const manufacturer = info.manufacturer ?? split.manufacturer;
  const vehicleClass = parsedCls ?? info.vehicleClass;
  const store: StoreSlug = info.store ?? inferStoreFallback(vehicleClass, info.price, name);
  const salePrice = isFree ? 0 : info.price !== null ? Math.round(info.price * (1 - pct / 100)) : null;
  const displayTitle = stripLeadingManufacturer(name, manufacturer);

  return {
    rawName: name,
    displayTitle,
    pct,
    isFree,
    isProperty: false,
    store,
    manufacturer,
    vehicleClass,
    subtitle,
    price: info.price,
    salePrice,
    image: info.image,
  };
}

function buildActiveDiscountLookup(items: EnrichedDiscountItem[]): ActiveDiscountLookup {
  const map: ActiveDiscountLookup = new Map();
  for (const item of items) {
    if (item.isProperty) continue;
    const keys = [
      normalizeKey(item.rawName),
      normalizeKey(item.displayTitle),
      normalizeKey(splitManufacturerAndModel(item.rawName).model),
    ].filter(Boolean);
    for (const k of keys) {
      const prev = map.get(k);
      if (!prev || item.pct > prev.pct) {
        map.set(k, { pct: item.pct, isFree: item.isFree });
      }
    }
  }
  return map;
}

function lookupActiveDiscount(
  vehicleName: string,
  discountMap: ActiveDiscountLookup,
): { pct: number; isFree: boolean } | null {
  const candidates = [
    normalizeKey(vehicleName),
    normalizeKey(splitManufacturerAndModel(vehicleName).model),
  ].filter(Boolean);
  for (const k of candidates) {
    const hit = discountMap.get(k);
    if (hit) return hit;
  }
  return null;
}

// ── Section Builders ──────────────────────────────────────────────────────────

async function buildBonusesSection(article: Article, igta: IGTAData): Promise<SectionEntry | null> {
  const rawBonuses: IGTABonus[] =
    igta.bonusGroups.length > 0
      ? igta.bonusGroups.flatMap((g) => g.items)
      : igta.bonuses;

  const sections = article.sections ?? [];
  const dedup = new Map<string, BonusActivityCardData>();

  for (const b of rawBonuses) {
    const act = b.activity.trim();
    if (!act) continue;
    const key = normalizeKey(act);
    const val = multVal(b.multiplier);
    const multLabel = b.multiplier
      .replace(/×/g, 'X')
      .replace(/\band\b/gi, '&')
      .replace(/\s+/g, ' ')
      .trim()
      .toUpperCase();

    const existing = dedup.get(key);
    if (existing && existing.multiplierValue >= val) continue;

    dedup.set(key, {
      title: act,
      multiplierLabel: multLabel,
      multiplierValue: val,
      imageUrl: resolveActivityArtwork(act, sections),
      payout: resolveActivityPayout(act, val || 2),
    });
  }

  const allCards = Array.from(dedup.values()).sort((a, b) => b.multiplierValue - a.multiplierValue);
  const headlineBonuses = allCards.filter((c) => c.multiplierValue >= 3);
  const standardBonuses = allCards.filter((c) => c.multiplierValue < 3);

  const weeklyChallenge = igta.weeklyChallenge
    ? parseWeeklyChallenge(igta.weeklyChallenge, sections)
    : null;

  const rewardsAndUnlocks: string[] = [];
  for (const rg of igta.rewardGroups ?? []) {
    for (const line of rg.items) rewardsAndUnlocks.push(line);
  }
  if (igta.whatsNew) {
    for (const line of igta.whatsNew.split('\n').map((l) => l.trim()).filter(Boolean)) {
      rewardsAndUnlocks.push(line);
    }
  }

  if (allCards.length === 0 && !weeklyChallenge && rewardsAndUnlocks.length === 0) {
    return null;
  }

  const cfg = getStoreConfig('bonuses');
  const buffer = await renderBonusesInfographic({
    weeklyChallenge,
    headlineBonuses,
    standardBonuses,
    rewardsAndUnlocks,
  });

  const maxMult = allCards.length > 0 ? allCards[0].multiplierValue : 2;
  const maxMultStr = Number.isInteger(maxMult) ? String(maxMult) : String(maxMult);
  const footerText =
    allCards.length > 0
      ? `${allCards.length} active bonus${allCards.length === 1 ? '' : 'es'} • Up to ${maxMultStr}X GTA$ & RP • Payouts exclude public lobby bonuses`
      : 'Weekly Challenge active • Payouts exclude public lobby bonuses';

  return {
    key: 'bonuses',
    title: cfg.name,
    color: hexToInt(cfg.color),
    location: '', // No filler location on Weekly Bonuses & Challenge
    footerText,
    thumbnail: await resolveValidThumbnail(cfg.logo_url),
    attachment: {
      filename: 'bonuses.webp',
      buffer,
      contentType: 'image/webp',
    },
  };
}

async function buildDiscountStoreSections(
  igta: IGTAData,
): Promise<{ sections: SectionEntry[]; discountLookup: ActiveDiscountLookup }> {
  const rawDiscounts = collectAndMergeRawDiscounts(igta);
  if (rawDiscounts.length === 0) {
    return { sections: [], discountLookup: new Map() };
  }

  const enrichedRaw = await mapWithConcurrency(rawDiscounts, 5, enrichDiscountItem);
  const enriched = enrichedRaw.filter((x): x is EnrichedDiscountItem => x !== null);
  const discountLookup = buildActiveDiscountLookup(enriched);

  const byStore = new Map<StoreSlug, EnrichedDiscountItem[]>();
  for (const item of enriched) {
    const arr = byStore.get(item.store) ?? [];
    arr.push(item);
    byStore.set(item.store, arr);
  }

  const sections: SectionEntry[] = [];
  for (const slug of STORE_ORDER) {
    const items = byStore.get(slug);
    if (!items || items.length === 0) continue;

    items.sort((a, b) => {
      if (a.price === null && b.price === null) return b.pct - a.pct;
      if (a.price === null) return 1;
      if (b.price === null) return -1;
      return b.price - a.price;
    });

    const cards: StoreVehicleCardData[] = items.map((item) => {
      const badges: BadgeSpec[] = item.isFree
        ? [{ label: 'FREE', tone: 'lime' }]
        : [{ label: `${item.pct}% OFF`, tone: 'red' }];

      return {
        name: item.displayTitle,
        manufacturer: item.manufacturer,
        vehicleClass: item.vehicleClass,
        subtitle: item.subtitle,
        imageUrl: item.image,
        originalPrice: item.price,
        salePrice: item.salePrice,
        isFree: item.isFree,
        badges,
      };
    });

    const cfg = getStoreConfig(slug);
    const buffer = await renderStoreVehicleGrid(cards);

    const pcts = items.filter((i) => !i.isFree).map((i) => i.pct);
    const hasFree = items.some((i) => i.isFree);
    const maxPct = pcts.length > 0 ? Math.max(...pcts) : 0;
    const minPct = pcts.length > 0 ? Math.min(...pcts) : 0;

    const itemNoun = slug === 'properties' ? 'property' : 'vehicle';
    const itemPlural = slug === 'properties' ? 'properties' : 'vehicles';
    const countLabel = `${items.length} discounted ${items.length === 1 ? itemNoun : itemPlural}`;
    let discSummary = '';
    if (hasFree && maxPct > 0) discSummary = `FREE & up to ${maxPct}% off`;
    else if (hasFree) discSummary = 'FREE this week';
    else if (minPct === maxPct) discSummary = `${maxPct}% off`;
    else discSummary = `${minPct}%–${maxPct}% off`;

    sections.push({
      key: slug,
      title: cfg.name,
      color: hexToInt(cfg.color),
      location: cfg.location,
      footerText: `${countLabel} • ${discSummary}`,
      thumbnail: await resolveValidThumbnail(cfg.logo_url),
      attachment: {
        filename: `${cfg.slug}.webp`,
        buffer,
        contentType: 'image/webp',
      },
    });
  }

  return { sections, discountLookup };
}

async function buildGunVanSection(article: Article, igta: IGTAData): Promise<SectionEntry | null> {
  const rockstarText = findRockstarSectionText(article.sections ?? [], /\bgun\s*van\b/i);
  const rItems = rockstarText ? parseGunVanText(rockstarText) : [];
  const iItems = igta.gunVan ? parseGunVanText(igta.gunVan) : [];
  const merged = mergeGunVanWeapons(rItems, iItems);
  if (merged.length === 0) return null;

  const enriched = await mapWithConcurrency(merged, 5, async (w) => {
    const wikiUrl = resolveItemWikiUrl(w.name);
    const info = await fetchWikiEntityInfo(w.name, wikiUrl).catch(
      () => ({ price: null, image: null, manufacturer: null, vehicleClass: null, store: null }) as VehicleInfo,
    );

    const fallbackPrice = GUN_VAN_FALLBACK_PRICES[normalizeKey(w.name)];
    const basePrice =
      info.price !== null
        ? info.price
        : fallbackPrice !== undefined
          ? fallbackPrice
          : null;

    const badges: BadgeSpec[] = [];
    if (w.standardFree) badges.push({ label: 'FREE', tone: 'lime' });
    else if (w.standardPct !== null) badges.push({ label: `${w.standardPct}% OFF`, tone: 'red' });

    if (w.gtaPlusFree) badges.push({ label: 'GTA+ FREE', tone: 'purple' });
    else if (w.gtaPlusPct !== null) badges.push({ label: `GTA+ ${w.gtaPlusPct}% OFF`, tone: 'purple' });

    const effectivePct = w.standardPct ?? 0;
    const isFreeDisplay = w.standardFree || basePrice === 0;
    const salePrice = isFreeDisplay
      ? 0
      : basePrice !== null && effectivePct > 0
        ? Math.round(basePrice * (1 - effectivePct / 100))
        : basePrice;

    const card: WeaponCardData = {
      name: w.name,
      imageUrl: info.image,
      originalPrice: basePrice && basePrice > 0 ? basePrice : null,
      salePrice,
      isFree: isFreeDisplay,
      badges,
    };

    return card;
  });

  const cfg = getStoreConfig('gun_van');
  const buffer = await renderWeaponGrid(enriched);

  const maxPct = Math.max(
    0,
    ...merged.map((w) => Math.max(w.standardPct ?? 0, w.gtaPlusPct ?? 0)),
  );
  const hasFree = merged.some((w) => w.standardFree || w.gtaPlusFree);
  const suffix = hasFree
    ? maxPct > 0
      ? `Up to ${maxPct}% off & GTA+ FREE`
      : 'FREE offers available'
    : maxPct > 0
      ? `Up to ${maxPct}% off`
      : 'Weekly rotation';

  return {
    key: 'gun_van',
    title: cfg.name,
    color: hexToInt(cfg.color),
    location: cfg.location,
    footerText: `${merged.length} featured weapon${merged.length === 1 ? '' : 's'} • ${suffix}`,
    thumbnail: await resolveValidThumbnail(cfg.logo_url),
    attachment: {
      filename: 'gun_van.webp',
      buffer,
      contentType: 'image/webp',
    },
  };
}

async function buildShowroomSection(
  key: 'pdm' | 'luxury_autos',
  rawLines: string[],
  discountLookup: ActiveDiscountLookup,
): Promise<SectionEntry | null> {
  if (rawLines.length === 0) return null;

  let onSaleCount = 0;
  let maxSalePct = 0;

  const cards = await mapWithConcurrency(rawLines, 5, async (raw) => {
    const parsed = parseVehicleLine(raw);
    const info = await fetchVehicleInfo(parsed.name).catch(
      () => ({ price: null, image: null, manufacturer: null, vehicleClass: null, store: null }) as VehicleInfo,
    );
    const split = splitManufacturerAndModel(parsed.name);
    const manufacturer = info.manufacturer ?? split.manufacturer;
    const displayTitle = stripLeadingManufacturer(parsed.name, manufacturer);

    // Cross-reference against active weekly discounts!
    const disc = lookupActiveDiscount(parsed.name, discountLookup);
    const badges: BadgeSpec[] = [];
    let salePrice = info.price;
    let isFree = false;

    if (disc) {
      onSaleCount++;
      if (disc.pct > maxSalePct) maxSalePct = disc.pct;
      if (disc.isFree) {
        isFree = true;
        salePrice = 0;
        badges.push({ label: 'FREE', tone: 'lime' });
      } else {
        badges.push({ label: `${disc.pct}% OFF`, tone: 'red' });
        if (info.price !== null) {
          salePrice = Math.round(info.price * (1 - disc.pct / 100));
        }
      }
    }

    const card: StoreVehicleCardData = {
      name: displayTitle,
      manufacturer,
      vehicleClass: parsed.vehicleClass ?? info.vehicleClass,
      subtitle: parsed.subtitle,
      imageUrl: info.image,
      originalPrice: info.price,
      salePrice,
      isFree,
      badges,
    };
    return card;
  });

  const cfg = getStoreConfig(key);
  const buffer = await renderStoreVehicleGrid(cards);

  const footerText =
    onSaleCount > 0
      ? `${cards.length} showroom vehicle${cards.length === 1 ? '' : 's'} • ${onSaleCount} on sale (${maxSalePct >= 100 ? 'FREE' : `${maxSalePct}% off`})`
      : `${cards.length} showroom vehicle${cards.length === 1 ? '' : 's'} available to test & purchase`;

  return {
    key,
    title: cfg.name,
    color: hexToInt(cfg.color),
    location: cfg.location,
    footerText,
    thumbnail: await resolveValidThumbnail(cfg.logo_url),
    attachment: {
      filename: `${cfg.slug}.webp`,
      buffer,
      contentType: 'image/webp',
    },
  };
}

function extractPrizeRideVehicleAndRequirement(line: string): {
  vehicleName: string;
  vehicleClass: string | null;
  requirement: string;
} {
  const cleaned = line.replace(/[.]+$/, '').trim();
  const toWinM = cleaned.match(/^(.+?)\s+to\s+win\s+(?:the\s+)?(.+)$/i);
  if (toWinM) {
    const parsed = parseVehicleLine(toWinM[2]);
    return {
      vehicleName: parsed.name,
      vehicleClass: parsed.vehicleClass,
      requirement: toWinM[1].trim(),
    };
  }
  const colonM = cleaned.match(/^([^:–—-]+?)\s*[:–—-]\s*(.+)$/);
  if (colonM) {
    const parsed = parseVehicleLine(colonM[1]);
    return {
      vehicleName: parsed.name,
      vehicleClass: parsed.vehicleClass,
      requirement: colonM[2].trim(),
    };
  }
  const parsed = parseVehicleLine(cleaned);
  return {
    vehicleName: parsed.name,
    vehicleClass: parsed.vehicleClass,
    requirement: 'LS Car Meet Prize Ride Challenge',
  };
}

async function buildFreeAndTestSection(
  igta: IGTAData,
  discountLookup: ActiveDiscountLookup,
): Promise<SectionEntry | null> {
  interface RawRoleEntry {
    vehicleName: string;
    vehicleClass: string | null;
    subtitle: string | null;
    roleLabel: string;
    roleTone: BadgeTone;
    rightBadges: BadgeSpec[];
    bottomNote: string | null;
    crossCheckDiscount: boolean;
  }

  const entries: RawRoleEntry[] = [];

  for (const lw of igta.luckyWheel ?? []) {
    const parsed = parseLuckyWheelLine(lw);
    if (!parsed.name) continue;
    entries.push({
      vehicleName: parsed.name,
      vehicleClass: parsed.vehicleClass,
      subtitle: parsed.subtitle,
      roleLabel: 'PODIUM',
      roleTone: 'gold',
      rightBadges: [{ label: 'FREE', tone: 'lime' }],
      bottomNote: 'Spin the Lucky Wheel at The Diamond Casino',
      crossCheckDiscount: false,
    });
  }

  const cmEntries = igta.carMeetEntries?.length
    ? igta.carMeetEntries
    : (igta.carMeet ?? []).map((text) => ({
        role: (/prize\s*ride|place\s+top|finish\s+in\s+the\s+top|win\s+the/i.test(text)
          ? 'prize_ride'
          : 'test_track') as 'hsw' | 'prize_ride' | 'test_track',
        text,
      }));

  const roleOrder: Record<string, number> = { prize_ride: 0, hsw: 1, test_track: 2 };
  const sortedCm = [...cmEntries].sort((a, b) => roleOrder[a.role] - roleOrder[b.role]);

  for (const cm of sortedCm) {
    if (cm.role === 'prize_ride') {
      const { vehicleName, vehicleClass, requirement } = extractPrizeRideVehicleAndRequirement(cm.text);
      if (!vehicleName) continue;
      entries.push({
        vehicleName,
        vehicleClass,
        subtitle: null,
        roleLabel: 'PRIZE RIDE',
        roleTone: 'purple',
        rightBadges: [{ label: 'FREE', tone: 'lime' }],
        bottomNote: requirement,
        crossCheckDiscount: false,
      });
    } else if (cm.role === 'hsw') {
      const parsed = parseVehicleLine(cm.text);
      if (!parsed.name) continue;
      entries.push({
        vehicleName: parsed.name,
        vehicleClass: parsed.vehicleClass,
        subtitle: parsed.subtitle ?? 'HSW Premium Test Ride',
        roleLabel: 'HSW',
        roleTone: 'cyan',
        rightBadges: [],
        bottomNote: 'PS5, Xbox Series X|S & PC Enhanced',
        crossCheckDiscount: true,
      });
    } else {
      const parsed = parseVehicleLine(cm.text);
      if (!parsed.name) continue;
      entries.push({
        vehicleName: parsed.name,
        vehicleClass: parsed.vehicleClass,
        subtitle: parsed.subtitle,
        roleLabel: 'TEST TRACK',
        roleTone: 'blue',
        rightBadges: [],
        bottomNote: null,
        crossCheckDiscount: true,
      });
    }
  }

  if (entries.length === 0) return null;

  const cards = await mapWithConcurrency(entries, 5, async (e) => {
    const info = await fetchVehicleInfo(e.vehicleName).catch(
      () => ({ price: null, image: null, manufacturer: null, vehicleClass: null, store: null }) as VehicleInfo,
    );
    const split = splitManufacturerAndModel(e.vehicleName);
    const manufacturer = info.manufacturer ?? split.manufacturer;
    const displayTitle = stripLeadingManufacturer(e.vehicleName, manufacturer);

    const rightBadges = [...e.rightBadges];
    let salePrice = info.price;
    let isFree = false;

    if (e.crossCheckDiscount) {
      const disc = lookupActiveDiscount(e.vehicleName, discountLookup);
      if (disc) {
        if (disc.isFree) {
          isFree = true;
          salePrice = 0;
          rightBadges.push({ label: 'FREE', tone: 'lime' });
        } else {
          rightBadges.push({ label: `${disc.pct}% OFF`, tone: 'red' });
          if (info.price !== null) {
            salePrice = Math.round(info.price * (1 - disc.pct / 100));
          }
        }
      }
    }

    const card: RoleVehicleCardData = {
      name: displayTitle,
      roleLabel: e.roleLabel,
      roleTone: e.roleTone,
      manufacturer,
      vehicleClass: e.vehicleClass ?? info.vehicleClass,
      subtitle: e.subtitle,
      imageUrl: info.image,
      rightBadges,
      bottomNote: e.bottomNote,
      originalPrice: info.price,
      salePrice,
      isFree,
    };

    return card;
  });

  const cfg = getStoreConfig('free_test');
  const buffer = await renderRoleVehicleGrid(cards);

  return {
    key: 'free_test',
    title: cfg.name,
    color: hexToInt(cfg.color),
    location: cfg.location,
    footerText: `${cards.length} featured vehicle${cards.length === 1 ? '' : 's'} • Casino Podium, Prize Ride & LS Car Meet`,
    thumbnail: await resolveValidThumbnail(cfg.logo_url),
    attachment: {
      filename: 'free_test.webp',
      buffer,
      contentType: 'image/webp',
    },
  };
}

async function buildSalvageYardSection(igta: IGTAData): Promise<SectionEntry | null> {
  if (!igta.salvageYard) return null;
  const lines = igta.salvageYard.split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) return null;

  const bonusM = igta.salvageYard.match(/(\d+(?:\.\d+)?)\s*[xX×]\s*(?:GTA\$|payout|payouts|cash|reward)/i);
  const bonusMult = bonusM ? bonusM[1] : null;
  const parsedTargets = lines.map(parseSalvageLine);

  const cards = await mapWithConcurrency(parsedTargets, 5, async (t) => {
    const info = await fetchVehicleInfo(t.vehicleRawName).catch(
      () => ({ price: null, image: null, manufacturer: null, vehicleClass: null, store: null }) as VehicleInfo,
    );
    const split = splitManufacturerAndModel(t.vehicleRawName);
    const manufacturer = info.manufacturer ?? split.manufacturer;
    const displayTitle = stripLeadingManufacturer(t.vehicleRawName, manufacturer);

    const card: RoleVehicleCardData = {
      name: displayTitle,
      roleLabel: t.robberyName,
      roleTone: 'orange',
      manufacturer,
      vehicleClass: t.vehicleClass ?? info.vehicleClass,
      subtitle: t.subtitle,
      imageUrl: info.image,
      rightBadges: t.claimable ? [{ label: 'CLAIMABLE', tone: 'green' }] : [],
      bottomNote: t.claimable
        ? 'Claimable ($20,000 • $10,000 w/ Document Forgery)'
        : bonusMult
          ? `${bonusMult}X Salvage & Sale Payout Active`
          : 'Sell or Salvage Target',
      originalPrice: info.price,
    };

    return { claimable: t.claimable, card };
  });

  const cfg = getStoreConfig('salvage_yard');
  const buffer = await renderRoleVehicleGrid(cards.map((c) => c.card));
  const claimableCount = cards.filter((c) => c.claimable).length;

  return {
    key: 'salvage_yard',
    title: cfg.name,
    color: hexToInt(cfg.color),
    location: cfg.location,
    footerText:
      claimableCount > 0
        ? `${cards.length} robbery targets • ${claimableCount} claimable vehicle${claimableCount === 1 ? '' : 's'}`
        : `${cards.length} robbery targets • Weekly Salvage Yard rotation`,
    thumbnail: await resolveValidThumbnail(cfg.logo_url),
    attachment: {
      filename: 'salvage_yard.webp',
      buffer,
      contentType: 'image/webp',
    },
  };
}

function classifyTrial(sub: IGTARaceSubgroup): {
  category: string;
  tone: BadgeTone;
  payoutHint: string;
} {
  const l = sub.label.toLowerCase();
  if (/hsw/.test(l)) {
    return { category: 'HSW TIME TRIAL', tone: 'purple', payoutHint: 'GTA$250,000 Par Time' };
  }
  if (/premium\s*race/.test(l)) {
    return { category: 'PREMIUM RACE', tone: 'gold', payoutHint: 'GTA$100,000 1st Place' };
  }
  return { category: 'TIME TRIAL', tone: 'blue', payoutHint: 'GTA$100,000 Par Time' };
}

async function buildRotatingTrialsSection(igta: IGTAData): Promise<SectionEntry | null> {
  const highlights: RotatingHighlightItem[] = [];
  const trials: TrialCardData[] = [];

  if (igta.fibPriority?.length) {
    const fileTitle = igta.fibPriority[0].trim();
    const wikiInfo = await fetchWikiEntityInfo(fileTitle, null).catch(
      () => ({ price: null, image: null, manufacturer: null, vehicleClass: null, store: null }) as VehicleInfo,
    );
    highlights.push({
      tag: 'FIB PRIORITY FILE',
      tagTone: 'cyan',
      title: fileTitle,
      subtitle: 'Darnell Inc. Garment Factory • High-Payout File',
      imageUrl: wikiInfo.image,
    });
  }

  if (igta.heistTargets?.length) {
    const isMulti = igta.heistTargets.length > 1;
    const rawHeaderMatch = igta.rawText.match(/###\s+([^\n]*(?:heist|kortz)[^\n]*)/i);
    const heistTitle = rawHeaderMatch
      ? rawHeaderMatch[1].replace(/\s*primary\s*targets?\s*$/i, '').trim()
      : 'Heist Primary Targets';

    if (isMulti) {
      highlights.push({
        tag: 'HEIST PRIMARY TARGETS',
        tagTone: 'gold',
        title: heistTitle || 'Heist Primary Targets',
        items: igta.heistTargets,
      });
    } else {
      const targetTitle = igta.heistTargets[0];
      const wikiInfo = await fetchWikiEntityInfo(targetTitle, null).catch(
        () => ({ price: null, image: null, manufacturer: null, vehicleClass: null, store: null }) as VehicleInfo,
      );
      highlights.push({
        tag: 'HEIST PRIMARY TARGET',
        tagTone: 'gold',
        title: targetTitle,
        subtitle: 'Weekly Featured Heist Target',
        imageUrl: wikiInfo.image,
      });
    }
  }

  for (const sub of igta.raceSubgroups ?? []) {
    const meta = classifyTrial(sub);
    for (const raw of sub.lines) {
      const { name, restrictions } = parseRaceLine(raw);
      if (!name) continue;
      trials.push({
        category: meta.category,
        tone: meta.tone,
        name,
        restriction: restrictions,
        payoutHint: meta.payoutHint,
      });
    }
  }

  if (highlights.length === 0 && trials.length === 0) return null;

  const cfg = getStoreConfig('rotating_trials');
  const buffer = await renderRotatingTrialsInfographic({ highlights, trials });

  const footerParts: string[] = [];
  if (highlights.length > 0) footerParts.push(`${highlights.length} rotating target${highlights.length === 1 ? '' : 's'}`);
  if (trials.length > 0) footerParts.push(`${trials.length} weekly race & time trial${trials.length === 1 ? '' : 's'}`);

  return {
    key: 'rotating_trials',
    title: cfg.name,
    color: hexToInt(cfg.color),
    location: '', // No filler location on Rotating Content & Weekly Trials
    footerText: footerParts.join(' • '),
    thumbnail: await resolveValidThumbnail(cfg.logo_url),
    attachment: {
      filename: 'rotating_trials.webp',
      buffer,
      contentType: 'image/webp',
    },
  };
}

// ── Shared Link Buttons ActionRow ─────────────────────────────────────────────

function buildSharedActionRow(articleUrl: string, hasGtaPlus: boolean): DiscordActionRow {
  const buttons: DiscordLinkButton[] = [
    {
      type: 2,
      style: 5,
      label: 'GTAWeb Map',
      url: GTAWEB_MAP_URL,
      emoji: { name: '🗺️', id: null },
    },
    {
      type: 2,
      style: 5,
      label: 'Rockstar Newswire',
      url: cleanWikiUrl(articleUrl) ?? articleUrl,
      emoji: { name: '📰', id: null },
    },
  ];
  if (hasGtaPlus) {
    buttons.push({
      type: 2,
      style: 5,
      label: 'GTA+ Benefits',
      url: GTA_PLUS_URL,
      emoji: { name: '⭐', id: null },
    });
  }
  return { type: 1, components: buttons };
}

// ── 10-Embed / 10-Attachment / 6,000-Char Enforcement & Overflow Packer ──────

export function packSectionsIntoMessages(
  sections: SectionEntry[],
  pingHeader: { content: string; allowed_mentions: { parse: string[]; roles?: string[] } },
  articleUrl: string,
  hasGtaPlus: boolean,
): DiscordMessagePayload[] {
  if (sections.length === 0) {
    return [
      {
        content: pingHeader.content,
        allowed_mentions: pingHeader.allowed_mentions,
        embeds: [],
        attachments: [],
        components: [buildSharedActionRow(articleUrl, hasGtaPlus)],
      },
    ];
  }

  const batches: SectionEntry[][] = [];
  let current: SectionEntry[] = [];
  let currentChars = 0;

  for (const sec of sections) {
    const embed = sectionToEmbed(sec);
    const chars = calcEmbedChars(embed);

    if (
      current.length > 0 &&
      (current.length >= MAX_EMBEDS_PER_MSG ||
        current.length >= MAX_ATTACHMENTS_PER_MSG ||
        currentChars + chars > MAX_EMBED_CHARS_HARD)
    ) {
      batches.push(current);
      current = [];
      currentChars = 0;
    }

    current.push(sec);
    currentChars += chars;
  }
  if (current.length > 0) batches.push(current);

  const actionRow = buildSharedActionRow(articleUrl, hasGtaPlus);

  return batches.map((batch, batchIdx) => {
    const isFirst = batchIdx === 0;
    const isLast = batchIdx === batches.length - 1;
    const embeds = batch.map(sectionToEmbed);
    const totalChars = embeds.reduce((s, e) => s + calcEmbedChars(e), 0);

    console.log(
      `    msg[${batchIdx + 1}/${batches.length}]: ${embeds.length} embed(s), ${batch.length} attachment(s), ${totalChars} embed chars${isFirst ? ' [primary]' : ' [silent overflow]'}`,
    );

    return {
      content: isFirst ? pingHeader.content : '',
      allowed_mentions: isFirst ? pingHeader.allowed_mentions : { parse: [] },
      embeds,
      attachments: batch.map((s) => s.attachment),
      ...(isLast ? { components: [actionRow] } : {}),
    };
  });
}

// ── Main Export ───────────────────────────────────────────────────────────────

export async function formatArticleMessages(
  article: Article,
  igta?: IGTAData | null,
): Promise<DiscordMessagePayload[]> {
  const effectiveIgta: IGTAData = igta ?? {
    bonuses: [],
    discounts: [],
    bonusGroups: [],
    discountGroups: [],
    rewardGroups: [],
    freeVehicles: [],
    extras: [],
    imageUrls: [],
    sourceUrl: '',
    rawText: '',
  };

  console.log(`  [fmt] Building single-post visual layout for "${cleanTitle(article.title) || article.title}"...`);

  const showrooms = splitShowrooms(effectiveIgta.freeVehicles);
  const sections: SectionEntry[] = [];

  // 1. Weekly Bonuses & Challenge (photo-driven + payout engine)
  const bonusesSec = await buildBonusesSection(article, effectiveIgta);
  if (bonusesSec) sections.push(bonusesSec);

  // 2. Active Discount Stores (with vehicle upgrade merging + cross-ref lookup)
  const { sections: discountSecs, discountLookup } = await buildDiscountStoreSections(effectiveIgta);
  sections.push(...discountSecs);

  // 3. Gun Van Inventory & Discounts
  const gunVanSec = await buildGunVanSection(article, effectiveIgta);
  if (gunVanSec) sections.push(gunVanSec);

  // 4. Premium Deluxe Motorsport (cross-referenced against weekly discounts)
  const pdmSec = await buildShowroomSection('pdm', showrooms.pdm, discountLookup);
  if (pdmSec) sections.push(pdmSec);

  // 5. Luxury Autos (cross-referenced against weekly discounts)
  const luxurySec = await buildShowroomSection('luxury_autos', showrooms.luxury, discountLookup);
  if (luxurySec) sections.push(luxurySec);

  // 6. Free & Test Vehicles (Podium, Prize Ride, HSW, Test Track — Test Track cross-referenced)
  const freeTestSec = await buildFreeAndTestSection(effectiveIgta, discountLookup);
  if (freeTestSec) sections.push(freeTestSec);

  // 7. Salvage Yard Robberies
  const salvageSec = await buildSalvageYardSection(effectiveIgta);
  if (salvageSec) sections.push(salvageSec);

  // 8. Rotating Content & Weekly Trials
  const rotatingSec = await buildRotatingTrialsSection(effectiveIgta);
  if (rotatingSec) sections.push(rotatingSec);

  const hasGtaPlus = Boolean(
    effectiveIgta.gtaPlus ||
      (article.sections ?? []).some((s) => /##\s+GTA\s*(?:\+|plus)/i.test(s.text)),
  );

  const pingHeader = await buildPingHeader(article, igta ?? null);
  const messages = packSectionsIntoMessages(sections, pingHeader, article.url, hasGtaPlus);

  console.log(
    `  [fmt] Ready: ${sections.length} active section(s) → ${messages.length} Discord message(s)`,
  );
  return messages;
}
