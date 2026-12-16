import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import type { Article, ArticleSection } from './fetcher';
import {
  fetchVehicleInfo,
  fetchWikiEntityInfo,
  fetchSalvageYardValues,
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
  renderKortzHeistInfographic,
  renderRotatingTrialsInfographic,
  type HeaderStripSpec,
  type BadgeSpec,
  type BadgeTone,
  type StoreVehicleCardData,
  type WeaponCardData,
  type RoleVehicleCardData,
  type SalvagePricingSpec,
  type BonusActivityCardData,
  type BonusPayoutDisplay,
  type KortzPaintingCardData,
  type FibPriorityCardData,
  type TrialCardData,
} from './renderer';
import { lookupTrialCoord, type TrialKind } from './maps';

// ── Discord Components V2 Types ───────────────────────────────────────────────

export const IS_COMPONENTS_V2_FLAG = 1 << 15; // 32768

export interface V2TextDisplay {
  type: 10;
  content: string;
}

export interface V2MediaGalleryItem {
  media: { url: string };
}

export interface V2MediaGallery {
  type: 12;
  /** STRICT INVARIANT: Always EXACTLY ONE item (never multi-image mosaic galleries!) */
  items: [V2MediaGalleryItem];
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

export type V2ContainerChild = V2TextDisplay | V2MediaGallery;

export interface V2Container {
  type: 17;
  accent_color?: number;
  components: [V2MediaGallery, V2TextDisplay];
}

export type V2TopLevelComponent = V2TextDisplay | V2Container | DiscordActionRow;

export interface DiscordAttachment {
  filename: string;
  buffer: Buffer;
  contentType: string;
}

export interface DiscordMessagePayload {
  flags: number;
  components: V2TopLevelComponent[];
  allowed_mentions: { parse: string[]; roles?: string[] };
  attachments: DiscordAttachment[];
}

// ── Discord Components V2 Hard Limits ─────────────────────────────────────────

const MAX_NESTED_COMPONENTS_PER_MSG = 40;
const MAX_TOP_LEVEL_COMPONENTS_PER_MSG = 10;
const MAX_ATTACHMENTS_PER_MSG = 10;
const MAX_TEXT_CHARS_PER_MSG = 4000;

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
  kortz_heist: {
    name: 'Kortz Center Heist',
    slug: 'kortz_heist',
    color: '#F5B82E',
    location: '',
    logo_url: '',
  },
  rotating_trials: {
    name: 'Rotating Content & Trials',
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

const STORE_HEADER_META: Record<string, { categoryTag: string; logoSlug?: string; blipSlug?: string }> = {
  bonuses:                 { categoryTag: 'WEEKLY BONUSES' },
  warstock:                { categoryTag: 'WEEKLY DISCOUNTS', logoSlug: 'warstock' },
  legendary_motorsport:    { categoryTag: 'WEEKLY DISCOUNTS', logoSlug: 'legendary' },
  southern_sa_super_autos: { categoryTag: 'WEEKLY DISCOUNTS', logoSlug: 'ssasa' },
  elitas_travel:           { categoryTag: 'WEEKLY DISCOUNTS', logoSlug: 'elitas' },
  docktease:               { categoryTag: 'WEEKLY DISCOUNTS', logoSlug: 'docktease' },
  properties:              { categoryTag: 'WEEKLY DISCOUNTS', logoSlug: 'maze_bank' },
  gun_van:                 { categoryTag: 'INVENTORY', blipSlug: 'gun_van_blip' },
  pdm:                     { categoryTag: 'SHOWROOM', logoSlug: 'pdm' },
  luxury_autos:            { categoryTag: 'SHOWROOM', logoSlug: 'luxury_autos' },
  free_test:               { categoryTag: 'FREE & TEST' },
  salvage_yard:            { categoryTag: 'ROBBERIES', blipSlug: 'salvage_yard_blip' },
  kortz_heist:             { categoryTag: 'PRIMARY TARGETS • 1ST SALE / HARD +10% / REPEAT 25%' },
  rotating_trials:         { categoryTag: 'THIS WEEK' },
};

function buildHeaderStrip(key: string, cfg: StoreConfigEntry): HeaderStripSpec {
  const meta = STORE_HEADER_META[key] ?? { categoryTag: 'WEEKLY UPDATE' };
  const titleOverride =
    key === 'gun_van'
      ? 'Gun Van'
      : key === 'salvage_yard'
        ? 'Salvage Yard'
        : key === 'kortz_heist'
          ? 'The Kortz Center Heist'
          : key === 'rotating_trials'
            ? 'Rotating Content & Trials'
            : cfg.name;
  return {
    title: titleOverride,
    accentColor: cfg.color,
    categoryTag: meta.categoryTag,
    ...(meta.logoSlug ? { logoSlug: meta.logoSlug } : {}),
    ...(meta.blipSlug ? { blipSlug: meta.blipSlug } : {}),
  };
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

  for (const item of list) {
    for (const a of item.aliases) {
      if (normalizeKey(a) === needle) return item;
    }
  }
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

function formatFullDollars(amount: number): string {
  return `$${Math.round(amount).toLocaleString('en-US')}`;
}

export function resolveActivityPayout(
  activityName: string,
  multiplier: number,
  preferFullFixed = false,
): BonusPayoutDisplay {
  const entry = matchByAlias(activityName, loadPayoutsDb());
  const multStr = `${multiplier}X`;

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
      boostedText: preferFullFixed ? formatFullDollars(boosted) : abbreviateDollars(boosted),
      baseText: preferFullFixed ? formatFullDollars(orig) : abbreviateDollars(orig),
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

  const origCap = entry.max + flat;
  const boostCap = entry.max * multiplier + flat;
  return {
    boostedText: `Up to ${abbreviateDollars(boostCap)}`,
    baseText: abbreviateDollars(origCap),
    scopeText: entry.scope,
  };
}

function resolveActivityArtwork(activityName: string, sections: ArticleSection[]): string | null {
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

  const curated = matchByAlias(activityName, loadActivityArtDb());
  if (curated?.url) return curated.url;

  return null;
}

// ── Static Maps & Pools ───────────────────────────────────────────────────────

const FALLBACK_ITEM_MAP: Record<string, string> = {
  'tire smoke': 'https://gta.wiki/w/Tire_Smoke',
  'tire smokes': 'https://gta.wiki/w/Tire_Smoke',
  'racing suit': 'https://gta.wiki/w/Racing_Outfits',
  'racing suits': 'https://gta.wiki/w/Racing_Outfits',
  horn: 'https://gta.wiki/w/Horns',
  horns: 'https://gta.wiki/w/Horns',
  "benny's upgrades": 'https://gta.wiki/w/Benny%27s_Original_Motor_Works',
  'hsw upgrades': 'https://gta.wiki/w/Hao%27s_Special_Works',
  'salvage yard': 'https://gta.wiki/w/Salvage_Yard',
  'auto shop': 'https://gta.wiki/w/Auto_Shop',
  garage: 'https://gta.wiki/w/Garages',
  agency: 'https://gta.wiki/w/Agency',
  arcade: 'https://gta.wiki/w/Arcade',
  nightclub: 'https://gta.wiki/w/Nightclub',
  bunker: 'https://gta.wiki/w/Bunker',
  'mc clubhouse': 'https://gta.wiki/w/Clubhouse',
  kosatka: 'https://gta.wiki/w/Kosatka',
  facility: 'https://gta.wiki/w/Facility',
  hangar: 'https://gta.wiki/w/Hangar',
  apartment: 'https://gta.wiki/w/Apartments',
  'hands on car wash': 'https://gta.wiki/w/Hands_On_Car_Wash',
  'higgins helitours': 'https://gta.wiki/w/Higgins_Helitours',
  'smoke on the water': 'https://gta.wiki/w/Smoke_on_the_Water',
  'garment factory': 'https://gta.wiki/w/Darnell_Bros_Garment_Factory',
  'bail office': 'https://gta.wiki/w/Bail_Enforcement_Office',
};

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
  const first = sentences[0];
  return /[.!?]$/.test(first) ? first : `${first}.`;
}

let cachedAutoRoleId: string | null | undefined;

async function resolveDiscordRoleId(): Promise<string | null> {
  if (process.env.DISABLE_PING === 'true') return null;

  const explicitId = (process.env.DISCORD_PING_ROLE_ID ?? '').trim();
  if (/^\d{15,22}$/.test(explicitId)) return explicitId;

  const mentionEnv = (process.env.DISCORD_PING_MENTION ?? '').trim();
  if (/^\d{15,22}$/.test(mentionEnv)) return mentionEnv;
  const tagM = mentionEnv.match(/^<@&(\d{15,22})>$/);
  if (tagM) return tagM[1];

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
): Promise<{ text: string; allowed_mentions: { parse: string[]; roles?: string[] } }> {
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
    text: lines.join('\n'),
    allowed_mentions: allowedMentions,
  };
}

// ── Section Builder Internal Model & V2 Container Conversion ──────────────────

export interface SectionEntry {
  key: string;
  title: string;
  color: number;
  footerText: string;
  attachment: DiscordAttachment;
}

/**
 * Builds a clean 3-component Discord Components V2 `Container` (type: 17) per active section:
 *   1. Container (type: 17, accent_color = store hex)
 *   2. Single-item MediaGallery (type: 12, strictly items.length === 1, zero description/ALT)
 *   3. Compact muted footer TextDisplay (`-# {Store Name} • {summary}`) for Discord Ctrl+F searchability
 *
 * No top Section (type: 9), no top-right Thumbnail (type: 11), no 📍 Location, no duplicate ### title.
 */
export function sectionToV2Container(sec: SectionEntry): V2Container {
  const gallery: V2MediaGallery = {
    type: 12,
    items: [{ media: { url: `attachment://${sec.attachment.filename}` } }],
  };

  const footer: V2TextDisplay = {
    type: 10,
    content: `-# ${sec.title} • ${sec.footerText}`,
  };

  return {
    type: 17,
    accent_color: sec.color,
    components: [gallery, footer],
  };
}

export function countComponentNodes(comp: V2TopLevelComponent): number {
  if (comp.type === 10) return 1;
  if (comp.type === 1) return 1 + comp.components.length;
  // Container (type: 17): 1 + MediaGallery (1) + gallery item (1 conservative) + Footer TextDisplay (1) = 4
  let total = 1;
  for (const child of comp.components) {
    total += 1;
    if (child.type === 12) {
      total += child.items.length;
    }
  }
  return total;
}

export function countComponentChars(comp: V2TopLevelComponent): number {
  if (comp.type === 10) return comp.content.length;
  if (comp.type === 1) {
    return comp.components.reduce((sum, b) => sum + b.label.length, 0);
  }
  let total = 0;
  for (const child of comp.components) {
    if (child.type === 10) total += child.content.length;
  }
  return total;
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

// ── Gun Van Parsing ───────────────────────────────────────────────────────────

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
  robberyPill: string;
  vehicleRawName: string;
  vehicleClass: string | null;
  subtitle: string | null;
  claimable: boolean;
  explicitSellValue: number | null;
}

function parseSalvageLine(line: string): ParsedSalvageTarget {
  const cleaned = line.replace(/^[-•*]\s+/, '').trim();
  const claimable = /\(claimable\)|[—–-]\s*claimable\b|\bclaimable\b/i.test(cleaned);

  // Extract explicit Yusuf sell value if present inline (e.g. "$389,000")
  const sellM = cleaned.match(/\$\s*([0-9]{3},[0-9]{3})/);
  const explicitSellValue = sellM ? parseInt(sellM[1].replace(/,/g, ''), 10) : null;

  // Compact robbery pill: "The Gangbanger Robbery" → "GANGBANGER", "The Cargo Ship Robbery" → "CARGO SHIP"
  let robberyPill = 'ROBBERY';
  let rest = cleaned;
  const robM = cleaned.match(/^(?:The\s+)?([A-Za-z\s]+?)\s*Robbery\s*[:–—-]\s*(.+)$/i);
  if (robM) {
    robberyPill = robM[1].trim().toUpperCase();
    rest = robM[2].trim();
  }

  rest = rest
    .replace(/\s*\(claimable\)\s*/gi, ' ')
    .replace(/\s*[–—-]\s*claimable\b.*$/i, '')
    .replace(/\s*\(\$\s*[0-9,]+\)\s*/g, ' ')
    .trim();

  let subtitle: string | null = null;
  const withM = rest.match(/\s+with\s+(.+)$/i);
  if (withM) {
    subtitle = withM[1].trim();
    rest = rest.slice(0, withM.index).trim();
  }

  const clsM = rest.match(/\s*\(([^)]+)\)\s*$/);
  const vehicleClass = clsM ? clsM[1].trim() : null;
  const vehicleRawName = clsM ? rest.slice(0, rest.length - clsM[0].length).trim() : rest.trim();

  return { robberyPill, vehicleRawName, vehicleClass, subtitle, claimable, explicitSellValue };
}

function shortenPrizeRequirement(raw: string): string {
  const wordToNum: Record<string, string> = {
    one: '1', two: '2', three: '3', four: '4', five: '5',
  };
  let s = raw
    .replace(/\b(one|two|three|four|five)\b/gi, (m) => wordToNum[m.toLowerCase()] ?? m)
    .replace(/\bLS Car Meet Series\b/gi, 'LSCM Series')
    .replace(/\bLS Car Meet\b/gi, 'LSCM')
    .replace(/^Finish\s+in\s+the\s+top\s+/i, 'Top ')
    .replace(/^Place\s+Top\s+/i, 'Top ')
    .replace(/\s+for\s+(\d+)\s+days?\s+in\s+a\s+row/i, ' ($1 days straight)')
    .replace(/\s+races?\b/i, '')
    .replace(/\.+$/, '')
    .trim();
  if (s.length > 36) s = s.replace(/\s+in\s+the\s+/i, ' in ');
  return s;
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

export function collectAndMergeRawDiscounts(igta: IGTAData): RawDiscountEntry[] {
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

  if ((isUnmatchedUpgrade || isMiscNonVehicle) && !isStandaloneProperty) {
    return null;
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

    const isHero = val >= 3;
    dedup.set(key, {
      title: act,
      multiplierLabel: multLabel,
      multiplierValue: val,
      imageUrl: resolveActivityArtwork(act, sections),
      payout: resolveActivityPayout(act, val || 2, isHero),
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
  const buffer = await renderBonusesInfographic(
    {
      weeklyChallenge,
      headlineBonuses,
      standardBonuses,
      rewardsAndUnlocks,
    },
    buildHeaderStrip('bonuses', cfg),
  );

  const maxMult = allCards.length > 0 ? allCards[0].multiplierValue : 2;
  const maxMultStr = String(maxMult);
  const footerText =
    allCards.length > 0
      ? `${allCards.length} active bonus${allCards.length === 1 ? '' : 'es'} • Up to ${maxMultStr}X GTA$ & RP • Payouts exclude public lobby bonuses`
      : 'Weekly Challenge active • Payouts exclude public lobby bonuses';

  return {
    key: 'bonuses',
    title: cfg.name,
    color: hexToInt(cfg.color),
    footerText,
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
        ? [{ label: 'FREE', tone: 'claim' }]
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
    const buffer = await renderStoreVehicleGrid(cards, buildHeaderStrip(slug, cfg));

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
      footerText: `${countLabel} • ${discSummary}`,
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
    if (w.standardFree) badges.push({ label: 'FREE', tone: 'claim' });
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
  const buffer = await renderWeaponGrid(enriched, buildHeaderStrip('gun_van', cfg));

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
    footerText: `${merged.length} featured weapon${merged.length === 1 ? '' : 's'} • ${suffix}`,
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
        badges.push({ label: 'FREE', tone: 'claim' });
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
  const buffer = await renderStoreVehicleGrid(cards, buildHeaderStrip(key, cfg));

  const footerText =
    onSaleCount > 0
      ? `${cards.length} showroom vehicle${cards.length === 1 ? '' : 's'} • ${onSaleCount} on sale (${maxSalePct >= 100 ? 'FREE' : `${maxSalePct}% off`})`
      : `${cards.length} showroom vehicle${cards.length === 1 ? '' : 's'} available to test & purchase`;

  return {
    key,
    title: cfg.name,
    color: hexToInt(cfg.color),
    footerText,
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
      requirement: shortenPrizeRequirement(toWinM[1].trim()),
    };
  }
  const colonM = cleaned.match(/^([^:–—-]+?)\s*[:–—-]\s*(.+)$/);
  if (colonM) {
    const parsed = parseVehicleLine(colonM[1]);
    return {
      vehicleName: parsed.name,
      vehicleClass: parsed.vehicleClass,
      requirement: shortenPrizeRequirement(colonM[2].trim()),
    };
  }
  const parsed = parseVehicleLine(cleaned);
  return {
    vehicleName: parsed.name,
    vehicleClass: parsed.vehicleClass,
    requirement: 'LSCM Prize Ride Challenge',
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
    isFreeToWin: boolean;
    crossCheckDiscount: boolean;
  }

  const entries: RawRoleEntry[] = [];

  // 1. Lucky Wheel Podium (PODIUM purple pill only — no redundant FREE photo pill; FREE + retail strikethrough in price row)
  for (const lw of igta.luckyWheel ?? []) {
    const parsed = parseLuckyWheelLine(lw);
    if (!parsed.name) continue;
    entries.push({
      vehicleName: parsed.name,
      vehicleClass: parsed.vehicleClass,
      subtitle: parsed.subtitle,
      roleLabel: 'PODIUM',
      roleTone: 'purple',
      rightBadges: [],
      bottomNote: 'Casino Lucky Wheel',
      isFreeToWin: true,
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
        roleTone: 'blue',
        rightBadges: [],
        bottomNote: requirement,
        isFreeToWin: true,
        crossCheckDiscount: false,
      });
    } else if (cm.role === 'hsw') {
      const parsed = parseVehicleLine(cm.text);
      if (!parsed.name) continue;
      entries.push({
        vehicleName: parsed.name,
        vehicleClass: parsed.vehicleClass,
        subtitle: parsed.subtitle,
        roleLabel: 'HSW TEST RIDE',
        roleTone: 'cyan',
        rightBadges: [],
        bottomNote: 'PS5, Xbox Series X|S & PC Enhanced',
        isFreeToWin: false,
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
        bottomNote: 'LSCM Test Track',
        isFreeToWin: false,
        crossCheckDiscount: true,
      });
    }
  }

  if (entries.length === 0) return null;

  let freeCount = 0;
  let combinedFreeValue = 0;

  const cards = await mapWithConcurrency(entries, 5, async (e) => {
    const info = await fetchVehicleInfo(e.vehicleName).catch(
      () => ({ price: null, image: null, manufacturer: null, vehicleClass: null, store: null }) as VehicleInfo,
    );
    const split = splitManufacturerAndModel(e.vehicleName);
    const manufacturer = info.manufacturer ?? split.manufacturer;
    const displayTitle = stripLeadingManufacturer(e.vehicleName, manufacturer);

    const rightBadges = [...e.rightBadges];
    let salePrice = info.price;
    let isFree = e.isFreeToWin;

    if (e.isFreeToWin) {
      freeCount++;
      if (info.price && info.price > 0) combinedFreeValue += info.price;
      salePrice = 0;
    } else if (e.crossCheckDiscount) {
      const disc = lookupActiveDiscount(e.vehicleName, discountLookup);
      if (disc) {
        if (disc.isFree) {
          isFree = true;
          salePrice = 0;
          rightBadges.push({ label: 'FREE', tone: 'claim' });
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
      originalPrice: info.price,
      salePrice,
      isFree,
      bottomNote: e.bottomNote,
    };

    return card;
  });

  const cfg = getStoreConfig('free_test');
  const buffer = await renderRoleVehicleGrid(cards, buildHeaderStrip('free_test', cfg));

  const footerText =
    freeCount > 0 && combinedFreeValue > 0
      ? `${cards.length} featured vehicle${cards.length === 1 ? '' : 's'} • ${freeCount} free to win (${abbreviateDollars(combinedFreeValue)} value)`
      : `${cards.length} featured vehicle${cards.length === 1 ? '' : 's'} • Casino Podium, Prize Ride & LS Car Meet`;

  return {
    key: 'free_test',
    title: cfg.name,
    color: hexToInt(cfg.color),
    footerText,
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

  const parsedTargets = lines.map(parseSalvageLine);
  const salvageTable = await fetchSalvageYardValues();

  const cards = await mapWithConcurrency(parsedTargets, 5, async (t) => {
    const info = await fetchVehicleInfo(t.vehicleRawName).catch(
      () => ({ price: null, image: null, manufacturer: null, vehicleClass: null, store: null }) as VehicleInfo,
    );
    const split = splitManufacturerAndModel(t.vehicleRawName);
    const manufacturer = info.manufacturer ?? split.manufacturer;
    const displayTitle = stripLeadingManufacturer(t.vehicleRawName, manufacturer);

    const lookupEntry =
      salvageTable.get(normalizeKey(t.vehicleRawName)) ??
      salvageTable.get(normalizeKey(split.model));

    const isClaimable = t.claimable || lookupEntry?.isClaimable === true;
    const sellValue = t.explicitSellValue ?? lookupEntry?.sellValue ?? null;
    const scrapValue = sellValue !== null ? Math.round(sellValue * 0.8) : null;

    let salvagePricing: SalvagePricingSpec | null = null;
    if (sellValue !== null && scrapValue !== null) {
      salvagePricing = {
        primaryText: `Sell ${abbreviateDollars(sellValue)}`,
        primaryGreen: isClaimable,
        secondaryText: `Scrap ${abbreviateDollars(scrapValue)}`,
        worthLine: isClaimable && info.price ? `Worth ${abbreviateDollars(info.price)}` : null,
      };
    } else if (info.price !== null) {
      // Honest retail fallback when Yusuf sell value is genuinely unavailable on release day
      salvagePricing = {
        primaryText: `Retail ${abbreviateDollars(info.price)}`,
        primaryGreen: false,
        secondaryText: null,
        worthLine: null,
      };
    }

    const card: RoleVehicleCardData = {
      name: displayTitle,
      roleLabel: t.robberyPill,
      roleTone: 'orange',
      manufacturer,
      vehicleClass: t.vehicleClass ?? info.vehicleClass,
      subtitle: t.subtitle,
      imageUrl: info.image,
      rightBadges: isClaimable ? [{ label: 'CLAIMABLE • $20K', tone: 'claim' }] : [],
      salvagePricing,
      bottomNote: null,
    };

    return { claimable: isClaimable, card };
  });

  const cfg = getStoreConfig('salvage_yard');
  const buffer = await renderRoleVehicleGrid(cards.map((c) => c.card), buildHeaderStrip('salvage_yard', cfg));
  const claimableCount = cards.filter((c) => c.claimable).length;

  const footerText =
    claimableCount > 0
      ? `${cards.length} robbery target${cards.length === 1 ? '' : 's'} • ${claimableCount} claimable ($10K w/ Doc Forgery)`
      : `${cards.length} robbery target${cards.length === 1 ? '' : 's'} • 0 claimable this week`;

  return {
    key: 'salvage_yard',
    title: cfg.name,
    color: hexToInt(cfg.color),
    footerText,
    attachment: {
      filename: 'salvage_yard.webp',
      buffer,
      contentType: 'image/webp',
    },
  };
}

// ── Kortz Center Heist Registry & Payout Math ─────────────────────────────────

interface KortzPaintingEntry {
  title: string;
  base_value: number;
  bonus_tag?: string;
  image_path?: string | null;
  wiki_image_url?: string | null;
}

let kortzRegistryCache: Record<string, KortzPaintingEntry> | null = null;

function loadKortzPaintingsRegistry(): Record<string, KortzPaintingEntry> {
  if (kortzRegistryCache) return kortzRegistryCache;
  try {
    const p = join(process.cwd(), 'assets', 'kortz_paintings.json');
    if (existsSync(p)) {
      const raw = JSON.parse(readFileSync(p, 'utf-8')) as Record<string, KortzPaintingEntry>;
      const normalized: Record<string, KortzPaintingEntry> = {};
      for (const [k, v] of Object.entries(raw)) {
        if (k.startsWith('_') || !v || typeof v !== 'object') continue;
        normalized[normalizeKey(k)] = v;
        if (v.title) normalized[normalizeKey(v.title)] = v;
      }
      kortzRegistryCache = normalized;
      return kortzRegistryCache;
    }
  } catch (err) {
    console.warn(`  [fmt] WARN: failed to load kortz_paintings.json: ${(err as Error).message}`);
  }
  kortzRegistryCache = {};
  return kortzRegistryCache;
}

export function abbreviateKortzTier(amount: number): string {
  const n = Math.round(amount);
  if (n >= 1_000_000) {
    const m = (n / 1_000_000).toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
    return `$${m}M`;
  }
  if (n >= 1_000) {
    return `$${Math.round(n / 1_000)}K`;
  }
  return `$${n.toLocaleString('en-US')}`;
}

export function computeKortzPayouts(firstSale: number): {
  firstSale: number;
  hardMode: number;
  repeatSale: number;
  hardShort: string;
  repeatShort: string;
} {
  const base = Math.round(firstSale);
  const hardMode = Math.round(base * 1.10);
  const repeatSale = Math.round(base * 0.25);
  return {
    firstSale: base,
    hardMode,
    repeatSale,
    hardShort: abbreviateKortzTier(hardMode),
    repeatShort: abbreviateKortzTier(repeatSale),
  };
}

export function resolveKortzPainting(rawTarget: string): KortzPaintingCardData {
  // Check for optional weekly payout override in raw text, e.g. "The Outcome of Endeavour ($1,460,000)"
  let overrideSale: number | null = null;
  const priceM = rawTarget.match(/(?:GTA)?\$\s*([\d,]+(?:\.\d+)?)\s*([kKmM])?/);
  if (priceM) {
    const num = parseFloat(priceM[1].replace(/,/g, ''));
    const unit = (priceM[2] ?? '').toLowerCase();
    if (!Number.isNaN(num) && num > 0) {
      overrideSale = Math.round(unit === 'm' ? num * 1_000_000 : unit === 'k' ? num * 1_000 : num);
    }
  }

  const cleanedTitle = rawTarget
    .replace(/\s*\([^)]*(?:\$|bonus|value)[^)]*\)\s*/gi, ' ')
    .replace(/\s*[-–—:]\s*(?:GTA)?\$[\d,]+.*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();

  const key = normalizeKey(cleanedTitle);
  const entry = loadKortzPaintingsRegistry()[key];

  if (!entry) {
    // Unknown painting: clean dark placeholder & omit dollar figures (never invent values)
    return {
      title: cleanedTitle || rawTarget.trim(),
      firstSale: overrideSale,
      ...(overrideSale
        ? (() => {
            const p = computeKortzPayouts(overrideSale);
            return { hardShort: p.hardShort, repeatShort: p.repeatShort };
          })()
        : { hardShort: null, repeatShort: null }),
      bonusTag: null,
      localImagePath: null,
      imageUrl: null,
    };
  }

  const effectiveSale = overrideSale ?? entry.base_value;
  const payouts = computeKortzPayouts(effectiveSale);

  return {
    title: entry.title || cleanedTitle,
    firstSale: payouts.firstSale,
    hardShort: payouts.hardShort,
    repeatShort: payouts.repeatShort,
    bonusTag: entry.bonus_tag ?? null,
    localImagePath: entry.image_path ?? null,
    imageUrl: entry.wiki_image_url ?? null,
  };
}

export async function buildKortzHeistSection(igta: IGTAData): Promise<SectionEntry | null> {
  const targets = (igta.heistTargets ?? []).map((t) => t.trim()).filter(Boolean);
  if (targets.length === 0) return null;

  const cards = targets.map((raw) => resolveKortzPainting(raw));
  const cfg = getStoreConfig('kortz_heist');
  const buffer = await renderKortzHeistInfographic(cards, buildHeaderStrip('kortz_heist', cfg));

  const topSale = Math.max(0, ...cards.map((c) => c.firstSale ?? 0));
  const countLabel = `${cards.length} primary target${cards.length === 1 ? '' : 's'}`;
  const footerText =
    topSale > 0
      ? `${countLabel} • Up to $${topSale.toLocaleString('en-US')} first sale`
      : countLabel;

  return {
    key: 'kortz_heist',
    title: cfg.name,
    color: hexToInt(cfg.color),
    footerText,
    attachment: {
      filename: 'kortz_heist.webp',
      buffer,
      contentType: 'image/webp',
    },
  };
}

// ── FIB Priority File Metadata & Rotating Trials Section ──────────────────────

interface FibFileMeta {
  basePayout: number;
  priorityPayout: number;
  imageUrl: string;
}

const FIB_FILES_DB: Record<string, FibFileMeta> = {
  'the brute force file': {
    basePayout: 158000,
    priorityPayout: 316000,
    imageUrl: 'https://gta.wiki/images/TheBruteForceFileWeek-GTAOe-Header.jpg',
  },
  'the black box file': {
    basePayout: 150000,
    priorityPayout: 300000,
    imageUrl: 'https://gta.wiki/images/TheBlackBoxFileWeek-GTAOe-Header.jpg',
  },
  'the fine art file': {
    basePayout: 150000,
    priorityPayout: 300000,
    imageUrl: 'https://gta.wiki/images/AgentsOfSabotage-GTAOe-TheFineArtFile.jpg',
  },
  'the project breakaway file': {
    basePayout: 150000,
    priorityPayout: 300000,
    imageUrl: 'https://gta.wiki/images/AgentsOfSabotage-GTAOe-TheProjectBreakawayFile.jpg',
  },
};

function classifyTrial(sub: IGTARaceSubgroup): {
  category: string;
  tone: BadgeTone;
  trialKind: TrialKind;
  payoutHint: string;
} {
  const l = sub.label.toLowerCase();
  if (/hsw/.test(l)) {
    return {
      category: 'HSW TIME TRIAL',
      tone: 'purple',
      trialKind: 'hsw_time_trial',
      payoutHint: 'GTA$250,000 Par Time',
    };
  }
  if (/premium\s*race/.test(l)) {
    return {
      category: 'PREMIUM RACE',
      tone: 'gold',
      trialKind: 'premium_race',
      payoutHint: 'GTA$100,000 1st Place',
    };
  }
  return {
    category: 'TIME TRIAL',
    tone: 'blue',
    trialKind: 'time_trial',
    payoutHint: 'GTA$100,000 Par Time',
  };
}

export async function buildRotatingTrialsSection(igta: IGTAData): Promise<SectionEntry | null> {
  let fibPriority: FibPriorityCardData | null = null;
  const trials: TrialCardData[] = [];

  if (igta.fibPriority?.length) {
    const fileTitle = igta.fibPriority[0].trim();
    const known = FIB_FILES_DB[normalizeKey(fileTitle)];
    let imageUrl: string | null = known?.imageUrl ?? null;

    if (!imageUrl) {
      const wikiInfo = await fetchWikiEntityInfo(fileTitle, null).catch(
        () => ({ price: null, image: null, manufacturer: null, vehicleClass: null, store: null }) as VehicleInfo,
      );
      imageUrl = wikiInfo.image;
    }

    fibPriority = {
      title: fileTitle,
      subtitle: 'Darnell Inc. Garment Factory • Once Per Week',
      priorityPayout: known?.priorityPayout ?? 300000,
      basePayout: known?.basePayout ?? 150000,
      challengesNote: '+$50K Challenges',
      imageUrl,
    };
  }

  for (const sub of igta.raceSubgroups ?? []) {
    const meta = classifyTrial(sub);
    for (const raw of sub.lines) {
      const { name, restrictions } = parseRaceLine(raw);
      if (!name) continue;
      const coord = lookupTrialCoord(name);
      const location = coord?.location?.trim() || null;

      let subtitle: string | null = null;
      if (restrictions && location) {
        subtitle = `${restrictions} • ${location}`;
      } else if (location) {
        subtitle = location;
      } else if (restrictions) {
        subtitle = restrictions;
      }

      trials.push({
        category: meta.category,
        tone: meta.tone,
        trialKind: meta.trialKind,
        name,
        subtitle,
        payoutHint: meta.payoutHint,
        coord,
      });
    }
  }

  if (!fibPriority && trials.length === 0) return null;

  const cfg = getStoreConfig('rotating_trials');
  const buffer = await renderRotatingTrialsInfographic(
    { fibPriority, trials },
    buildHeaderStrip('rotating_trials', cfg),
  );

  const footerParts: string[] = [];
  if (fibPriority) footerParts.push('1 FIB Priority File');
  if (trials.length > 0) {
    footerParts.push(`${trials.length} weekly trial${trials.length === 1 ? '' : 's'} & race${trials.length === 1 ? '' : 's'}`);
  }

  return {
    key: 'rotating_trials',
    title: cfg.name,
    color: hexToInt(cfg.color),
    footerText: footerParts.join(' • '),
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

// ── Dynamic Silent-Chained V2 Chunker ─────────────────────────────────────────

/**
 * Packs V2 Containers across silent-chained messages strictly enforcing ALL
 * Discord Components V2 per-message caps:
 *   - max 40 total nested components
 *   - max 10 top-level components
 *   - max 10 file attachments
 *   - max 4,000 total text characters
 */
export function packSectionsIntoV2Messages(
  sections: SectionEntry[],
  pingHeader: { text: string; allowed_mentions: { parse: string[]; roles?: string[] } },
  articleUrl: string,
  hasGtaPlus: boolean,
): DiscordMessagePayload[] {
  const headerTd: V2TextDisplay = { type: 10, content: pingHeader.text };
  const actionRow = buildSharedActionRow(articleUrl, hasGtaPlus);
  const actionRowNodes = countComponentNodes(actionRow);
  const actionRowChars = countComponentChars(actionRow);

  if (sections.length === 0) {
    return [
      {
        flags: IS_COMPONENTS_V2_FLAG,
        components: [headerTd, actionRow],
        allowed_mentions: pingHeader.allowed_mentions,
        attachments: [],
      },
    ];
  }

  interface MutableMessage {
    components: V2TopLevelComponent[];
    attachments: DiscordAttachment[];
    nestedCount: number;
    charCount: number;
    isFirst: boolean;
  }

  const messages: MutableMessage[] = [
    {
      components: [headerTd],
      attachments: [],
      nestedCount: countComponentNodes(headerTd),
      charCount: countComponentChars(headerTd),
      isFirst: true,
    },
  ];

  for (const sec of sections) {
    const container = sectionToV2Container(sec);
    const cNodes = countComponentNodes(container);
    const cChars = countComponentChars(container);
    const cur = messages[messages.length - 1];

    const wouldExceed =
      cur.components.length + 1 > MAX_TOP_LEVEL_COMPONENTS_PER_MSG ||
      cur.attachments.length + 1 > MAX_ATTACHMENTS_PER_MSG ||
      cur.nestedCount + cNodes > MAX_NESTED_COMPONENTS_PER_MSG ||
      cur.charCount + cChars > MAX_TEXT_CHARS_PER_MSG;

    if (wouldExceed && cur.attachments.length > 0) {
      messages.push({
        components: [container],
        attachments: [sec.attachment],
        nestedCount: cNodes,
        charCount: cChars,
        isFirst: false,
      });
    } else {
      cur.components.push(container);
      cur.attachments.push(sec.attachment);
      cur.nestedCount += cNodes;
      cur.charCount += cChars;
    }
  }

  // Append shared ActionRow to the final message; if it would breach any cap, push silent footer message
  const last = messages[messages.length - 1];
  const rowFits =
    last.components.length + 1 <= MAX_TOP_LEVEL_COMPONENTS_PER_MSG &&
    last.nestedCount + actionRowNodes <= MAX_NESTED_COMPONENTS_PER_MSG &&
    last.charCount + actionRowChars <= MAX_TEXT_CHARS_PER_MSG;

  if (rowFits) {
    last.components.push(actionRow);
    last.nestedCount += actionRowNodes;
    last.charCount += actionRowChars;
  } else {
    messages.push({
      components: [actionRow],
      attachments: [],
      nestedCount: actionRowNodes,
      charCount: actionRowChars,
      isFirst: false,
    });
  }

  return messages.map((m, idx) => {
    console.log(
      `    v2 msg[${idx + 1}/${messages.length}]: ${m.components.length} top-level, ${m.nestedCount}/40 nested, ${m.attachments.length} file(s), ${m.charCount}/4000 chars${m.isFirst ? ' [primary]' : ' [silent chain]'}`,
    );
    return {
      flags: IS_COMPONENTS_V2_FLAG,
      components: m.components,
      allowed_mentions: m.isFirst ? pingHeader.allowed_mentions : { parse: [] },
      attachments: m.attachments,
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

  console.log(`  [fmt] Building Components V2 layout for "${cleanTitle(article.title) || article.title}"...`);

  const showrooms = splitShowrooms(effectiveIgta.freeVehicles);
  const sections: SectionEntry[] = [];

  // 1. Weekly Bonuses & Challenge
  const bonusesSec = await buildBonusesSection(article, effectiveIgta);
  if (bonusesSec) sections.push(bonusesSec);

  // 2. Active Discount Stores (upgrade merging + cross-ref lookup)
  const { sections: discountSecs, discountLookup } = await buildDiscountStoreSections(effectiveIgta);
  sections.push(...discountSecs);

  // 3. Gun Van Inventory & Discounts
  const gunVanSec = await buildGunVanSection(article, effectiveIgta);
  if (gunVanSec) sections.push(gunVanSec);

  // 4. Premium Deluxe Motorsport (discount cross-referenced)
  const pdmSec = await buildShowroomSection('pdm', showrooms.pdm, discountLookup);
  if (pdmSec) sections.push(pdmSec);

  // 5. Luxury Autos (discount cross-referenced)
  const luxurySec = await buildShowroomSection('luxury_autos', showrooms.luxury, discountLookup);
  if (luxurySec) sections.push(luxurySec);

  // 6. Free & Test Vehicles (Podium, Prize Ride, HSW, Test Track)
  const freeTestSec = await buildFreeAndTestSection(effectiveIgta, discountLookup);
  if (freeTestSec) sections.push(freeTestSec);

  // 7. Salvage Yard Robberies (Yusuf Sell, 80% Scrap, Claimable)
  const salvageSec = await buildSalvageYardSection(effectiveIgta);
  if (salvageSec) sections.push(salvageSec);

  // 8. The Kortz Center Heist Primary Targets (dedicated container)
  const kortzSec = await buildKortzHeistSection(effectiveIgta);
  if (kortzSec) sections.push(kortzSec);

  // 9. Rotating Content & Trials (FIB Priority File + Real GTA V Map Trials)
  const rotatingSec = await buildRotatingTrialsSection(effectiveIgta);
  if (rotatingSec) sections.push(rotatingSec);

  const hasGtaPlus = Boolean(
    effectiveIgta.gtaPlus ||
      (article.sections ?? []).some((s) => /##\s+GTA\s*(?:\+|plus)/i.test(s.text)),
  );

  const pingHeader = await buildPingHeader(article, igta ?? null);
  const messages = packSectionsIntoV2Messages(sections, pingHeader, article.url, hasGtaPlus);

  console.log(
    `  [fmt] Ready (Components V2): ${sections.length} active section(s) → ${messages.length} Discord message(s)`,
  );
  return messages;
}
