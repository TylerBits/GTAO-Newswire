import axios from 'axios';
import * as cheerio from 'cheerio';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const TIMEOUT_MS = 25000;
const BASE_URL = 'https://www.igrandtheftauto.com/gtaonline/news';

export interface IGTABonus {
  multiplier: string;
  activity: string;
}

export interface IGTADiscount {
  pct: number;
  vehicles: string[];
}

export interface IGTAGroup<T> {
  headerLabel: string;
  items: T[];
}

export interface IGTARaceSubgroup {
  label: string;
  lines: string[];
}

export interface IGTACarMeetEntry {
  role: 'hsw' | 'prize_ride' | 'test_track';
  text: string;
}

export interface IGTAData {
  weekDates?: string;
  summary?: string;
  // Flat aggregates (sum of all groups) — kept for callers that don't care about labels.
  bonuses: IGTABonus[];
  discounts: IGTADiscount[];
  // Grouped variants preserve per-## header labels (e.g. "Motor Madness Bonuses (Through May 20)").
  bonusGroups: IGTAGroup<IGTABonus>[];
  discountGroups: IGTAGroup<IGTADiscount>[];
  rewardGroups: IGTAGroup<string>[];
  weeklyChallenge?: string;
  whatsNew?: string;
  gunVan?: string;
  salvageYard?: string;
  freeVehicles: string[];
  fibPriority?: string[];
  heistTargets?: string[];
  carMeet?: string[];
  carMeetEntries?: IGTACarMeetEntry[];
  luckyWheel?: string[];
  raceSubgroups?: IGTARaceSubgroup[];
  gtaPlus?: string;
  extras: Array<{ header: string; items: string[] }>;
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
  if (/^\d{4}-\d{2}-\d{2}T/.test(publishedAt)) {
    const d = new Date(publishedAt);
    return isNaN(d.getTime()) ? null : d;
  }
  const m = publishedAt.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
  if (m) {
    const month = parseInt(m[1], 10) - 1;
    const day = parseInt(m[2], 10);
    let year = parseInt(m[3], 10);
    if (year < 100) year += 2000;
    return new Date(Date.UTC(year, month, day));
  }
  const d = new Date(publishedAt);
  return isNaN(d.getTime()) ? null : d;
}

async function tryGetHtml(url: string): Promise<string | null> {
  try {
    const res = await axios.get<string>(url, {
      headers: { 'User-Agent': UA, Accept: 'text/html' },
      timeout: TIMEOUT_MS,
      responseType: 'text',
      validateStatus: () => true,
    });
    console.log(`  [igta] GET ${url} → ${res.status}`);
    if (res.status === 200 && typeof res.data === 'string') return res.data;
    return null;
  } catch (err) {
    console.log(`  [igta] GET ${url} failed: ${(err as Error).message}`);
    return null;
  }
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

const FOOTER_STOP_RE = /there are currently no comments|this article has been viewed|thanks for your support|this website uses cookies|protected by recaptcha|all event details are subject to change|view profile & contributions/i;

function bodyToMarkdown($: cheerio.CheerioAPI, body: cheerio.Cheerio<any>): string {
  const lines: string[] = [];
  let stopped = false;

  body.find('h1,h2,h3,h4,h5,h6,p,li,blockquote').each((_, el) => {
    if (stopped) return;
    const tag = (el as any).tagName?.toLowerCase?.() ?? '';
    const text = $(el).text().replace(/\s+/g, ' ').trim();
    if (!text) return;
    if (FOOTER_STOP_RE.test(text)) { stopped = true; return; }

    if (tag === 'li') {
      lines.push(`- ${text}`);
    } else if (tag === 'h1' || tag === 'h2') {
      lines.push(`## ${text}`);
    } else if (tag === 'h3') {
      lines.push(`### ${text}`);
    } else if (/^h[4-6]$/.test(tag)) {
      lines.push(`**${text}**`);
    } else {
      lines.push(text);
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

type SectionKey =
  | 'none'
  | 'intro'
  | 'bonuses'
  | 'rewards'
  | 'discounts'
  | 'challenge'
  | 'whats_new'
  | 'gunvan'
  | 'salvage'
  | 'showrooms'
  | 'gta_plus'
  | 'races'
  | 'fib_priority'
  | 'heist_targets'
  | 'car_meet'
  | 'lucky_wheel'
  | 'extra';

// Ordered: more specific patterns first. First match wins.
const SECTION_PATTERNS: Array<{ key: Exclude<SectionKey, 'none' | 'extra'>; pattern: RegExp }> = [
  { key: 'intro', pattern: /^this\s+week\s+in\s+gta\s+online\b/i },
  { key: 'salvage', pattern: /\bsalvage\s*yard\b|\brobbery\s*targets?\b/i },
  { key: 'gunvan', pattern: /\bgun\s*van\b/i },
  { key: 'showrooms', pattern: /\bshowrooms?\b|\bpremium\s*deluxe\s*motorsport\b|\bluxury\s*autos\b/i },
  { key: 'car_meet', pattern: /\bcar\s*meet\b|\btest\s*ride/i },
  { key: 'lucky_wheel', pattern: /\blucky\s*wheel\b|\bpodium\b|\bcasino\b/i },
  { key: 'fib_priority', pattern: /\bfib\b|\bpriority\s*file\b/i },
  { key: 'heist_targets', pattern: /\bheist\s*primary\s*target|\bprimary\s*target|\bcayo\s*perico\b|\bcasino\s*heist\b|\bkortz\s*center\b/i },
  { key: 'gta_plus', pattern: /\bgta\s*\+/i },
  { key: 'whats_new', pattern: /\bwhat[’']?s\s*new\b|\bnew\s*(?:livery|liveries|addition|content|unlock)\b/i },
  { key: 'challenge', pattern: /\bchallenge\b/i },
  { key: 'races', pattern: /\brace|time\s*trial\b/i },
  { key: 'discounts', pattern: /\bdiscounts?\b|\b\d+%\s*off\b/i },
  { key: 'rewards', pattern: /\brewards?\b/i },
  { key: 'bonuses', pattern: /\bbonus(?:es)?\b/i },
];

function detectSection(rawLine: string): { key: SectionKey; pct?: number; header: string } | null {
  if (!rawLine.startsWith('## ')) return null;
  const displayHeader = rawLine.slice(3).replace(/\*\*/g, '').replace(/:?\s*$/, '').trim();
  for (const { key, pattern } of SECTION_PATTERNS) {
    if (pattern.test(displayHeader)) {
      const pctM = key === 'discounts' ? displayHeader.match(/\((\d+(?:\.\d+)?)\s*%/) : null;
      const pct = pctM ? parseFloat(pctM[1]) : undefined;
      console.log(`  [igta] ## "${displayHeader}" → ${key}`);
      return { key, pct, header: displayHeader };
    }
  }
  console.log(`  [igta] ## "${displayHeader}" → extra`);
  return { key: 'extra', header: displayHeader };
}

// Bullet patterns commonly seen on iGTA.
const BONUS_INLINE_RE = /^(\d+(?:\.\d+)?[xX×])\s+(GTA\$(?:\s*(?:[&+]|and)\s*RP)?|RP)\s+(?:on\s+|[–—-]\s*)(.+)/i;
const BONUS_HEADER_RE = /^(\d+(?:\.\d+)?[xX×])\s+(GTA\$(?:\s*(?:[&+]|and)\s*RP)?|RP)\s*$/i;
const PCT_OFF_RE = /(\d+(?:\.\d+)?)%\s+off/i;
const FREE_RE = /\bfree\b/i;

function parseContent(text: string, imageUrls: string[], sourceUrl: string): IGTAData {
  const data: IGTAData = {
    bonuses: [],
    discounts: [],
    bonusGroups: [],
    discountGroups: [],
    rewardGroups: [],
    freeVehicles: [],
    extras: [],
    imageUrls,
    sourceUrl,
    rawText: text,
  };

  const dateM = text.match(WEEK_DATES_RE);
  if (dateM) data.weekDates = dateM[1].trim();

  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);

  const h2Lines = lines.filter((l) => l.startsWith('## '));
  console.log(`  [igta] ## headers (${h2Lines.length}): ${h2Lines.map((l) => `"${l.slice(3)}"`).join(', ')}`);

  let section: SectionKey = 'none';
  let currentMultiplier = '';
  let pendingSectionPct: number | null = null;
  let currentExtraHeader = '';
  let currentExtraItems: string[] = [];
  let currentCarMeetRole: IGTACarMeetEntry['role'] = 'test_track';
  const gunVanBullets: string[] = [];
  const gunVanProse: string[] = [];
  const introParagraphs: string[] = [];

  // Active groups (per-section subgroup tracking).
  let bonusGroup: IGTAGroup<IGTABonus> | null = null;
  let discountGroup: IGTAGroup<IGTADiscount> | null = null;
  let rewardGroup: IGTAGroup<string> | null = null;
  let raceSubgroup: IGTARaceSubgroup | null = null;

  function flushExtra(): void {
    if (currentExtraHeader) {
      data.extras.push({ header: currentExtraHeader, items: [...currentExtraItems] });
      console.log(`  [igta] flush extra "${currentExtraHeader}" (${currentExtraItems.length} items)`);
    }
    currentExtraHeader = '';
    currentExtraItems = [];
  }

  function newBonusGroup(label: string): void {
    bonusGroup = { headerLabel: label, items: [] };
    data.bonusGroups.push(bonusGroup);
  }
  function pushBonus(b: IGTABonus): void {
    data.bonuses.push(b);
    if (!bonusGroup) newBonusGroup('Bonuses');
    bonusGroup!.items.push(b);
  }

  function newDiscountGroup(label: string): void {
    discountGroup = { headerLabel: label, items: [] };
    data.discountGroups.push(discountGroup);
  }
  function pushDiscount(d: IGTADiscount): void {
    // Clone so data.discounts and discountGroup.items do not share the same vehicles[] array reference.
    data.discounts.push({ pct: d.pct, vehicles: [...d.vehicles] });
    if (!discountGroup) newDiscountGroup('Discounts');
    discountGroup!.items.push({ pct: d.pct, vehicles: [...d.vehicles] });
  }
  function appendDiscountVehicle(name: string): void {
    if (!discountGroup) newDiscountGroup('Discounts');
    const grp = discountGroup!;
    if (grp.items.length > 0) {
      grp.items[grp.items.length - 1].vehicles.push(name);
      if (data.discounts.length > 0) {
        data.discounts[data.discounts.length - 1].vehicles.push(name);
      }
    }
  }

  function newRewardGroup(label: string): void {
    rewardGroup = { headerLabel: label, items: [] };
    data.rewardGroups.push(rewardGroup);
  }
  function pushReward(line: string): void {
    if (!rewardGroup) newRewardGroup('Rewards');
    rewardGroup!.items.push(line);
  }

  function newRaceSubgroup(label: string): void {
    if (!data.raceSubgroups) data.raceSubgroups = [];
    raceSubgroup = { label, lines: [] };
    data.raceSubgroups.push(raceSubgroup);
  }

  for (const rawLine of lines) {
    const sec = detectSection(rawLine);
    if (sec !== null) {
      if (section !== sec.key) {
        console.log(`  [igta] section: ${section} → ${sec.key}`);
      }
      if (section === 'extra') flushExtra();
  if (gunVanBullets.length > 0) {
    data.gunVan = gunVanBullets.join('\n');
  } else if (gunVanProse.length > 0) {
    data.gunVan = gunVanProse.join('\n');
  }
  if (introParagraphs.length > 0) {
    data.summary = introParagraphs.slice(0, 2).join(' ');
  }
      section = sec.key;
      currentMultiplier = '';
      pendingSectionPct = null;
      bonusGroup = null;
      discountGroup = null;
      rewardGroup = null;
      raceSubgroup = null;
      if (section === 'extra') {
        currentExtraHeader = sec.header;
        currentExtraItems = [];
      } else if (section === 'bonuses') {
        newBonusGroup(sec.header);
      } else if (section === 'rewards') {
        newRewardGroup(sec.header);
      } else if (section === 'discounts') {
        newDiscountGroup(sec.header);
        if (sec.pct !== undefined) {
          pendingSectionPct = sec.pct;
          pushDiscount({ pct: sec.pct, vehicles: [] });
        }
      }
      continue;
    }

    const isBullet = /^-\s+/.test(rawLine);
    const isSubheader = !isBullet && /^#{2,6}\s+/.test(rawLine);
    const rawContent = isBullet ? rawLine.slice(2) : rawLine.replace(/^#{1,6}\s+/, '');
    const bare = stripMarkdown(rawContent).trim();
    if (!bare) continue;

    // Handle H3 subsections inside composite H2 sections (e.g. "Vehicle Showrooms and Test Rides",
    // "Weekly Challenges and Races", "Rotating Content").
    if (isSubheader && !['bonuses', 'discounts'].includes(section)) {
      if (/\bpremium\s*deluxe\s*motorsport\b|\bluxury\s*autos\b/i.test(bare)) {
        if (section === 'extra') flushExtra();
        section = 'showrooms';
        data.freeVehicles.push(`**${bare}**`);
        continue;
      }
      if (/\bhao['’]?s?\s*premium\s*test\s*ride\b|\bpremium\s*test\s*ride\b/i.test(bare)) {
        if (section === 'extra') flushExtra();
        section = 'car_meet';
        currentCarMeetRole = 'hsw';
        continue;
      }
      if (/\bprize\s*ride\b/i.test(bare)) {
        if (section === 'extra') flushExtra();
        section = 'car_meet';
        currentCarMeetRole = 'prize_ride';
        continue;
      }
      if (/\bcar\s*meet\b.*\btest\s*ride|\btest\s*rides?\b/i.test(bare)) {
        if (section === 'extra') flushExtra();
        section = 'car_meet';
        currentCarMeetRole = 'test_track';
        continue;
      }
      if (/\bpodium\s*vehicle\b|\blucky\s*wheel\b|\bdiamond\s*casino\b/i.test(bare)) {
        if (section === 'extra') flushExtra();
        section = 'lucky_wheel';
        continue;
      }
      if (/\bweekly\s*challenge\b/i.test(bare)) {
        if (section === 'extra') flushExtra();
        section = 'challenge';
        continue;
      }
      if (/\bpremium\s*race\b|\btime\s*trial\b/i.test(bare)) {
        if (section === 'extra') flushExtra();
        section = 'races';
        newRaceSubgroup(bare);
        continue;
      }
      if (/\bheist\s*primary\s*target|\bprimary\s*target|\bkortz\s*center\b/i.test(bare)) {
        if (section === 'extra') flushExtra();
        section = 'heist_targets';
        continue;
      }
      if (/\bfib\b|\bpriority\s*file\b/i.test(bare)) {
        if (section === 'extra') flushExtra();
        section = 'fib_priority';
        continue;
      }
      if (/\bsalvage\s*yard\b|\brobbery\s*targets?\b/i.test(bare)) {
        if (section === 'extra') flushExtra();
        section = 'salvage';
        continue;
      }
    }

    switch (section) {
      case 'intro': {
        if (!isSubheader && !isBullet && bare.length > 20) {
          introParagraphs.push(bare);
        }
        break;
      }

      case 'bonuses': {
        if (isSubheader) {
          const headerM = bare.match(BONUS_HEADER_RE);
          if (headerM) {
            currentMultiplier = `${headerM[1].toUpperCase()} ${headerM[2].trim()}`;
          } else {
            // Date-range sub-period (e.g. "May 21–27") → new bonus group.
            newBonusGroup(bare);
            currentMultiplier = '';
          }
          break;
        }
        const inlineM = bare.match(BONUS_INLINE_RE);
        if (inlineM) {
          pushBonus({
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
          pushBonus({ multiplier: currentMultiplier, activity: bare });
        }
        break;
      }

      case 'rewards': {
        if (isSubheader) break;
        if (isBullet || bare.length > 0) pushReward(bare);
        break;
      }

      case 'discounts': {
        if (isSubheader) {
          const pctM = bare.match(/^(\d+(?:\.\d+)?)\s*%\s*off$/i);
          if (pctM) {
            pendingSectionPct = parseFloat(pctM[1]);
            pushDiscount({ pct: pendingSectionPct, vehicles: [] });
          }
          break;
        }
        if (!isBullet) break;
        const lineM = bare.match(PCT_OFF_RE);
        if (lineM) {
          const pct = parseFloat(lineM[1]);
          const name = bare.replace(/\s*[-–—]\s*\d+(?:\.\d+)?%\s+off.*$/i, '').trim();
          pushDiscount({ pct, vehicles: [name] });
        } else if (FREE_RE.test(bare)) {
          const name = bare.replace(/\s*[-–—]\s*free.*$/i, '').trim();
          pushDiscount({ pct: 100, vehicles: [name] });
        } else if (pendingSectionPct !== null) {
          appendDiscountVehicle(bare);
        }
        break;
      }

      case 'challenge': {
        if (!isSubheader) {
          data.weeklyChallenge = data.weeklyChallenge ? `${data.weeklyChallenge}\n${bare}` : bare;
        }
        break;
      }

      case 'gunvan': {
        if (!isSubheader) {
          if (isBullet) gunVanBullets.push(bare);
          else gunVanProse.push(bare);
        }
        break;
      }

      case 'salvage': {
        if (!isSubheader) {
          data.salvageYard = data.salvageYard ? `${data.salvageYard}\n${bare}` : bare;
        }
        break;
      }

      case 'showrooms': {
        if (isSubheader) {
          data.freeVehicles.push(`**${bare}**`);
        } else if (isBullet) {
          data.freeVehicles.push(bare);
        }
        break;
      }

      case 'races': {
        if (isSubheader) {
          newRaceSubgroup(bare);
        } else if (isBullet) {
          if (!raceSubgroup) newRaceSubgroup('Races');
          raceSubgroup!.lines.push(bare);
        }
        break;
      }

      case 'whats_new': {
        if (!isSubheader) {
          data.whatsNew = data.whatsNew ? `${data.whatsNew}\n${bare}` : bare;
        }
        break;
      }

      case 'gta_plus': {
        if (!isSubheader) {
          data.gtaPlus = data.gtaPlus ? `${data.gtaPlus}\n${bare}` : bare;
        }
        break;
      }

      case 'fib_priority': {
        if (!isSubheader) {
          data.fibPriority = data.fibPriority ?? [];
          data.fibPriority.push(bare);
        }
        break;
      }

      case 'heist_targets': {
        if (!isSubheader) {
          data.heistTargets = data.heistTargets ?? [];
          data.heistTargets.push(bare);
        }
        break;
      }

      case 'car_meet': {
        if (isSubheader) {
          if (/premium\s*test\s*ride|hsw/i.test(bare)) currentCarMeetRole = 'hsw';
          else if (/prize\s*ride/i.test(bare)) currentCarMeetRole = 'prize_ride';
          else currentCarMeetRole = 'test_track';
        } else {
          data.carMeet = data.carMeet ?? [];
          data.carMeet.push(bare);
          data.carMeetEntries = data.carMeetEntries ?? [];
          const inferredRole: IGTACarMeetEntry['role'] =
            /prize\s*ride|place\s+top\s+\d+|win\s+the\b/i.test(bare)
              ? 'prize_ride'
              : currentCarMeetRole;
          data.carMeetEntries.push({ role: inferredRole, text: bare });
        }
        break;
      }

      case 'lucky_wheel': {
        if (!isSubheader) {
          data.luckyWheel = data.luckyWheel ?? [];
          data.luckyWheel.push(bare);
        }
        break;
      }

      case 'extra': {
        if (isBullet) currentExtraItems.push(bare);
        break;
      }
    }
  }

  if (section === 'extra') flushExtra();
  if (gunVanBullets.length > 0) {
    data.gunVan = gunVanBullets.join('\n');
  } else if (gunVanProse.length > 0) {
    data.gunVan = gunVanProse.join('\n');
  }
  if (introParagraphs.length > 0) {
    data.summary = introParagraphs.slice(0, 2).join(' ');
  }

  const sectionSummary: Record<string, number> = {
    bonuses: data.bonuses.length,
    bonusGroups: data.bonusGroups.length,
    discounts: data.discounts.reduce((n, d) => n + d.vehicles.length, 0),
    discountGroups: data.discountGroups.length,
    rewardGroups: data.rewardGroups.length,
    freeVehicles: data.freeVehicles.length,
    extras: data.extras.length,
  };
  if (data.weeklyChallenge) sectionSummary['challenge'] = 1;
  if (data.whatsNew) sectionSummary['whats_new'] = data.whatsNew.split('\n').length;
  if (data.gunVan) sectionSummary['gunvan'] = data.gunVan.split('\n').length;
  if (data.salvageYard) sectionSummary['salvage'] = data.salvageYard.split('\n').length;
  if (data.raceSubgroups?.length) sectionSummary['raceSubgroups'] = data.raceSubgroups.length;
  if (data.fibPriority?.length) sectionSummary['fib_priority'] = data.fibPriority.length;
  if (data.carMeet?.length) sectionSummary['car_meet'] = data.carMeet.length;
  if (data.luckyWheel?.length) sectionSummary['lucky_wheel'] = data.luckyWheel.length;
  if (data.gtaPlus) sectionSummary['gta_plus'] = data.gtaPlus.split('\n').length;
  console.log(`  [igta] summary: ${JSON.stringify(sectionSummary)}`);
  if (data.extras.length > 0) {
    console.log(`  [igta] extras: ${data.extras.map((e) => `"${e.header}" (${e.items.length})`).join(', ')}`);
  }

  return data;
}

// ── Main export ───────────────────────────────────────────────────────────────

function parseHtml(html: string, url: string): IGTAData | null {
  const $ = cheerio.load(html);
  const body = findArticleBody($);
  if (!body) {
    console.log('  [igta] could not locate article body');
    return null;
  }
  const text = bodyToMarkdown($, body);
  const imageUrls = extractImages($, body);
  console.log(`  [igta] body: ${text.length} chars, ${imageUrls.length} image(s)`);
  if (process.env.DEBUG === '1') {
    console.log(`  [igta] raw markdown (first 2000 chars):\n${text.slice(0, 2000)}`);
  }
  const data = parseContent(text, imageUrls, url);
  console.log(`  [igta] parsed: bonuses:${data.bonuses.length} discounts:${data.discounts.length} freeVehicles:${data.freeVehicles.length} challenge:${!!data.weeklyChallenge} whatsNew:${!!data.whatsNew} gunVan:${!!data.gunVan} salvage:${!!data.salvageYard} gtaPlus:${!!data.gtaPlus} raceGroups:${data.raceSubgroups?.length ?? 0}`);
  return data;
}

async function discoverUrlFromIndex(d: Date): Promise<string | null> {
  const html = await tryGetHtml(BASE_URL);
  if (!html) return null;
  const $ = cheerio.load(html);
  const year = String(d.getUTCFullYear());
  const candidates: Array<{ href: string; score: number }> = [];

  // Build candidate month-day tokens for d, d-1, and d+1 (UTC)
  const dayTokens: Array<{ token: string; bonus: number }> = [];
  for (const offset of [0, -1, 1, -2, 2]) {
    const dt = new Date(d);
    dt.setUTCDate(d.getUTCDate() + offset);
    const mon = MONTH_NAMES[dt.getUTCMonth()];
    const day = dt.getUTCDate();
    dayTokens.push({ token: `${mon}-${day}`, bonus: offset === 0 ? 10 : Math.abs(offset) === 1 ? 6 : 3 });
  }

  $('a[href*="/gtaonline/news/this-week-in-gta-online-"]').each((_, el) => {
    const href = ($(el).attr('href') ?? '').trim();
    if (!href) return;
    const lower = href.toLowerCase();
    if (!lower.includes(year)) return;
    for (const { token, bonus } of dayTokens) {
      // Match e.g. this-week-in-gta-online-december-10-16-2026 or ...-december-10-2026
      const re = new RegExp(`this-week-in-gta-online-${token}(?:-|\\b)`);
      if (re.test(lower)) {
        const abs = href.startsWith('http') ? href : `https://www.igrandtheftauto.com${href.startsWith('/') ? '' : '/'}${href}`;
        candidates.push({ href: abs, score: bonus });
        break;
      }
    }
  });

  candidates.sort((a, b) => b.score - a.score);
  if (candidates.length > 0) {
    console.log(`  [igta] discovered index URL: ${candidates[0].href}`);
    return candidates[0].href;
  }
  return null;
}

export async function fetchIGTAData(publishedAt: string): Promise<IGTAData | null> {
  const d = parsePublishedAtAsUTC(publishedAt);
  if (!d) {
    console.log(`  [igta] could not parse date "${publishedAt}"`);
    return null;
  }

  console.log(`  [igta] parsed date: ${MONTH_NAMES[d.getUTCMonth()]} ${d.getUTCDate()} ${d.getUTCFullYear()} (from "${publishedAt}")`);

  const dayBefore = new Date(d);
  dayBefore.setUTCDate(d.getUTCDate() - 1);
  const primaryUrl = urlForDate(d);
  const fallbackUrl = urlForDate(dayBefore);

  // Try primary date.
  let html = await tryGetHtml(primaryUrl);
  let resolvedUrl = html ? primaryUrl : null;

  // Try day-before fallback.
  if (!html) {
    html = await tryGetHtml(fallbackUrl);
    resolvedUrl = html ? fallbackUrl : null;
  }

  // Try discovering date-range slugs (e.g., this-week-in-gta-online-december-10-16-2026) from iGTA news index.
  if (!html) {
    const discovered = await discoverUrlFromIndex(d);
    if (discovered) {
      html = await tryGetHtml(discovered);
      resolvedUrl = html ? discovered : null;
    }
  }

  // One final retry of primary after 2s.
  if (!html) {
    console.log('  [igta] all date attempts failed — waiting 2s and retrying primary...');
    await new Promise<void>((r) => setTimeout(r, 2000));
    html = await tryGetHtml(primaryUrl);
    resolvedUrl = html ? primaryUrl : null;
  }

  if (!html || !resolvedUrl) {
    console.warn('  [igta] WARNING: all fetch attempts failed — iGTA data unavailable; iGTA-dependent sections will be skipped');
    return null;
  }

  return parseHtml(html, resolvedUrl);
}
