import type { Article, ArticleSection } from './fetcher';
import { fetchVehiclePrice, vehicleWikiUrl } from './prices';
import type { IGTAData, IGTABonus, IGTADiscount } from './igta';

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
const GTA_PLUS_IMG = 'https://img-prod-cms-rt-microsoft-com.akamaized.net/cms/api/am/imageFileData/RWD4K9';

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

function isGtaPlus(section: ArticleSection): boolean {
  const m = section.text.match(/^#{1,6}\s+(.+)$/m);
  const h = m ? m[1] : '';
  return h.includes('GTA+') || /gta\s*plus/i.test(h);
}

function addEmoji(text: string): string {
  return text
    .replace(/GTA\$/g, '💵')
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

// Matches optional "• " or "- " bullet, then "Vehicle Name (Class) – **N% off**".
const VEHICLE_DISC_RE = /(?:[•\-]\s+)?([A-Z][A-Za-z0-9 '&.-]{2,60})\s*(?:\([^)]+\))?\s*[–—]\s*\*\*(\d+(?:\.\d+)?)%\s*off\*\*/g;

const NON_VEHICLE_DISC_RE = /propert(?:y|ies)|upgrades?|modifications?|membership|tire smoke|performance upgrade|conversion|tuning|\bhorn\b|livery|clothing|suits?|helmet|\bfree\b|\bgarage\b|\bgarages\b|\bservice\b/i;
const VEHICLE_CLASS_DISC_RE = /Sports Classic|Sports|Super|Muscle|SUV|Off-Road|Motorcycle|Sedan|Coupe|Emergency|Military|Service|Compact/i;
const TWO_CAPS_DISC_RE = /[A-Z][a-z]+\s+[A-Z][a-z]/;

async function enrichVehiclePrices(text: string): Promise<string> {
  const matches: Array<{ fullMatch: string; index: number; vehicleName: string; pct: number }> = [];
  VEHICLE_DISC_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = VEHICLE_DISC_RE.exec(text)) !== null) {
    const full = m[0];
    if (NON_VEHICLE_DISC_RE.test(full)) continue;
    if (!VEHICLE_CLASS_DISC_RE.test(full) && !TWO_CAPS_DISC_RE.test(m[1])) continue;
    matches.push({
      fullMatch: full,
      index: m.index,
      vehicleName: m[1].trim(),
      pct: parseFloat(m[2]),
    });
  }
  if (matches.length === 0) return text;

  console.log(`    [prices] ${matches.length} vehicle discount(s) found: ${matches.map((x) => `"${x.vehicleName}"`).join(', ')}`);

  const prices = await Promise.all(
    matches.map(({ vehicleName }) =>
      fetchVehiclePrice(vehicleName).catch(() => null),
    ),
  );

  matches.forEach(({ vehicleName }, i) => {
    const p = prices[i];
    console.log(`    [prices] "${vehicleName}" → ${p === null ? 'null' : `$${p.toLocaleString('en-US')}`}`);
  });

  const fmt = (n: number) => `$${n.toLocaleString('en-US')}`;
  let result = text;
  for (let i = matches.length - 1; i >= 0; i--) {
    const base = prices[i];
    const { index, fullMatch, vehicleName, pct } = matches[i];
    const end = index + fullMatch.length;
    if (/^\s*~~\$/.test(result.slice(end))) continue;

    // Always wrap vehicle name (+ class) in a wiki link.
    const nameOffset = fullMatch.indexOf(vehicleName);
    const beforeName = fullMatch.slice(0, nameOffset);
    const afterName = fullMatch.slice(nameOffset + vehicleName.length);
    const classM = afterName.match(/^\s*\(([^)]+)\)/);
    const vehicleClass = classM ? classM[1] : '';
    const displayName = vehicleClass ? `${vehicleName} (${vehicleClass})` : vehicleName;
    const afterClass = classM ? afterName.slice(classM[0].length) : afterName;
    const linked = `${beforeName}[${displayName}](${vehicleWikiUrl(vehicleName)})${afterClass}`;

    const suffix = base !== null
      ? ` ~~${fmt(base)}~~ **${fmt(Math.round(base * (1 - pct / 100)))}**`
      : '';

    result = result.slice(0, index) + linked + suffix + result.slice(end);
  }
  return result;
}

async function enrichAllContainers(messages: Container[][], igta?: IGTAData | null): Promise<void> {
  for (const msg of messages) {
    for (const container of msg) {
      for (const child of container.components) {
        if (child.type === 10) {
          child.content = await enrichVehiclePrices(child.content);
        } else if (child.type === 9) {
          for (const inner of child.components) {
            inner.content = await enrichVehiclePrices(inner.content);
          }
        }
      }
    }
  }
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

function buildGtaPlusBody(body: string, articleImgUrl: string | null, usedImages: Set<string>): ContainerChild[] {
  const result: ContainerChild[] = [];
  usedImages.add(GTA_PLUS_IMG);
  result.push({ type: 9, components: body ? [td(body)] : [], accessory: { type: 11, media: { url: GTA_PLUS_IMG } } });
  if (articleImgUrl && !usedImages.has(articleImgUrl)) {
    usedImages.add(articleImgUrl);
    result.push({ type: 12, items: [{ media: { url: articleImgUrl } }] });
  }
  result.push(gtaPlusButton());
  return result;
}

function buildFirstContainer(
  section: ArticleSection,
  breadcrumb: string,
  title: string,
  date: string,
  articleImgUrl: string | null,
  usedImages: Set<string>,
): Container {
  const imgUrl = normalizeUrl(section.image);
  const { subtitle, body } = parseFirst(section.text);

  const children: ContainerChild[] = [
    td(`-# ${breadcrumb}`),
    td(`# ${title}`),
  ];
  if (subtitle) children.push(td(`*${subtitle}*`));
  children.push(td(`-# ${date}`));

  if (isGtaPlus(section)) {
    children.push(...buildGtaPlusBody(body, articleImgUrl, usedImages));
  } else {
    if (imgUrl && !usedImages.has(imgUrl)) {
      usedImages.add(imgUrl);
      children.push({ type: 12, items: [{ media: { url: imgUrl } }] });
    }
    if (body) children.push(td(body));
  }
  children.push(td('​'));

  return { type: 17, accent_color: ROCKSTAR_ORANGE, components: children };
}

function buildNextContainer(section: ArticleSection, articleImgUrl: string | null, usedImages: Set<string>): Container {
  const imgUrl = normalizeUrl(section.image);
  const body = parseBody(section.text);

  const children: ContainerChild[] = [];
  if (isGtaPlus(section)) {
    children.push(...buildGtaPlusBody(body, articleImgUrl, usedImages));
  } else {
    if (imgUrl && !usedImages.has(imgUrl)) {
      usedImages.add(imgUrl);
      children.push({ type: 12, items: [{ media: { url: imgUrl } }] });
    }
    if (body) children.push(td(body));
  }
  children.push(td('​'));

  return { type: 17, accent_color: ROCKSTAR_ORANGE, components: children };
}

// ── iGTA-driven section builders ─────────────────────────────────────────────

// Per-iGTA-key keywords to match against Rockstar section headings (case-insensitive).
const HEADING_KW: Record<string, string[]> = {
  bonuses:   ['bonus', 'rewards', 'multiplier', '×', 'x gta$', 'x rp'],
  discounts: ['discount', '% off', 'on sale', 'free'],
  salvage:   ['salvage', 'robbery', 'scrap', 'tow'],
  challenge: ['challenge', 'weekly'],
  gunvan:    ['gun van', 'armory'],
  whats_new: ['new livery', "what's new", 'new vehicle'],
  rewards:   ['reward', 'helmet', 'suit', 'jacket', 'tee', 'clothing'],
  free:      ['showroom', 'test ride', 'prize ride', 'lucky wheel', 'podium', 'premium deluxe', 'luxury autos'],
  gta_plus:  ['gta+', 'gta plus', 'vinewood car club'],
  races:     ['race', 'time trial', 'premium race'],
  fib:       ['fib', 'priority file'],
};

// Map an extra section's header text to a known HEADING_KW key.
function extraToHeadingKey(header: string): string {
  const h = header.toLowerCase();
  if (/what.+new|new livery|new vehicle/.test(h)) return 'whats_new';
  if (/\bfib\b|priority file/.test(h)) return 'fib';
  if (/\breward|helmet|suit|jacket|\btee\b|clothing/.test(h)) return 'rewards';
  return '';
}

// Find up to 4 unused Rockstar section image URLs for a given iGTA section key.
// Tracks consumed URLs in usedUrls (shared across all sections to prevent reuse).
// Sections[0] is always skipped (hero image, consumed by header container).
function matchSectionImages(
  key: string,
  sections: ArticleSection[],
  usedUrls: Set<string>,
  extraHeader?: string,
): string[] {
  // Resolve which keyword list to use
  const kwKey = key === 'extra' && extraHeader ? (extraToHeadingKey(extraHeader) || '') : key;
  const kws = kwKey
    ? (HEADING_KW[kwKey] ?? [])
    : (extraHeader ? [extraHeader.toLowerCase()] : []);

  const matched: string[] = [];
  let firstUnusedUrl: string | null = null;
  let firstUnusedIdx = -1;

  for (let i = 1; i < sections.length; i++) {
    const sec = sections[i];
    const url = normalizeUrl(sec.image);
    if (!url) continue;
    if (usedUrls.has(url)) continue;

    // Use section.heading if the scraper provides it, otherwise first line of text.
    const headingRaw: string = (sec as { heading?: string }).heading ?? sec.text.split('\n')[0].slice(0, 100);
    const heading = headingRaw.toLowerCase();

    if (kws.length > 0) {
      const kw = kws.find((k) => heading.includes(k));
      if (kw) {
        console.log(`  [img] image match: Rockstar '${headingRaw.slice(0, 60).trim()}' → iGTA '${key}' via keyword '${kw}'`);
        usedUrls.add(url);
        matched.push(url);
        if (matched.length >= 4) break;
        continue;
      }
    }

    if (firstUnusedUrl === null) {
      firstUnusedUrl = url;
      firstUnusedIdx = i;
    }
  }

  if (matched.length === 0 && firstUnusedUrl !== null) {
    console.log(`  [img] positional fallback: index ${firstUnusedIdx} → iGTA '${key}'`);
    usedUrls.add(firstUnusedUrl);
    matched.push(firstUnusedUrl);
  }

  if (matched.length === 0) {
    console.log(`  [img] no image match for '${key}'`);
  }

  return matched;
}

function imgGalleries(urls: string[]): ContainerChild[] {
  if (urls.length === 0) return [];
  return [{ type: 12, items: urls.map((url) => ({ media: { url } })) } as MediaGallery];
}

function multVal(m: string): number {
  return parseFloat(m.match(/^(\d+(?:\.\d+)?)/)?.[1] ?? '0');
}

function bonusesText(bonuses: IGTABonus[]): string {
  return [...bonuses]
    .sort((a, b) => multVal(b.multiplier) - multVal(a.multiplier))
    .map((b) => addEmoji(`- **${b.multiplier}** on ${b.activity}`))
    .join('\n');
}

async function discountLine(vehicle: string, pct: number): Promise<string> {
  if (NON_VEHICLE_DISC_RE.test(vehicle)) return `- ${vehicle}`;
  if (!VEHICLE_CLASS_DISC_RE.test(vehicle) && !TWO_CAPS_DISC_RE.test(vehicle)) return `- ${vehicle}`;
  const cm = vehicle.match(/\s*\(([^)]+)\)\s*$/);
  const cls = cm ? cm[1] : '';
  const name = cm ? vehicle.slice(0, vehicle.length - cm[0].length).trim() : vehicle;
  const base = await fetchVehiclePrice(name).catch(() => null);
  const disp = cls ? `${name} (${cls})` : name;
  const link = `[${disp}](${vehicleWikiUrl(name)})`;
  if (base === null) return `- ${link}`;
  const fmt = (n: number) => `$${n.toLocaleString('en-US')}`;
  return `- ${link} ~~${fmt(base)}~~ **${fmt(Math.round(base * (1 - pct / 100)))}**`;
}

async function discountsText(discounts: IGTADiscount[]): Promise<string> {
  const grp = new Map<number, string[]>();
  for (const d of discounts) grp.set(d.pct, [...(grp.get(d.pct) ?? []), ...d.vehicles]);
  const parts: string[] = [];
  for (const [pct, vehs] of [...grp.entries()].filter(([p]) => p !== 100).sort(([a], [b]) => b - a)) {
    const lines = await Promise.all(vehs.map((v) => discountLine(v, pct)));
    parts.push(`## **${pct}% off**\n${lines.join('\n')}`);
  }
  const free = grp.get(100) ?? [];
  if (free.length > 0) parts.push(`## **FREE**\n${free.map((v) => `- ${v}`).join('\n')}`);
  return parts.join('\n\n');
}

function gunVanText(raw: string): string {
  return raw.split('\n').filter(Boolean).map((l) => `- ${applyBold(l.trim())}`).join('\n');
}

function mkContainer(children: ContainerChild[]): Container {
  return { type: 17, accent_color: ROCKSTAR_ORANGE, components: [...children, td('​')] };
}

async function buildContainersWithIGTA(
  article: Article,
  igta: IGTAData,
  title: string,
  breadcrumb: string,
  date: string,
  articleImgUrl: string | null,
): Promise<Container[]> {
  // Single URL set shared across all image matching — prevents any URL from appearing twice.
  const usedImages = new Set<string>();
  const sections = article.sections ?? [];
  const containers: Container[] = [];

  const renderOrder = [
    igta.bonuses.length > 0 && 'bonuses',
    !!igta.weeklyChallenge && 'challenge',
    igta.discounts.length > 0 && 'discounts',
    !!igta.salvageYard && 'salvage',
    !!igta.gunVan && 'gunvan',
    igta.freeVehicles.length > 0 && 'free',
    !!igta.races && 'races',
    !!igta.gtaPlus && 'gta_plus',
    ...(igta.extras ?? []).map((e) => `extra:"${e.header}"`),
  ].filter(Boolean);
  console.log(`  [fmt] iGTA: bonuses=${igta.bonuses.length} discounts=${igta.discounts.length} challenge=${!!igta.weeklyChallenge} salvage=${!!igta.salvageYard} gunVan=${!!igta.gunVan} free=${igta.freeVehicles.length} races=${!!igta.races} gtaPlus=${!!igta.gtaPlus} extras=${(igta.extras ?? []).length}`);
  console.log(`  [fmt] render order: ${renderOrder.join(' → ')}`);
  console.log(`  [fmt] Rockstar: ${sections.length} section(s), ${sections.filter((s) => s.image).length} with images`);

  // Header: breadcrumb, title, subtitle, date, hero image.
  // Hero = sections[0].image (or articleImgUrl). Mark it used so it never reappears.
  const { subtitle } = sections[0] ? parseFirst(sections[0].text) : { subtitle: undefined };
  const heroUrl = normalizeUrl(sections[0]?.image) ?? articleImgUrl;
  const hdr: ContainerChild[] = [td(`-# ${breadcrumb}`), td(`# ${title}`)];
  if (subtitle) hdr.push(td(`*${subtitle}*`));
  hdr.push(td(`-# ${date}`));
  if (heroUrl) { usedImages.add(heroUrl); hdr.push({ type: 12, items: [{ media: { url: heroUrl } }] }); }
  containers.push(mkContainer(hdr));

  // 1. Bonuses
  if (igta.bonuses.length > 0) {
    console.log(`  [fmt] + Bonuses (${igta.bonuses.length})`);
    const imgs = matchSectionImages('bonuses', sections, usedImages);
    containers.push(mkContainer([...imgGalleries(imgs), td(`## Bonuses\n${bonusesText(igta.bonuses)}`)]));
  } else {
    console.log(`  [fmt] - Bonuses: empty`);
  }

  // 2. Weekly Challenge
  if (igta.weeklyChallenge) {
    console.log(`  [fmt] + Weekly Challenge`);
    const imgs = matchSectionImages('challenge', sections, usedImages);
    containers.push(mkContainer([...imgGalleries(imgs), td(`### Weekly Challenge\n${igta.weeklyChallenge}`)]));
  } else {
    console.log(`  [fmt] - Weekly Challenge: empty`);
  }

  // 3. Discounts
  if (igta.discounts.length > 0) {
    console.log(`  [fmt] + Discounts (${igta.discounts.length} group(s))`);
    const imgs = matchSectionImages('discounts', sections, usedImages);
    const text = await discountsText(igta.discounts);
    containers.push(mkContainer([...imgGalleries(imgs), td(text)]));
  } else {
    console.log(`  [fmt] - Discounts: empty`);
  }

  // 4. Salvage Yard
  if (igta.salvageYard) {
    console.log(`  [fmt] + Salvage Yard`);
    const imgs = matchSectionImages('salvage', sections, usedImages);
    const lines = igta.salvageYard.split('\n').filter(Boolean).map((l) => `- ${l.trim()}`).join('\n');
    containers.push(mkContainer([...imgGalleries(imgs), td(`## Salvage Yard\n${lines}`)]));
  } else {
    console.log(`  [fmt] - Salvage Yard: empty`);
  }

  // 5. Gun Van
  if (igta.gunVan) {
    console.log(`  [fmt] + Gun Van`);
    const imgs = matchSectionImages('gunvan', sections, usedImages);
    containers.push(mkContainer([...imgGalleries(imgs), td(`## Gun Van\n${gunVanText(igta.gunVan)}`)]));
  } else {
    console.log(`  [fmt] - Gun Van: empty`);
  }

  // 6. Free Vehicles / Showrooms
  if (igta.freeVehicles.length > 0) {
    console.log(`  [fmt] + Free Vehicles (${igta.freeVehicles.length})`);
    const imgs = matchSectionImages('free', sections, usedImages);
    const freeLines = igta.freeVehicles.map((v) => (v.startsWith('**') ? v : `- ${v}`)).join('\n');
    containers.push(mkContainer([...imgGalleries(imgs), td(`## Free Vehicles\n${freeLines}`)]));
  } else {
    console.log(`  [fmt] - Free Vehicles: empty`);
  }

  // 7. Races
  if (igta.races) {
    console.log(`  [fmt] + Races`);
    const imgs = matchSectionImages('races', sections, usedImages);
    const lines = igta.races.split('\n').filter(Boolean).map((l) => `- ${l.trim()}`).join('\n');
    containers.push(mkContainer([...imgGalleries(imgs), td(`## Races\n${lines}`)]));
  } else {
    console.log(`  [fmt] - Races: empty`);
  }

  // 8. GTA+ — prefer iGTA data, fall back to Rockstar sections
  if (igta.gtaPlus) {
    console.log(`  [fmt] + GTA+ (from iGTA)`);
    const imgs = matchSectionImages('gta_plus', sections, usedImages);
    const body = igta.gtaPlus.split('\n').filter(Boolean).map((l) => `- ${l.trim()}`).join('\n');
    const gtaPlusSection: SectionComp = {
      type: 9,
      components: body ? [td(`## GTA+\n${body}`)] : [],
      accessory: { type: 11, media: { url: GTA_PLUS_IMG } },
    };
    containers.push(mkContainer([...imgGalleries(imgs), gtaPlusSection, gtaPlusButton()]));
  } else {
    let foundGtaPlus = false;
    for (const sec of sections) {
      if (isGtaPlus(sec)) {
        foundGtaPlus = true;
        console.log(`  [fmt] + GTA+ (from Rockstar section)`);
        containers.push(mkContainer(buildGtaPlusBody(parseBody(sec.text), normalizeUrl(sec.image), usedImages)));
        break;
      }
    }
    if (!foundGtaPlus) console.log(`  [fmt] - GTA+: not found`);
  }

  // 9. Generic extras (unknown ## sections from iGTA)
  for (const extra of igta.extras ?? []) {
    if (extra.items.length === 0) continue;
    console.log(`  [fmt] + Extra "${extra.header}" (${extra.items.length} items)`);
    const imgs = matchSectionImages('extra', sections, usedImages, extra.header);
    const lines = extra.items.map((v) => `- ${v}`).join('\n');
    containers.push(mkContainer([...imgGalleries(imgs), td(`## ${extra.header}\n${lines}`)]));
  }

  return containers;
}

// ── Main export ───────────────────────────────────────────────────────────────

export async function formatArticleMessages(article: Article, igta?: IGTAData | null): Promise<Container[][]> {
  const title = (cleanTitle(article.title) || article.title).slice(0, 256);
  const breadcrumb = article.tags.length > 0
    ? `Newswire / ${article.tags.join(' / ')}`
    : 'Rockstar Newswire';
  const date = formatDate(article.publishedAt);
  const articleImgUrl = normalizeUrl(article.imageUrl);

  let containers: Container[];

  if (igta) {
    containers = await buildContainersWithIGTA(article, igta, title, breadcrumb, date, articleImgUrl);
  } else {
    // Rockstar-only fallback (no iGTA data)
    containers = [];
    const usedImages = new Set<string>();
    let first = true;

    for (const section of article.sections ?? []) {
      if (first) {
        containers.push(buildFirstContainer(section, breadcrumb, title, date, articleImgUrl, usedImages));
        first = false;
      } else {
        if (parseBody(section.text).trim().length === 0) continue;
        containers.push(buildNextContainer(section, articleImgUrl, usedImages));
      }
    }

    if (first) {
      const children: ContainerChild[] = [
        td(`-# ${breadcrumb}`),
        td(`# ${title}`),
        td(`-# ${date}`),
        td(`[View full article on Rockstar Newswire](${article.url})`),
      ];
      if (articleImgUrl) children.push({ type: 12, items: [{ media: { url: articleImgUrl } }] });
      children.push(td('​'));
      containers.push({ type: 17, accent_color: ROCKSTAR_ORANGE, components: children });
    }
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

  if (!igta) await enrichAllContainers(filtered);
  return filtered;
}
