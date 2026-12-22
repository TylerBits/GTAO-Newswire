import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import {
  createCanvas,
  GlobalFonts,
  loadImage,
  type Canvas,
  type Image,
  type SKRSContext2D,
} from '@napi-rs/canvas';
import {
  renderTrialMapCrop,
  type TrialCoordEntry,
  type TrialKind,
} from './maps';

// ── Constants & Design Tokens ─────────────────────────────────────────────────

export const CANVAS_WIDTH = 1200;
const DPI_SCALE = 2;
const WEBP_QUALITY = 90;

const HEADER_HEIGHT = 76;
const HEADER_BG = '#121316';
const HEADER_HAIRLINE_H = 2;

const PAD_TOP = 18;
const PAD_SIDE = 20;
const PAD_BOTTOM = 20;
const CARD_GAP = 14;
const CARD_RADIUS = 12;
const INNER_WIDTH = CANVAS_WIDTH - PAD_SIDE * 2; // 1160px

const COLOR_BG = '#18191C';
const COLOR_CARD = '#222429';
const COLOR_CARD_BORDER = '#32353B';
const COLOR_PLACEHOLDER = '#1E2024';
const COLOR_WEAPON_FRAME = '#2A2D35';
const COLOR_TEXT_PRIMARY = '#FFFFFF';
const COLOR_TEXT_META = '#949BA4';
const COLOR_TEXT_SUB = '#C4C9D4';
const COLOR_TEXT_STRIKE = '#A1A7B3';
const COLOR_BOOST_GREEN = '#4ADE80';
const COLOR_SCRAP_GREY = '#D0D5DF';

// Strict badge contrast pairs: NEVER white text on gold/lime/claim-green/cyan.
export type BadgeTone =
  | 'red'
  | 'blue'
  | 'purple'
  | 'magenta'
  | 'green'
  | 'claim'
  | 'orange'
  | 'gold'
  | 'lime'
  | 'cyan'
  | 'neutral';

const BADGE_PALETTE: Record<BadgeTone, { bg: string; fg: string }> = {
  red:     { bg: '#D92B2B', fg: '#FFFFFF' },
  blue:    { bg: '#3B82F6', fg: '#FFFFFF' },
  purple:  { bg: '#9146FF', fg: '#FFFFFF' },
  magenta: { bg: '#D946EF', fg: '#FFFFFF' },
  green:   { bg: '#2EA043', fg: '#FFFFFF' },
  claim:   { bg: '#4ADE80', fg: '#111214' },
  orange:  { bg: '#EA580C', fg: '#FFFFFF' },
  gold:    { bg: '#F5B82E', fg: '#111214' },
  lime:    { bg: '#76E04A', fg: '#111214' },
  cyan:    { bg: '#06B6D4', fg: '#111214' },
  neutral: { bg: '#343841', fg: '#FFFFFF' },
};

// ── Font Registration ─────────────────────────────────────────────────────────

const FONT_REGULAR = 'Inter Regular';
const FONT_SEMIBOLD = 'Inter SemiBold';
const FONT_BOLD = 'Inter Bold';

let fontsRegistered = false;

function ensureFontsRegistered(): void {
  if (fontsRegistered) return;
  const fontsDir = join(process.cwd(), 'assets', 'fonts');
  const map: Array<[string, string]> = [
    ['Inter-Regular.ttf', FONT_REGULAR],
    ['Inter-SemiBold.ttf', FONT_SEMIBOLD],
    ['Inter-Bold.ttf', FONT_BOLD],
  ];
  for (const [file, family] of map) {
    const fullPath = join(fontsDir, file);
    if (existsSync(fullPath)) {
      GlobalFonts.registerFromPath(fullPath, family);
    } else {
      console.warn(`  [renderer] WARN: missing bundled font ${fullPath}`);
    }
  }
  fontsRegistered = true;
}

function setFont(ctx: SKRSContext2D, weight: 'regular' | 'semibold' | 'bold', size: number): void {
  const family =
    weight === 'bold'
      ? FONT_BOLD
      : weight === 'semibold'
        ? FONT_SEMIBOLD
        : FONT_REGULAR;
  const cssWeight = weight === 'bold' ? '700' : weight === 'semibold' ? '600' : '400';
  ctx.font = `${cssWeight} ${size}px "${family}", sans-serif`;
}

// ── Public Data Contracts ─────────────────────────────────────────────────────

export interface HeaderStripSpec {
  /** Fallback uppercase title when logoSlug is omitted or missing */
  title: string;
  /** Store hex color for the crisp 2px bottom hairline */
  accentColor: string;
  /** Right-aligned muted category tag (e.g., "WEEKLY DISCOUNTS", "SHOWROOM", "ROBBERIES", "INVENTORY") */
  categoryTag: string;
  /** Optional official transparent logo PNG in assets/store_logos/{logoSlug}.png */
  logoSlug?: string;
  /** Optional small GTA blip PNG in assets/store_logos/{blipSlug}.png before uppercase title */
  blipSlug?: string;
}

export interface BadgeSpec {
  label: string;
  tone: BadgeTone;
}

export interface StoreVehicleCardData {
  name: string;
  manufacturer?: string | null;
  vehicleClass?: string | null;
  subtitle?: string | null;
  imageUrl?: string | null;
  originalPrice?: number | null;
  salePrice?: number | null;
  isFree?: boolean;
  badges?: BadgeSpec[];
}

export interface WeaponCardData {
  name: string;
  imageUrl?: string | null;
  originalPrice?: number | null;
  salePrice?: number | null;
  isFree?: boolean;
  subtitle?: string | null;
  badges?: BadgeSpec[];
}

export interface SalvagePricingSpec {
  primaryText: string;
  primaryGreen: boolean;
  secondaryText?: string | null;
  worthLine?: string | null;
}

export interface RoleVehicleCardData {
  name: string;
  roleLabel: string;
  roleTone: BadgeTone;
  manufacturer?: string | null;
  vehicleClass?: string | null;
  subtitle?: string | null;
  imageUrl?: string | null;
  rightBadges?: BadgeSpec[];
  salvagePricing?: SalvagePricingSpec | null;
  originalPrice?: number | null;
  salePrice?: number | null;
  isFree?: boolean;
  bottomNote?: string | null;
}

export interface BonusPayoutDisplay {
  boostedText?: string | null;
  baseText?: string | null;
  scopeText: string;
}

export interface BonusActivityCardData {
  title: string;
  multiplierLabel: string;
  multiplierValue: number;
  imageUrl?: string | null;
  payout: BonusPayoutDisplay;
}

export interface BonusesPhotoData {
  weeklyChallenge?: {
    title: string;
    subtext?: string | null;
    rewardPill?: string | null;
    imageUrl?: string | null;
  } | null;
  headlineBonuses: BonusActivityCardData[];
  standardBonuses: BonusActivityCardData[];
  rewardsAndUnlocks?: string[];
}

export interface KortzPaintingCardData {
  title: string;
  firstSale?: number | null;
  hardShort?: string | null;
  repeatShort?: string | null;
  bonusTag?: string | null;
  localImagePath?: string | null;
  imageUrl?: string | null;
}

export interface FibPriorityCardData {
  title: string;
  subtitle: string;
  priorityPayout?: number | null;
  basePayout?: number | null;
  challengesNote?: string | null;
  imageUrl?: string | null;
}

export interface TrialCardData {
  category: string;
  tone: BadgeTone;
  trialKind: TrialKind;
  name: string;
  subtitle?: string | null;
  payoutHint?: string | null;
  coord?: TrialCoordEntry | null;
}

export interface RotatingTrialsInfographicData {
  fibPriority?: FibPriorityCardData | null;
  trials: TrialCardData[];
}

// ── Local Store Logo Loader & Remote Image Fetching ───────────────────────────

const localLogoCache = new Map<string, Image | null>();

async function loadLocalStoreLogo(slug: string | undefined): Promise<Image | null> {
  if (!slug) return null;
  if (localLogoCache.has(slug)) return localLogoCache.get(slug) ?? null;
  const fullPath = join(process.cwd(), 'assets', 'store_logos', `${slug}.png`);
  if (!existsSync(fullPath)) {
    localLogoCache.set(slug, null);
    return null;
  }
  try {
    const img = await loadImage(readFileSync(fullPath));
    localLogoCache.set(slug, img);
    return img;
  } catch {
    localLogoCache.set(slug, null);
    return null;
  }
}

const IMG_FETCH_TIMEOUT_MS = 9000;
const IMG_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  Accept: 'image/webp,image/png,image/jpeg,image/*;q=0.8',
};

const decodedImageCache = new Map<string, Image | null>();

async function fetchDecodedImage(url: string | null | undefined): Promise<Image | null> {
  if (!url) return null;
  if (decodedImageCache.has(url)) return decodedImageCache.get(url) ?? null;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), IMG_FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: IMG_HEADERS });
    clearTimeout(timer);
    if (!res.ok) {
      decodedImageCache.set(url, null);
      return null;
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 100) {
      decodedImageCache.set(url, null);
      return null;
    }
    const img = await loadImage(buf);
    decodedImageCache.set(url, img);
    return img;
  } catch {
    clearTimeout(timer);
    decodedImageCache.set(url, null);
    return null;
  }
}

async function prefetchImages(
  urls: Array<string | null | undefined>,
  concurrency = 6,
): Promise<Map<string, Image | null>> {
  const unique = Array.from(new Set(urls.filter((u): u is string => Boolean(u))));
  const results = new Map<string, Image | null>();
  let cursor = 0;

  async function worker(): Promise<void> {
    while (cursor < unique.length) {
      const idx = cursor++;
      const u = unique[idx];
      results.set(u, await fetchDecodedImage(u));
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, unique.length) }, () => worker()));
  return results;
}

// ── Flat Store Logo Header Strip (76px Logical) ───────────────────────────────

async function drawHeaderStrip(ctx: SKRSContext2D, header: HeaderStripSpec): Promise<void> {
  // Flat solid #121316 background — NO gradients, NO glows, NO boxes
  ctx.fillStyle = HEADER_BG;
  ctx.fillRect(0, 0, CANVAS_WIDTH, HEADER_HEIGHT - HEADER_HAIRLINE_H);

  // Crisp 2px store-colored bottom hairline
  ctx.fillStyle = header.accentColor || '#F5B82E';
  ctx.fillRect(0, HEADER_HEIGHT - HEADER_HAIRLINE_H, CANVAS_WIDTH, HEADER_HAIRLINE_H);

  const usableH = HEADER_HEIGHT - HEADER_HAIRLINE_H; // 74px
  const logoImg = await loadLocalStoreLogo(header.logoSlug);

  if (logoImg && logoImg.width > 0 && logoImg.height > 0) {
    // Fit transparent GTA store logo with `contain` inside 380x48px left box (24px left pad)
    const maxW = 380;
    const maxH = 48;
    const scale = Math.min(maxW / logoImg.width, maxH / logoImg.height);
    const drawW = Math.round(logoImg.width * scale);
    const drawH = Math.round(logoImg.height * scale);
    const drawX = 24;
    const drawY = Math.round((usableH - drawH) / 2);
    ctx.drawImage(logoImg, drawX, drawY, drawW, drawH);
  } else {
    let textX = 24;
    const blipImg = await loadLocalStoreLogo(header.blipSlug);
    if (blipImg && blipImg.width > 0 && blipImg.height > 0) {
      const maxB = 34;
      const bScale = Math.min(maxB / blipImg.width, maxB / blipImg.height);
      const bw = Math.round(blipImg.width * bScale);
      const bh = Math.round(blipImg.height * bScale);
      ctx.drawImage(blipImg, textX, Math.round((usableH - bh) / 2), bw, bh);
      textX += bw + 14;
    }

    setFont(ctx, 'bold', 26);
    const titleStr = header.title.toUpperCase();
    const m = ctx.measureText(titleStr);
    const ascent = m.actualBoundingBoxAscent || 20;
    const descent = m.actualBoundingBoxDescent || 4;
    const baselineY = usableH / 2 + (ascent - descent) / 2;
    ctx.fillStyle = COLOR_TEXT_PRIMARY;
    ctx.fillText(titleStr, textX, baselineY);
  }

  // Right side: clean muted Inter-SemiBold 15px #949BA4 category tag (24px right pad)
  if (header.categoryTag?.trim()) {
    setFont(ctx, 'semibold', 15);
    const tag = header.categoryTag.trim().toUpperCase();
    const m = ctx.measureText(tag);
    const ascent = m.actualBoundingBoxAscent || 11;
    const descent = m.actualBoundingBoxDescent || 3;
    const baselineY = usableH / 2 + (ascent - descent) / 2;
    ctx.fillStyle = COLOR_TEXT_META;
    ctx.fillText(tag, CANVAS_WIDTH - 24 - m.width, baselineY);
  }
}

// ── Drawing Primitives ────────────────────────────────────────────────────────

function formatDollars(n: number): string {
  return `$${Math.round(n).toLocaleString('en-US')}`;
}

function drawRoundedRectPath(
  ctx: SKRSContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number | [number, number, number, number],
): void {
  const [tl, tr, br, bl] = typeof r === 'number' ? [r, r, r, r] : r;
  ctx.beginPath();
  ctx.moveTo(x + tl, y);
  ctx.lineTo(x + w - tr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + tr);
  ctx.lineTo(x + w, y + h - br);
  ctx.quadraticCurveTo(x + w, y + h, x + w - br, y + h);
  ctx.lineTo(x + bl, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - bl);
  ctx.lineTo(x, y + tl);
  ctx.quadraticCurveTo(x, y, x + tl, y);
  ctx.closePath();
}

function drawCardShell(
  ctx: SKRSContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  borderColor = COLOR_CARD_BORDER,
  fillColor = COLOR_CARD,
  lineWidth = 1,
): void {
  drawRoundedRectPath(ctx, x, y, w, h, CARD_RADIUS);
  ctx.fillStyle = fillColor;
  ctx.fill();
  ctx.lineWidth = lineWidth;
  ctx.strokeStyle = borderColor;
  ctx.stroke();
}

function drawCenteredTextInBox(
  ctx: SKRSContext2D,
  text: string,
  centerX: number,
  boxY: number,
  boxH: number,
  color: string,
): void {
  const m = ctx.measureText(text);
  const ascent = m.actualBoundingBoxAscent || 13;
  const descent = m.actualBoundingBoxDescent || 3;
  const baselineY = boxY + boxH / 2 + (ascent - descent) / 2;
  ctx.fillStyle = color;
  ctx.fillText(text, centerX - m.width / 2, baselineY);
}

function drawStrikethroughText(
  ctx: SKRSContext2D,
  text: string,
  x: number,
  baselineY: number,
  color: string,
  strokeWidth = 1.9,
): number {
  const m = ctx.measureText(text);
  ctx.fillStyle = color;
  ctx.fillText(text, x, baselineY);

  const ascent = m.actualBoundingBoxAscent || 13;
  const descent = m.actualBoundingBoxDescent || 3;
  const midY = baselineY - (ascent - descent) / 2;
  ctx.strokeStyle = color;
  ctx.lineWidth = strokeWidth;
  ctx.beginPath();
  ctx.moveTo(x - 1, midY);
  ctx.lineTo(x + m.width + 1, midY);
  ctx.stroke();
  return m.width;
}

function pillHeightForFont(fontSize: number, padV = 5): number {
  return Math.ceil(fontSize * 1.12) + padV * 2;
}

function measurePillWidth(ctx: SKRSContext2D, label: string, fontSize: number, padH = 10): number {
  setFont(ctx, 'bold', fontSize);
  return Math.ceil(ctx.measureText(label).width + padH * 2);
}

/**
 * Refined floating pills for Components V2 width:
 * 18–20px Inter-Bold, 10px H / 5px V padding, 6px border radius, 10px corner inset.
 */
function drawPill(
  ctx: SKRSContext2D,
  label: string,
  tone: BadgeTone,
  x: number,
  y: number,
  fontSize = 18,
  padH = 10,
  padV = 5,
  radius = 6,
): { width: number; height: number } {
  const colors = BADGE_PALETTE[tone] ?? BADGE_PALETTE.neutral;
  setFont(ctx, 'bold', fontSize);
  const textW = ctx.measureText(label).width;
  const pillW = Math.ceil(textW + padH * 2);
  const pillH = pillHeightForFont(fontSize, padV);

  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.50)';
  ctx.shadowBlur = 6;
  ctx.shadowOffsetY = 2;
  drawRoundedRectPath(ctx, x, y, pillW, pillH, radius);
  ctx.fillStyle = colors.bg;
  ctx.fill();
  ctx.restore();

  drawCenteredTextInBox(ctx, label, x + pillW / 2, y, pillH, colors.fg);
  return { width: pillW, height: pillH };
}

function truncateText(ctx: SKRSContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  const ell = '…';
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(text.slice(0, mid) + ell).width <= maxWidth) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return text.slice(0, Math.max(1, lo)).trimEnd() + ell;
}

function wrapText(ctx: SKRSContext2D, text: string, maxWidth: number, maxLines: number): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let current = '';

  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const next = current ? `${current} ${word}` : word;
    if (ctx.measureText(next).width <= maxWidth) {
      current = next;
    } else {
      if (lines.length === maxLines - 1) {
        const rest = current ? `${current} ${words.slice(i).join(' ')}` : words.slice(i).join(' ');
        lines.push(truncateText(ctx, rest, maxWidth));
        return lines;
      }
      if (current) {
        lines.push(current);
        current = word;
      } else {
        lines.push(truncateText(ctx, word, maxWidth));
        current = '';
      }
    }
  }
  if (current) lines.push(current);
  return lines.slice(0, maxLines);
}

function layoutAutoShrinkTitle(
  ctx: SKRSContext2D,
  text: string,
  maxWidth: number,
  idealSize: number,
  minSize: number,
): { fontSize: number; lines: string[]; lineHeight: number } {
  for (let size = idealSize; size >= minSize; size--) {
    setFont(ctx, 'bold', size);
    if (ctx.measureText(text).width <= maxWidth) {
      return { fontSize: size, lines: [text], lineHeight: Math.round(size * 1.18) };
    }
  }
  setFont(ctx, 'bold', minSize);
  const lines = wrapText(ctx, text, maxWidth, 2);
  return { fontSize: minSize, lines, lineHeight: Math.round(minSize * 1.18) };
}

function drawCoverImageFrame(
  ctx: SKRSContext2D,
  img: Image | null,
  x: number,
  y: number,
  w: number,
  h: number,
  placeholderTitle: string,
  radius: [number, number, number, number] = [CARD_RADIUS, CARD_RADIUS, 0, 0],
): void {
  ctx.save();
  drawRoundedRectPath(ctx, x, y, w, h, radius);
  ctx.clip();

  ctx.fillStyle = COLOR_PLACEHOLDER;
  ctx.fillRect(x, y, w, h);

  if (img && img.width > 0 && img.height > 0) {
    const aspect = img.width / img.height;
    if (aspect > 2.25) {
      ctx.fillStyle = COLOR_WEAPON_FRAME;
      ctx.fillRect(x, y, w, h);
      const padX = 24;
      const padY = 18;
      const scale = Math.min((w - padX * 2) / img.width, (h - padY * 2) / img.height);
      const drawW = img.width * scale;
      const drawH = img.height * scale;
      ctx.drawImage(img, x + (w - drawW) / 2, y + (h - drawH) / 2, drawW, drawH);
    } else {
      const scale = Math.max(w / img.width, h / img.height);
      const drawW = img.width * scale;
      const drawH = img.height * scale;
      const drawX = x + (w - drawW) / 2;
      const drawY = y + (h - drawH) / 2;
      ctx.drawImage(img, drawX, drawY, drawW, drawH);

      const grad = ctx.createLinearGradient(x, y + h * 0.65, x, y + h);
      grad.addColorStop(0, 'rgba(24, 25, 28, 0)');
      grad.addColorStop(1, 'rgba(24, 25, 28, 0.38)');
      ctx.fillStyle = grad;
      ctx.fillRect(x, y + h * 0.65, w, h * 0.35);
    }
  } else {
    const grad = ctx.createLinearGradient(x, y, x, y + h);
    grad.addColorStop(0, '#252830');
    grad.addColorStop(1, '#1B1D22');
    ctx.fillStyle = grad;
    ctx.fillRect(x, y, w, h);

    setFont(ctx, 'semibold', 18);
    const lines = wrapText(ctx, placeholderTitle, w - 40, 2);
    const lineH = 24;
    const startY = y + (h - lines.length * lineH) / 2;
    lines.forEach((line, i) => {
      drawCenteredTextInBox(ctx, line, x + w / 2, startY + i * lineH, lineH, '#687080');
    });
  }

  ctx.restore();
}

function drawContainWeaponFrame(
  ctx: SKRSContext2D,
  img: Image | null,
  x: number,
  y: number,
  w: number,
  h: number,
  placeholderTitle: string,
): void {
  ctx.save();
  drawRoundedRectPath(ctx, x, y, w, h, [CARD_RADIUS - 1, CARD_RADIUS - 1, 0, 0]);
  ctx.clip();

  ctx.fillStyle = COLOR_WEAPON_FRAME;
  ctx.fillRect(x, y, w, h);

  const rad = ctx.createRadialGradient(
    x + w * 0.48,
    y + h * 0.54,
    8,
    x + w * 0.48,
    y + h * 0.54,
    w * 0.58,
  );
  rad.addColorStop(0, 'rgba(255, 255, 255, 0.17)');
  rad.addColorStop(0.55, 'rgba(255, 255, 255, 0.05)');
  rad.addColorStop(1, 'rgba(42, 45, 53, 0)');
  ctx.fillStyle = rad;
  ctx.fillRect(x, y, w, h);

  if (img && img.width > 0 && img.height > 0) {
    const padX = 18;
    const padY = 14;
    const availW = w - padX * 2;
    const availH = h - padY * 2;
    const scale = Math.min(availW / img.width, availH / img.height);
    const drawW = img.width * scale;
    const drawH = img.height * scale;
    const drawX = x + (w - drawW) / 2;
    const drawY = y + (h - drawH) / 2;
    ctx.drawImage(img, drawX, drawY, drawW, drawH);
  } else {
    setFont(ctx, 'semibold', 18);
    const lines = wrapText(ctx, placeholderTitle, w - 36, 2);
    const lineH = 22;
    const startY = y + (h - lines.length * lineH) / 2;
    lines.forEach((line, i) => {
      drawCenteredTextInBox(ctx, line, x + w / 2, startY + i * lineH, lineH, '#7A8294');
    });
  }

  ctx.restore();
}

// ── Dynamic Centered Grid Geometry ────────────────────────────────────────────

interface GridCell {
  index: number;
  row: number;
  x: number;
  width: number;
}

interface GridSpec {
  cols: number;
  cardWidth: number;
  rows: GridCell[][];
}

function computeGrid(count: number): GridSpec {
  if (count <= 0) return { cols: 1, cardWidth: 573, rows: [] };

  let cols: number;
  let cardWidth: number;
  if (count === 1 || count === 2 || count === 4) {
    cols = 2;
    cardWidth = Math.floor((INNER_WIDTH - CARD_GAP) / 2); // 573px
  } else {
    cols = 3;
    cardWidth = Math.floor((INNER_WIDTH - CARD_GAP * 2) / 3); // 377px
  }

  const rows: GridCell[][] = [];
  for (let i = 0; i < count; i += cols) {
    const sliceLen = Math.min(cols, count - i);
    const rowTotalW = sliceLen * cardWidth + (sliceLen - 1) * CARD_GAP;
    const startX = Math.round((CANVAS_WIDTH - rowTotalW) / 2);
    const rowCells: GridCell[] = [];
    for (let c = 0; c < sliceLen; c++) {
      rowCells.push({
        index: i + c,
        row: rows.length,
        x: startX + c * (cardWidth + CARD_GAP),
        width: cardWidth,
      });
    }
    rows.push(rowCells);
  }

  return { cols, cardWidth, rows };
}

function createHighDpiCanvas(logicalHeight: number): {
  canvas: Canvas;
  ctx: SKRSContext2D;
} {
  ensureFontsRegistered();
  const safeH = Math.max(HEADER_HEIGHT + 120, Math.ceil(logicalHeight));
  const canvas = createCanvas(CANVAS_WIDTH * DPI_SCALE, safeH * DPI_SCALE);
  const ctx = canvas.getContext('2d');
  ctx.scale(DPI_SCALE, DPI_SCALE);
  ctx.fillStyle = COLOR_BG;
  ctx.fillRect(0, 0, CANVAS_WIDTH, safeH);
  return { canvas, ctx };
}

// ── Shared Price & Meta Helpers ───────────────────────────────────────────────

interface PriceLayout {
  primaryText: string;
  primaryColor: string;
  strikeText: string | null;
  stacked: boolean;
  height: number;
}

function measurePriceRow(
  ctx: SKRSContext2D,
  maxWidth: number,
  primarySize: number,
  strikeSize: number,
  opts: { originalPrice?: number | null; salePrice?: number | null; isFree?: boolean },
): PriceLayout | null {
  const { originalPrice, salePrice, isFree } = opts;

  let primaryText = '';
  let primaryColor = COLOR_TEXT_PRIMARY;
  let strikeText: string | null = null;

  if (isFree) {
    primaryText = 'FREE';
    primaryColor = COLOR_BOOST_GREEN;
    if (originalPrice && originalPrice > 0) {
      strikeText = formatDollars(originalPrice);
    }
  } else if (salePrice !== null && salePrice !== undefined && salePrice > 0) {
    primaryText = formatDollars(salePrice);
    if (originalPrice && originalPrice > salePrice) {
      strikeText = formatDollars(originalPrice);
    }
  } else if (originalPrice !== null && originalPrice !== undefined && originalPrice > 0) {
    primaryText = formatDollars(originalPrice);
  } else {
    return null;
  }

  if (!strikeText) {
    return { primaryText, primaryColor, strikeText: null, stacked: false, height: Math.round(primarySize * 1.18) };
  }

  setFont(ctx, 'bold', primarySize);
  const pW = ctx.measureText(primaryText).width;
  setFont(ctx, 'semibold', strikeSize);
  const sW = ctx.measureText(strikeText).width;

  const stacked = pW + 10 + sW > maxWidth;
  const height = stacked
    ? Math.round(primarySize * 1.16) + 4 + Math.round(strikeSize * 1.18)
    : Math.round(primarySize * 1.18);

  return { primaryText, primaryColor, strikeText, stacked, height };
}

function drawPriceRow(
  ctx: SKRSContext2D,
  layout: PriceLayout,
  x: number,
  topY: number,
  primarySize: number,
  strikeSize: number,
): void {
  setFont(ctx, 'bold', primarySize);
  const pBaseline = topY + primarySize;
  ctx.fillStyle = layout.primaryColor;
  ctx.fillText(layout.primaryText, x, pBaseline);

  if (!layout.strikeText) return;

  const pW = ctx.measureText(layout.primaryText).width;
  setFont(ctx, 'semibold', strikeSize);
  if (layout.stacked) {
    const sBaseline = topY + Math.round(primarySize * 1.16) + 4 + strikeSize;
    drawStrikethroughText(ctx, layout.strikeText, x, sBaseline, COLOR_TEXT_STRIKE, 1.9);
  } else {
    drawStrikethroughText(ctx, layout.strikeText, x + pW + 10, pBaseline - 1, COLOR_TEXT_STRIKE, 1.9);
  }
}

function formatMetaString(manufacturer?: string | null, vehicleClass?: string | null): string {
  const man =
    manufacturer?.trim() && !/^n\/a$/i.test(manufacturer.trim())
      ? manufacturer.trim().toUpperCase()
      : '';
  const cls =
    vehicleClass?.trim() && !/^n\/a$/i.test(vehicleClass.trim())
      ? vehicleClass.trim().toUpperCase()
      : '';
  if (man && cls) return `${man} • ${cls}`;
  return man || cls;
}

// ── Archetype 1: Store Vehicle Card Grid ──────────────────────────────────────

export async function renderStoreVehicleGrid(
  items: StoreVehicleCardData[],
  header: HeaderStripSpec,
): Promise<Buffer> {
  ensureFontsRegistered();
  const grid = computeGrid(items.length);
  const isTwoCol = grid.cols === 2;
  const imgH = Math.round((grid.cardWidth * 9) / 16);
  const padX = isTwoCol ? 18 : 14;
  const padYTop = 12;
  const padYBottom = 14;
  const innerW = grid.cardWidth - padX * 2;

  // Section 3 calibrated typography & pills for Components V2 width
  const metaSize = isTwoCol ? 16 : 15;
  const titleIdeal = isTwoCol ? 32 : 28;
  const titleMin = isTwoCol ? 24 : 21;
  const subSize = isTwoCol ? 16 : 15;
  const pricePrimarySize = isTwoCol ? 26 : 24;
  const priceStrikeSize = isTwoCol ? 20 : 18;
  const pillFont = isTwoCol ? 20 : 18;

  const scratchCtx = createCanvas(10, 10).getContext('2d');

  const measured = items.map((item) => {
    const metaText = formatMetaString(item.manufacturer, item.vehicleClass);
    const title = layoutAutoShrinkTitle(scratchCtx, item.name, innerW, titleIdeal, titleMin);

    let subtitleLine = '';
    if (item.subtitle?.trim()) {
      setFont(scratchCtx, 'semibold', subSize);
      subtitleLine = truncateText(scratchCtx, item.subtitle.trim(), innerW);
    }

    const priceLayout = measurePriceRow(scratchCtx, innerW, pricePrimarySize, priceStrikeSize, {
      originalPrice: item.originalPrice,
      salePrice: item.salePrice,
      isFree: item.isFree,
    });

    let bodyH = padYTop;
    if (metaText) bodyH += metaSize + 7;
    bodyH += title.lines.length * title.lineHeight;
    if (subtitleLine) bodyH += 4 + subSize + 4;
    if (priceLayout) bodyH += 7 + priceLayout.height;
    bodyH += padYBottom;

    return { metaText, title, subtitleLine, priceLayout, bodyHeight: bodyH };
  });

  const rowHeights = grid.rows.map((row) =>
    Math.max(...row.map((cell) => imgH + measured[cell.index].bodyHeight)),
  );
  const totalHeight =
    HEADER_HEIGHT +
    PAD_TOP +
    rowHeights.reduce((a, b) => a + b, 0) +
    Math.max(0, rowHeights.length - 1) * CARD_GAP +
    PAD_BOTTOM;

  const images = await prefetchImages(items.map((i) => i.imageUrl));
  const { canvas, ctx } = createHighDpiCanvas(totalHeight);
  await drawHeaderStrip(ctx, header);

  let curY = HEADER_HEIGHT + PAD_TOP;
  for (let r = 0; r < grid.rows.length; r++) {
    const row = grid.rows[r];
    const rowH = rowHeights[r];

    for (const cell of row) {
      const item = items[cell.index];
      const m = measured[cell.index];
      const x = cell.x;
      const w = cell.width;

      drawCardShell(ctx, x, curY, w, rowH);

      const img = item.imageUrl ? (images.get(item.imageUrl) ?? null) : null;
      drawCoverImageFrame(ctx, img, x + 1, curY + 1, w - 2, imgH - 1, item.name, [
        CARD_RADIUS - 1,
        CARD_RADIUS - 1,
        0,
        0,
      ]);

      // Refined corner pills: 18–20px Bold, 10px H / 5px V, 6px radius, 10px inset
      if (item.badges && item.badges.length > 0) {
        let badgeY = curY + 10;
        for (const badge of item.badges.slice(0, 2)) {
          const pillW = measurePillWidth(ctx, badge.label, pillFont, 10);
          const res = drawPill(ctx, badge.label, badge.tone, x + w - pillW - 10, badgeY, pillFont, 10, 5, 6);
          badgeY += res.height + 6;
        }
      }

      let textY = curY + imgH + padYTop;
      const textX = x + padX;

      if (m.metaText) {
        setFont(ctx, 'semibold', metaSize);
        ctx.fillStyle = COLOR_TEXT_META;
        ctx.fillText(truncateText(ctx, m.metaText, innerW), textX, textY + metaSize);
        textY += metaSize + 7;
      }

      setFont(ctx, 'bold', m.title.fontSize);
      ctx.fillStyle = COLOR_TEXT_PRIMARY;
      for (const line of m.title.lines) {
        ctx.fillText(line, textX, textY + m.title.fontSize);
        textY += m.title.lineHeight;
      }

      if (m.subtitleLine) {
        textY += 4;
        setFont(ctx, 'semibold', subSize);
        ctx.fillStyle = COLOR_TEXT_META;
        ctx.fillText(m.subtitleLine, textX, textY + subSize);
        textY += subSize + 4;
      }

      if (m.priceLayout) {
        const priceTopY = curY + rowH - padYBottom - m.priceLayout.height;
        drawPriceRow(ctx, m.priceLayout, textX, Math.max(textY + 6, priceTopY), pricePrimarySize, priceStrikeSize);
      }
    }

    curY += rowH + CARD_GAP;
  }

  return canvas.encode('webp', WEBP_QUALITY);
}

// ── Archetype 2: Compact Weapon Card Grid (Gun Van) ───────────────────────────

export async function renderWeaponGrid(
  items: WeaponCardData[],
  header: HeaderStripSpec,
): Promise<Buffer> {
  ensureFontsRegistered();
  const grid = computeGrid(items.length);
  const isTwoCol = grid.cols === 2;
  const imgH = Math.round(((grid.cardWidth * 9) / 16) * (isTwoCol ? 0.70 : 0.78));
  const padX = isTwoCol ? 18 : 14;
  const padYTop = 10;
  const padYBottom = 13;
  const innerW = grid.cardWidth - padX * 2;

  const titleIdeal = isTwoCol ? 30 : 28;
  const titleMin = 21;
  const pricePrimarySize = isTwoCol ? 26 : 24;
  const priceStrikeSize = isTwoCol ? 20 : 18;
  const pillFont = isTwoCol ? 20 : 18;

  const scratchCtx = createCanvas(10, 10).getContext('2d');

  const measured = items.map((item) => {
    const title = layoutAutoShrinkTitle(scratchCtx, item.name, innerW, titleIdeal, titleMin);
    const priceLayout = measurePriceRow(scratchCtx, innerW, pricePrimarySize, priceStrikeSize, {
      originalPrice: item.originalPrice,
      salePrice: item.salePrice,
      isFree: item.isFree,
    });
    let subtitleLine = '';
    if (item.subtitle?.trim()) {
      setFont(scratchCtx, 'semibold', 15);
      subtitleLine = truncateText(scratchCtx, item.subtitle.trim(), innerW);
    }

    let bodyH = padYTop + title.lines.length * title.lineHeight;
    if (subtitleLine) bodyH += 4 + 19;
    if (priceLayout) bodyH += 6 + priceLayout.height;
    bodyH += padYBottom;

    return { title, subtitleLine, priceLayout, bodyHeight: bodyH };
  });

  const rowHeights = grid.rows.map((row) =>
    Math.max(...row.map((cell) => imgH + measured[cell.index].bodyHeight)),
  );
  const totalHeight =
    HEADER_HEIGHT +
    PAD_TOP +
    rowHeights.reduce((a, b) => a + b, 0) +
    Math.max(0, rowHeights.length - 1) * CARD_GAP +
    PAD_BOTTOM;

  const images = await prefetchImages(items.map((i) => i.imageUrl));
  const { canvas, ctx } = createHighDpiCanvas(totalHeight);
  await drawHeaderStrip(ctx, header);

  let curY = HEADER_HEIGHT + PAD_TOP;
  for (let r = 0; r < grid.rows.length; r++) {
    const row = grid.rows[r];
    const rowH = rowHeights[r];

    for (const cell of row) {
      const item = items[cell.index];
      const m = measured[cell.index];
      const x = cell.x;
      const w = cell.width;

      drawCardShell(ctx, x, curY, w, rowH);

      const img = item.imageUrl ? (images.get(item.imageUrl) ?? null) : null;
      drawContainWeaponFrame(ctx, img, x + 1, curY + 1, w - 2, imgH - 1, item.name);

      if (item.badges && item.badges.length > 0) {
        let badgeY = curY + 10;
        for (const badge of item.badges.slice(0, 2)) {
          const pillW = measurePillWidth(ctx, badge.label, pillFont, 10);
          const res = drawPill(ctx, badge.label, badge.tone, x + w - pillW - 10, badgeY, pillFont, 10, 5, 6);
          badgeY += res.height + 6;
        }
      }

      let textY = curY + imgH + padYTop;
      const textX = x + padX;

      setFont(ctx, 'bold', m.title.fontSize);
      ctx.fillStyle = COLOR_TEXT_PRIMARY;
      for (const line of m.title.lines) {
        ctx.fillText(line, textX, textY + m.title.fontSize);
        textY += m.title.lineHeight;
      }

      if (m.subtitleLine) {
        textY += 4;
        setFont(ctx, 'semibold', 15);
        ctx.fillStyle = COLOR_TEXT_META;
        ctx.fillText(m.subtitleLine, textX, textY + 15);
        textY += 19;
      }

      if (m.priceLayout) {
        const priceTopY = curY + rowH - padYBottom - m.priceLayout.height;
        drawPriceRow(ctx, m.priceLayout, textX, Math.max(textY + 4, priceTopY), pricePrimarySize, priceStrikeSize);
      }
    }

    curY += rowH + CARD_GAP;
  }

  return canvas.encode('webp', WEBP_QUALITY);
}

// ── Archetype 3: Role-Tagged Vehicle Card Grid (Free & Test, Salvage Yard) ───

interface SalvagePriceLayout {
  primaryText: string;
  primaryColor: string;
  secondaryText: string | null;
  stacked: boolean;
  height: number;
  worthLine: string | null;
}

function measureSalvagePricing(
  ctx: SKRSContext2D,
  maxWidth: number,
  primarySize: number,
  secondarySize: number,
  worthSize: number,
  spec: SalvagePricingSpec,
): SalvagePriceLayout {
  setFont(ctx, 'bold', primarySize);
  const pW = ctx.measureText(spec.primaryText).width;
  let stacked = false;

  if (spec.secondaryText) {
    setFont(ctx, 'semibold', secondarySize);
    const sW = ctx.measureText(spec.secondaryText).width;
    stacked = pW + 12 + sW > maxWidth;
  }

  let h = stacked
    ? Math.round(primarySize * 1.16) + 4 + Math.round(secondarySize * 1.18)
    : Math.round(primarySize * 1.18);

  let worthLine: string | null = null;
  if (spec.worthLine?.trim()) {
    setFont(ctx, 'semibold', worthSize);
    worthLine = truncateText(ctx, spec.worthLine.trim(), maxWidth);
    h += 5 + worthSize + 4;
  }

  return {
    primaryText: spec.primaryText,
    primaryColor: spec.primaryGreen ? COLOR_BOOST_GREEN : COLOR_TEXT_PRIMARY,
    secondaryText: spec.secondaryText ?? null,
    stacked,
    height: h,
    worthLine,
  };
}

export async function renderRoleVehicleGrid(
  items: RoleVehicleCardData[],
  header: HeaderStripSpec,
): Promise<Buffer> {
  ensureFontsRegistered();
  const grid = computeGrid(items.length);
  const isTwoCol = grid.cols === 2;
  const imgH = Math.round((grid.cardWidth * 9) / 16);
  const padX = isTwoCol ? 18 : 14;
  const padYTop = 12;
  const padYBottom = 14;
  const innerW = grid.cardWidth - padX * 2;

  const metaSize = isTwoCol ? 16 : 15;
  const titleIdeal = isTwoCol ? 32 : 28;
  const titleMin = isTwoCol ? 24 : 21;
  const subSize = isTwoCol ? 16 : 15;
  const noteSize = isTwoCol ? 16 : 15;
  const noteLineH = Math.round(noteSize * 1.3);
  const pricePrimarySize = isTwoCol ? 26 : 24;
  const priceStrikeSize = isTwoCol ? 20 : 18;
  const salvageSecSize = isTwoCol ? 20 : 18;
  const pillFont = isTwoCol ? 20 : 18;

  const scratchCtx = createCanvas(10, 10).getContext('2d');

  const measured = items.map((item) => {
    const metaText = formatMetaString(item.manufacturer, item.vehicleClass);
    const title = layoutAutoShrinkTitle(scratchCtx, item.name, innerW, titleIdeal, titleMin);

    let subtitleLine = '';
    if (item.subtitle?.trim()) {
      setFont(scratchCtx, 'semibold', subSize);
      subtitleLine = truncateText(scratchCtx, item.subtitle.trim(), innerW);
    }

    const salvageLayout = item.salvagePricing
      ? measureSalvagePricing(scratchCtx, innerW, pricePrimarySize, salvageSecSize, subSize, item.salvagePricing)
      : null;

    const priceLayout = !salvageLayout
      ? measurePriceRow(scratchCtx, innerW, pricePrimarySize, priceStrikeSize, {
          originalPrice: item.originalPrice,
          salePrice: item.salePrice,
          isFree: item.isFree,
        })
      : null;

    let noteLines: string[] = [];
    if (item.bottomNote?.trim()) {
      setFont(scratchCtx, 'semibold', noteSize);
      noteLines = wrapText(scratchCtx, item.bottomNote.trim(), innerW, 1);
    }

    let bodyH = padYTop;
    if (metaText) bodyH += metaSize + 7;
    bodyH += title.lines.length * title.lineHeight;
    if (subtitleLine) bodyH += 4 + subSize + 4;
    if (salvageLayout) bodyH += 7 + salvageLayout.height;
    else if (priceLayout) bodyH += 7 + priceLayout.height;
    if (noteLines.length > 0) bodyH += 5 + noteLines.length * noteLineH;
    bodyH += padYBottom;

    return { metaText, title, subtitleLine, salvageLayout, priceLayout, noteLines, bodyHeight: bodyH };
  });

  // Uniform card bottom height across every row in the grid!
  const uniformRowH = Math.max(...measured.map((m) => imgH + m.bodyHeight));
  const rowHeights = grid.rows.map(() => uniformRowH);

  const totalHeight =
    HEADER_HEIGHT +
    PAD_TOP +
    rowHeights.reduce((a, b) => a + b, 0) +
    Math.max(0, rowHeights.length - 1) * CARD_GAP +
    PAD_BOTTOM;

  const images = await prefetchImages(items.map((i) => i.imageUrl));
  const { canvas, ctx } = createHighDpiCanvas(totalHeight);
  await drawHeaderStrip(ctx, header);

  let curY = HEADER_HEIGHT + PAD_TOP;
  for (let r = 0; r < grid.rows.length; r++) {
    const row = grid.rows[r];
    const rowH = rowHeights[r];

    for (const cell of row) {
      const item = items[cell.index];
      const m = measured[cell.index];
      const x = cell.x;
      const w = cell.width;

      drawCardShell(ctx, x, curY, w, rowH);

      const img = item.imageUrl ? (images.get(item.imageUrl) ?? null) : null;
      drawCoverImageFrame(ctx, img, x + 1, curY + 1, w - 2, imgH - 1, item.name, [
        CARD_RADIUS - 1,
        CARD_RADIUS - 1,
        0,
        0,
      ]);

      // Scaled-down 18–20px corner pills so they never crowd 3x2 vehicle roofs
      const roleLabel = item.roleLabel.toUpperCase();
      const rightBadges = item.rightBadges?.slice(0, 2) ?? [];
      const leftW = measurePillWidth(ctx, roleLabel, pillFont, 10);
      const firstRightW =
        rightBadges.length > 0 ? measurePillWidth(ctx, rightBadges[0].label, pillFont, 10) : 0;
      const collides = rightBadges.length > 0 && leftW + firstRightW + 28 > w;

      const leftRes = drawPill(ctx, roleLabel, item.roleTone, x + 10, curY + 10, pillFont, 10, 5, 6);

      if (rightBadges.length > 0) {
        let badgeY = collides ? curY + 10 + leftRes.height + 6 : curY + 10;
        for (const badge of rightBadges) {
          const rPillW = measurePillWidth(ctx, badge.label, pillFont, 10);
          const res = drawPill(ctx, badge.label, badge.tone, x + w - rPillW - 10, badgeY, pillFont, 10, 5, 6);
          badgeY += res.height + 6;
        }
      }

      let textY = curY + imgH + padYTop;
      const textX = x + padX;

      if (m.metaText) {
        setFont(ctx, 'semibold', metaSize);
        ctx.fillStyle = COLOR_TEXT_META;
        ctx.fillText(truncateText(ctx, m.metaText, innerW), textX, textY + metaSize);
        textY += metaSize + 7;
      }

      setFont(ctx, 'bold', m.title.fontSize);
      ctx.fillStyle = COLOR_TEXT_PRIMARY;
      for (const line of m.title.lines) {
        ctx.fillText(line, textX, textY + m.title.fontSize);
        textY += m.title.lineHeight;
      }

      if (m.subtitleLine) {
        textY += 4;
        setFont(ctx, 'semibold', subSize);
        ctx.fillStyle = COLOR_TEXT_META;
        ctx.fillText(m.subtitleLine, textX, textY + subSize);
        textY += subSize + 4;
      }

      const bottomBlockH =
        (m.salvageLayout ? m.salvageLayout.height : m.priceLayout ? m.priceLayout.height : 0) +
        (m.noteLines.length > 0 ? 5 + m.noteLines.length * noteLineH : 0);

      let bottomY = Math.max(textY + 6, curY + rowH - padYBottom - bottomBlockH);

      if (m.salvageLayout) {
        const sl = m.salvageLayout;
        setFont(ctx, 'bold', pricePrimarySize);
        const pBase = bottomY + pricePrimarySize;
        ctx.fillStyle = sl.primaryColor;
        ctx.fillText(sl.primaryText, textX, pBase);

        if (sl.secondaryText) {
          const pW = ctx.measureText(sl.primaryText).width;
          setFont(ctx, 'semibold', salvageSecSize);
          ctx.fillStyle = COLOR_SCRAP_GREY;
          if (sl.stacked) {
            ctx.fillText(sl.secondaryText, textX, bottomY + Math.round(pricePrimarySize * 1.16) + 4 + salvageSecSize);
          } else {
            ctx.fillText(sl.secondaryText, textX + pW + 12, pBase - 1);
          }
        }

        if (sl.worthLine) {
          const worthTopY =
            bottomY +
            (sl.stacked
              ? Math.round(pricePrimarySize * 1.16) + 4 + Math.round(salvageSecSize * 1.18)
              : Math.round(pricePrimarySize * 1.18)) +
            5;
          setFont(ctx, 'semibold', subSize);
          ctx.fillStyle = COLOR_TEXT_META;
          ctx.fillText(sl.worthLine, textX, worthTopY + subSize);
        }
        bottomY += sl.height + 5;
      } else if (m.priceLayout) {
        drawPriceRow(ctx, m.priceLayout, textX, bottomY, pricePrimarySize, priceStrikeSize);
        bottomY += m.priceLayout.height + 5;
      }

      if (m.noteLines.length > 0) {
        setFont(ctx, 'semibold', noteSize);
        ctx.fillStyle = COLOR_TEXT_META;
        m.noteLines.forEach((line, i) => {
          ctx.fillText(line, textX, bottomY + i * noteLineH + noteSize);
        });
      }
    }

    curY += rowH + CARD_GAP;
  }

  return canvas.encode('webp', WEBP_QUALITY);
}

// ── Archetype 4A: Photo-Driven Weekly Bonuses & Challenge (bonuses.webp) ──────

function multiplierTone(val: number): BadgeTone {
  if (val >= 4) return 'magenta';
  if (val >= 3) return 'gold';
  if (val >= 2) return 'blue';
  return 'cyan';
}

function drawTintedFallbackBackdrop(
  ctx: SKRSContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  tone: BadgeTone,
): void {
  const accent = BADGE_PALETTE[tone]?.bg ?? '#3B82F6';
  const grad = ctx.createLinearGradient(x, y, x + w, y + h);
  grad.addColorStop(0, `${accent}3A`);
  grad.addColorStop(0.55, '#1F222A');
  grad.addColorStop(1, '#141519');
  ctx.fillStyle = grad;
  ctx.fillRect(x, y, w, h);

  ctx.save();
  ctx.strokeStyle = `${accent}1F`;
  ctx.lineWidth = 42;
  ctx.beginPath();
  ctx.moveTo(x + w * 0.55, y - 40);
  ctx.lineTo(x + w * 0.25, y + h + 40);
  ctx.stroke();
  ctx.restore();
}

function drawBonusPhotoCard(
  ctx: SKRSContext2D,
  card: BonusActivityCardData,
  img: Image | null,
  x: number,
  y: number,
  w: number,
  h: number,
  isHero: boolean,
): void {
  const tone = multiplierTone(card.multiplierValue);
  const padX = isHero ? 18 : 14;
  const padBottom = isHero ? 14 : 13;
  const innerW = w - padX * 2;

  ctx.save();
  drawRoundedRectPath(ctx, x, y, w, h, CARD_RADIUS);
  ctx.clip();

  if (img && img.width > 0 && img.height > 0) {
    const scale = Math.max(w / img.width, h / img.height);
    const drawW = img.width * scale;
    const drawH = img.height * scale;
    ctx.drawImage(img, x + (w - drawW) / 2, y + (h - drawH) / 2, drawW, drawH);
  } else {
    drawTintedFallbackBackdrop(ctx, x, y, w, h, tone);
  }

  const scrim = ctx.createLinearGradient(x, y + h * 0.16, x, y + h);
  scrim.addColorStop(0, 'rgba(14, 15, 19, 0.04)');
  scrim.addColorStop(0.45, 'rgba(14, 15, 19, 0.72)');
  scrim.addColorStop(0.74, 'rgba(14, 15, 19, 0.94)');
  scrim.addColorStop(1, 'rgba(14, 15, 19, 0.98)');
  ctx.fillStyle = scrim;
  ctx.fillRect(x, y, w, h);

  // Calibrated 18–20px multiplier pill (10px inset)
  const pillFont = isHero ? 20 : 18;
  drawPill(ctx, card.multiplierLabel.toUpperCase(), tone, x + 10, y + 10, pillFont, 10, 5, 6);

  const boostSize = isHero ? 26 : 24;
  const strikeSize = isHero ? 20 : 18;
  const scopeSize = isHero ? 16 : 15;
  const p = card.payout;

  let payoutBlockH = 0;
  let payoutSingleLine = false;
  let strikeOnLine1 = true;

  if (p.boostedText) {
    setFont(ctx, 'bold', boostSize);
    const bW = ctx.measureText(p.boostedText).width;
    let sW = 0;
    if (p.baseText) {
      setFont(ctx, 'semibold', strikeSize);
      sW = ctx.measureText(p.baseText).width + 10;
    }
    strikeOnLine1 = bW + sW <= innerW;

    setFont(ctx, 'semibold', scopeSize);
    const scopeWithBullet = p.scopeText ? ` • ${p.scopeText}` : '';
    const scW = scopeWithBullet ? ctx.measureText(scopeWithBullet).width : 0;

    payoutSingleLine = strikeOnLine1 && bW + sW + scW <= innerW;
    if (payoutSingleLine) {
      payoutBlockH = boostSize + 4;
    } else if (strikeOnLine1) {
      payoutBlockH = boostSize + 5 + scopeSize + 4;
    } else {
      payoutBlockH = boostSize + 5 + Math.max(strikeSize, scopeSize) + 4;
    }
  } else {
    setFont(ctx, 'semibold', scopeSize);
    const lines = wrapText(ctx, p.scopeText, innerW, 2);
    payoutBlockH = lines.length * (scopeSize + 4);
  }

  const titleIdeal = isHero ? 32 : 28;
  const titleMin = isHero ? 24 : 21;
  const titleLayout = layoutAutoShrinkTitle(ctx, card.title, innerW, titleIdeal, titleMin);
  const titleBlockH = titleLayout.lines.length * titleLayout.lineHeight;
  const gapBetween = 6;

  let curY = y + h - padBottom - payoutBlockH - gapBetween - titleBlockH;

  setFont(ctx, 'bold', titleLayout.fontSize);
  ctx.fillStyle = COLOR_TEXT_PRIMARY;
  for (const line of titleLayout.lines) {
    ctx.fillText(line, x + padX, curY + titleLayout.fontSize);
    curY += titleLayout.lineHeight;
  }

  curY += gapBetween;

  if (p.boostedText) {
    let px = x + padX;
    const pBaseY = curY + boostSize;
    setFont(ctx, 'bold', boostSize);
    ctx.fillStyle = COLOR_BOOST_GREEN;
    ctx.fillText(p.boostedText, px, pBaseY);
    px += ctx.measureText(p.boostedText).width;

    if (strikeOnLine1) {
      if (p.baseText) {
        px += 10;
        setFont(ctx, 'semibold', strikeSize);
        px += drawStrikethroughText(ctx, p.baseText, px, pBaseY - 1, COLOR_TEXT_STRIKE, 1.9);
      }
      if (p.scopeText) {
        setFont(ctx, 'semibold', scopeSize);
        ctx.fillStyle = COLOR_TEXT_SUB;
        if (payoutSingleLine) {
          ctx.fillText(` • ${p.scopeText}`, px, pBaseY - 1);
        } else {
          ctx.fillText(truncateText(ctx, p.scopeText, innerW), x + padX, curY + boostSize + 5 + scopeSize);
        }
      }
    } else {
      let lx = x + padX;
      const l2BaseY = curY + boostSize + 5 + strikeSize;
      if (p.baseText) {
        setFont(ctx, 'semibold', strikeSize);
        lx += drawStrikethroughText(ctx, p.baseText, lx, l2BaseY, COLOR_TEXT_STRIKE, 1.9);
      }
      if (p.scopeText) {
        setFont(ctx, 'semibold', scopeSize);
        ctx.fillStyle = COLOR_TEXT_SUB;
        const remW = x + padX + innerW - lx;
        const text = p.baseText ? ` • ${p.scopeText}` : p.scopeText;
        ctx.fillText(truncateText(ctx, text, remW), lx, l2BaseY - 1);
      }
    }
  } else {
    setFont(ctx, 'semibold', scopeSize);
    ctx.fillStyle = COLOR_TEXT_SUB;
    const lines = wrapText(ctx, p.scopeText, innerW, 2);
    lines.forEach((line, li) => {
      ctx.fillText(line, x + padX, curY + li * (scopeSize + 4) + scopeSize);
    });
  }

  ctx.restore();

  drawRoundedRectPath(ctx, x, y, w, h, CARD_RADIUS);
  ctx.lineWidth = 1;
  ctx.strokeStyle = COLOR_CARD_BORDER;
  ctx.stroke();
}

export async function renderBonusesInfographic(
  data: BonusesPhotoData,
  header: HeaderStripSpec,
): Promise<Buffer> {
  ensureFontsRegistered();
  const scratchCtx = createCanvas(10, 10).getContext('2d');

  const urlsToFetch: Array<string | null | undefined> = [
    data.weeklyChallenge?.imageUrl,
    ...data.headlineBonuses.map((b) => b.imageUrl),
    ...data.standardBonuses.map((b) => b.imageUrl),
  ];
  const images = await prefetchImages(urlsToFetch);

  let challengeH = 0;
  let chTitleLines: string[] = [];
  let chSubLine = '';
  let chPillW = 0;
  const chRewardFont = 22;
  if (data.weeklyChallenge && data.weeklyChallenge.title.trim()) {
    if (data.weeklyChallenge.rewardPill) {
      chPillW = measurePillWidth(scratchCtx, data.weeklyChallenge.rewardPill, chRewardFont, 14);
    }
    const textMaxW = INNER_WIDTH - 46 - (chPillW ? chPillW + 24 : 0);
    setFont(scratchCtx, 'bold', 28);
    chTitleLines = wrapText(scratchCtx, data.weeklyChallenge.title.trim(), textMaxW, 2);
    if (data.weeklyChallenge.subtext?.trim()) {
      setFont(scratchCtx, 'semibold', 16);
      chSubLine = truncateText(scratchCtx, data.weeklyChallenge.subtext.trim(), textMaxW);
    }
    const topPillH = pillHeightForFont(18, 5);
    challengeH = Math.max(
      132,
      16 + topPillH + 10 + chTitleLines.length * 33 + (chSubLine ? 5 + 21 : 0) + 16,
    );
  }

  const headlineGrid = computeGrid(data.headlineBonuses.length);
  const heroCardH = headlineGrid.cols === 2 ? 270 : 238;

  const standardGrid = computeGrid(data.standardBonuses.length);
  const stdCardH = standardGrid.cols === 2 ? 250 : 226;

  const rewards = (data.rewardsAndUnlocks ?? []).filter(Boolean).slice(0, 5);
  let rewardsH = 0;
  let rewardLines: Array<{ lines: string[]; height: number }> = [];
  if (rewards.length > 0) {
    setFont(scratchCtx, 'semibold', 16);
    rewardLines = rewards.map((r) => {
      const lines = wrapText(scratchCtx, r, INNER_WIDTH - 56, 2);
      return { lines, height: lines.length * 22 + 5 };
    });
    rewardsH = 14 + pillHeightForFont(18, 5) + 10 + rewardLines.reduce((s, r) => s + r.height, 0) + 14;
  }

  const sectionHeights: number[] = [];
  if (challengeH > 0) sectionHeights.push(challengeH);
  for (let r = 0; r < headlineGrid.rows.length; r++) sectionHeights.push(heroCardH);
  for (let r = 0; r < standardGrid.rows.length; r++) sectionHeights.push(stdCardH);
  if (rewardsH > 0) sectionHeights.push(rewardsH);

  const totalHeight =
    HEADER_HEIGHT +
    PAD_TOP +
    sectionHeights.reduce((a, b) => a + b, 0) +
    Math.max(0, sectionHeights.length - 1) * CARD_GAP +
    PAD_BOTTOM;

  const { canvas, ctx } = createHighDpiCanvas(totalHeight);
  await drawHeaderStrip(ctx, header);

  let curY = HEADER_HEIGHT + PAD_TOP;

  if (challengeH > 0 && data.weeklyChallenge) {
    const ch = data.weeklyChallenge;
    ctx.save();
    drawRoundedRectPath(ctx, PAD_SIDE, curY, INNER_WIDTH, challengeH, CARD_RADIUS);
    ctx.clip();

    ctx.fillStyle = '#1E1D1A';
    ctx.fillRect(PAD_SIDE, curY, INNER_WIDTH, challengeH);

    const art = ch.imageUrl ? (images.get(ch.imageUrl) ?? null) : null;
    if (art && art.width > 0 && art.height > 0) {
      const artW = Math.round(INNER_WIDTH * 0.56);
      const artX = PAD_SIDE + INNER_WIDTH - artW;
      const scale = Math.max(artW / art.width, challengeH / art.height);
      const dw = art.width * scale;
      const dh = art.height * scale;
      ctx.drawImage(art, artX + (artW - dw) / 2, curY + (challengeH - dh) / 2, dw, dh);

      const scrim = ctx.createLinearGradient(PAD_SIDE + INNER_WIDTH * 0.34, curY, PAD_SIDE + INNER_WIDTH, curY);
      scrim.addColorStop(0, 'rgba(30, 29, 26, 1)');
      scrim.addColorStop(0.46, 'rgba(30, 29, 26, 0.85)');
      scrim.addColorStop(1, 'rgba(30, 29, 26, 0.36)');
      ctx.fillStyle = scrim;
      ctx.fillRect(PAD_SIDE, curY, INNER_WIDTH, challengeH);
    } else {
      ctx.fillStyle = '#22201B';
      ctx.fillRect(PAD_SIDE, curY, INNER_WIDTH, challengeH);
    }

    ctx.fillStyle = '#F5B82E';
    ctx.fillRect(PAD_SIDE, curY, 5, challengeH);
    ctx.restore();

    drawRoundedRectPath(ctx, PAD_SIDE, curY, INNER_WIDTH, challengeH, CARD_RADIUS);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#C99624';
    ctx.stroke();

    const chPill = drawPill(ctx, 'WEEKLY CHALLENGE', 'gold', PAD_SIDE + 20, curY + 15, 18, 10, 5, 6);

    let ty = curY + 15 + chPill.height + 10;
    setFont(ctx, 'bold', 28);
    ctx.fillStyle = COLOR_TEXT_PRIMARY;
    for (const line of chTitleLines) {
      ctx.fillText(line, PAD_SIDE + 20, ty + 26);
      ty += 33;
    }
    if (chSubLine) {
      setFont(ctx, 'semibold', 16);
      ctx.fillStyle = COLOR_TEXT_SUB;
      ctx.fillText(chSubLine, PAD_SIDE + 20, ty + 18);
    }

    if (ch.rewardPill) {
      const pillH = pillHeightForFont(chRewardFont, 7);
      const pillX = PAD_SIDE + INNER_WIDTH - chPillW - 20;
      const pillY = curY + Math.round((challengeH - pillH) / 2);
      drawPill(ctx, ch.rewardPill, 'gold', pillX, pillY, chRewardFont, 14, 7, 8);
    }

    curY += challengeH + CARD_GAP;
  }

  for (const row of headlineGrid.rows) {
    for (const cell of row) {
      const card = data.headlineBonuses[cell.index];
      const img = card.imageUrl ? (images.get(card.imageUrl) ?? null) : null;
      drawBonusPhotoCard(ctx, card, img, cell.x, curY, cell.width, heroCardH, true);
    }
    curY += heroCardH + CARD_GAP;
  }

  for (const row of standardGrid.rows) {
    for (const cell of row) {
      const card = data.standardBonuses[cell.index];
      const img = card.imageUrl ? (images.get(card.imageUrl) ?? null) : null;
      drawBonusPhotoCard(ctx, card, img, cell.x, curY, cell.width, stdCardH, false);
    }
    curY += stdCardH + CARD_GAP;
  }

  if (rewardsH > 0) {
    drawCardShell(ctx, PAD_SIDE, curY, INNER_WIDTH, rewardsH);
    const rx = PAD_SIDE + 18;
    let ry = curY + 14;
    const pRes = drawPill(ctx, 'REWARDS & UNLOCKS', 'cyan', rx, ry, 18, 10, 5, 6);
    ry += pRes.height + 10;

    setFont(ctx, 'semibold', 16);
    for (const item of rewardLines) {
      ctx.fillStyle = '#22D3EE';
      ctx.beginPath();
      ctx.arc(rx + 6, ry + 11, 3.5, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#ECEFF4';
      item.lines.forEach((line, li) => {
        ctx.fillText(line, rx + 20, ry + li * 22 + 16);
      });
      ry += item.height;
    }
  }

  return canvas.encode('webp', WEBP_QUALITY);
}

// ── Archetype 4B: The Kortz Center Heist Primary Targets Infographic ──────────

function computeKortzGrid(count: number): GridSpec {
  if (count <= 0) return { cols: 1, cardWidth: 377, rows: [] };

  let cols: number;
  let cardWidth: number;
  if (count === 1) {
    cols = 1;
    cardWidth = 377;
  } else if (count === 2) {
    cols = 2;
    cardWidth = 420;
  } else if (count === 3) {
    cols = 3;
    cardWidth = Math.floor((INNER_WIDTH - CARD_GAP * 2) / 3); // 377px
  } else {
    cols = 4;
    cardWidth = Math.floor((INNER_WIDTH - CARD_GAP * 3) / 4); // 279px
  }

  const rows: GridCell[][] = [];
  for (let i = 0; i < count; i += cols) {
    const sliceLen = Math.min(cols, count - i);
    const rowTotalW = sliceLen * cardWidth + (sliceLen - 1) * CARD_GAP;
    const startX = Math.round((CANVAS_WIDTH - rowTotalW) / 2);
    const rowCells: GridCell[] = [];
    for (let c = 0; c < sliceLen; c++) {
      rowCells.push({
        index: i + c,
        row: rows.length,
        x: startX + c * (cardWidth + CARD_GAP),
        width: cardWidth,
      });
    }
    rows.push(rowCells);
  }

  return { cols, cardWidth, rows };
}

async function loadKortzPaintingImage(card: KortzPaintingCardData): Promise<Image | null> {
  if (card.localImagePath) {
    const abs = join(process.cwd(), card.localImagePath);
    if (existsSync(abs)) {
      try {
        return await loadImage(readFileSync(abs));
      } catch {
        /* fall through to remote URL */
      }
    }
  }
  if (card.imageUrl) {
    return await fetchDecodedImage(card.imageUrl);
  }
  return null;
}

export async function renderKortzHeistInfographic(
  cards: KortzPaintingCardData[],
  header: HeaderStripSpec,
): Promise<Buffer> {
  ensureFontsRegistered();
  const scratchCtx = createCanvas(10, 10).getContext('2d');

  const grid = computeKortzGrid(cards.length);
  const loadedImages = await Promise.all(cards.map((c) => loadKortzPaintingImage(c)));

  const isFourCol = grid.cols >= 4;
  const framePad = 12;
  const frameW = grid.cardWidth - framePad * 2;
  // Vertical ~3:4 gallery ratio (compact enough to keep container landscape on desktop/mobile)
  const frameH = Math.round(frameW * (isFourCol ? 1.24 : 1.18));
  const titleIdeal = isFourCol ? 21 : 23;
  const titleMin = isFourCol ? 18 : 20;
  const priceSize = isFourCol ? 23 : 26;
  const tierSize = isFourCol ? 15 : 16;

  const measured = cards.map((card) => {
    const textW = grid.cardWidth - 28;
    const title = layoutAutoShrinkTitle(scratchCtx, card.title, textW, titleIdeal, titleMin);
    const hasPrice = typeof card.firstSale === 'number' && card.firstSale > 0;
    const tierLine =
      hasPrice && card.hardShort && card.repeatShort
        ? `Hard ${card.hardShort} • Repeat ${card.repeatShort}`
        : null;

    const bodyH =
      14 +
      title.lines.length * title.lineHeight +
      (hasPrice ? 8 + Math.round(priceSize * 1.18) : 0) +
      (tierLine ? 5 + Math.round(tierSize * 1.25) : 0) +
      16;

    return { title, hasPrice, tierLine, cardH: framePad + frameH + bodyH };
  });

  const rowHeights = grid.rows.map((row) => Math.max(...row.map((cell) => measured[cell.index].cardH)));
  const totalHeight =
    HEADER_HEIGHT +
    PAD_TOP +
    rowHeights.reduce((a, b) => a + b, 0) +
    Math.max(0, rowHeights.length - 1) * CARD_GAP +
    PAD_BOTTOM;

  const { canvas, ctx } = createHighDpiCanvas(totalHeight);
  await drawHeaderStrip(ctx, header);

  let curY = HEADER_HEIGHT + PAD_TOP;

  grid.rows.forEach((row, rIdx) => {
    const rowH = rowHeights[rIdx];
    for (const cell of row) {
      const card = cards[cell.index];
      const m = measured[cell.index];
      const img = loadedImages[cell.index];

      drawCardShell(ctx, cell.x, curY, cell.width, rowH);

      // Dark #1B1D21 gallery frame with vertical painting fitted via `contain`
      const fx = cell.x + framePad;
      const fy = curY + framePad;
      ctx.save();
      drawRoundedRectPath(ctx, fx, fy, frameW, frameH, 8);
      ctx.clip();
      ctx.fillStyle = '#1B1D21';
      ctx.fillRect(fx, fy, frameW, frameH);

      if (img && img.width > 0 && img.height > 0) {
        const innerPad = 10;
        const availW = frameW - innerPad * 2;
        const availH = frameH - innerPad * 2;
        const scale = Math.min(availW / img.width, availH / img.height);
        const dw = img.width * scale;
        const dh = img.height * scale;
        const dx = fx + (frameW - dw) / 2;
        const dy = fy + (frameH - dh) / 2;
        ctx.drawImage(img, dx, dy, dw, dh);
      } else {
        setFont(ctx, 'semibold', 17);
        const lines = wrapText(ctx, card.title, frameW - 32, 3);
        const lineH = 22;
        const startY = fy + (frameH - lines.length * lineH) / 2;
        lines.forEach((line, li) => {
          drawCenteredTextInBox(ctx, line, fx + frameW / 2, startY + li * lineH, lineH, '#687080');
        });
      }
      ctx.restore();

      // Subtle inner frame border
      drawRoundedRectPath(ctx, fx, fy, frameW, frameH, 8);
      ctx.lineWidth = 1;
      ctx.strokeStyle = '#2B2E36';
      ctx.stroke();

      // Optional compact top-right bonus pill (e.g. BONUS)
      if (card.bonusTag?.trim()) {
        const tagText = card.bonusTag.trim().toUpperCase();
        const pw = measurePillWidth(ctx, tagText, 16, 9);
        drawPill(ctx, tagText, 'gold', fx + frameW - pw - 8, fy + 8, 16, 9, 4, 6);
      }

      // Text block below frame
      const tx = cell.x + 14;
      let ty = fy + frameH + 14;

      setFont(ctx, 'bold', m.title.fontSize);
      ctx.fillStyle = COLOR_TEXT_PRIMARY;
      for (const line of m.title.lines) {
        ctx.fillText(line, tx, ty + m.title.fontSize);
        ty += m.title.lineHeight;
      }

      if (m.hasPrice && card.firstSale) {
        ty += 8;
        setFont(ctx, 'bold', priceSize);
        ctx.fillStyle = COLOR_BOOST_GREEN;
        ctx.fillText(formatDollars(card.firstSale), tx, ty + priceSize);
        ty += Math.round(priceSize * 1.18);

        if (m.tierLine) {
          ty += 5;
          setFont(ctx, 'semibold', tierSize);
          ctx.fillStyle = COLOR_TEXT_STRIKE;
          ctx.fillText(truncateText(ctx, m.tierLine, cell.width - 28), tx, ty + tierSize);
        }
      }
    }

    curY += rowH + CARD_GAP;
  });

  return canvas.encode('webp', WEBP_QUALITY);
}

// ── Archetype 4C: Rotating Content & Weekly Trials Infographic ────────────────

export async function renderRotatingTrialsInfographic(
  data: RotatingTrialsInfographicData,
  header: HeaderStripSpec,
): Promise<Buffer> {
  ensureFontsRegistered();
  const scratchCtx = createCanvas(10, 10).getContext('2d');

  const fib = data.fibPriority ?? null;
  const trials = data.trials.slice(0, 3);

  // Prefetch FIB artwork & render real GTA V dark-mode map crops in parallel
  const trialCols = Math.max(1, trials.length);
  const trialCardW =
    trials.length === 3
      ? Math.floor((INNER_WIDTH - CARD_GAP * 2) / 3) // 377px
      : trials.length === 2
        ? Math.floor((INNER_WIDTH - CARD_GAP) / 2) // 573px
        : 573;

  const mapH = Math.round(trialCardW * (9 / 16));

  const [fibImg, trialMaps] = await Promise.all([
    fib?.imageUrl ? fetchDecodedImage(fib.imageUrl) : Promise.resolve(null),
    Promise.all(
      trials.map((t) =>
        renderTrialMapCrop({
          trialKind: t.trialKind,
          coord: t.coord ?? null,
          width: trialCardW * DPI_SCALE,
          height: mapH * DPI_SCALE,
        }),
      ),
    ),
  ]);

  // Measure Top Band (FIB Priority File)
  const topBandH = fib ? 176 : 0;

  // Measure Bottom Band (Trials & Races 3x1 row)
  const measuredTrials = trials.map((t) => {
    const innerW = trialCardW - 28;
    const title = layoutAutoShrinkTitle(scratchCtx, t.name, innerW, 23, 19);
    let subLine = '';
    if (t.subtitle?.trim()) {
      setFont(scratchCtx, 'semibold', 15);
      subLine = truncateText(scratchCtx, t.subtitle.trim(), innerW);
    }
    const footerH =
      14 +
      title.lines.length * title.lineHeight +
      (subLine ? 6 + 19 : 0) +
      (t.payoutHint ? 10 + 25 : 0) +
      16;
    return { title, subLine, cardH: mapH + footerH };
  });

  const bottomBandH = trials.length > 0 ? Math.max(...measuredTrials.map((m) => m.cardH)) : 0;

  const totalHeight =
    HEADER_HEIGHT +
    PAD_TOP +
    topBandH +
    (topBandH > 0 && bottomBandH > 0 ? CARD_GAP : 0) +
    bottomBandH +
    PAD_BOTTOM;

  const { canvas, ctx } = createHighDpiCanvas(totalHeight);
  await drawHeaderStrip(ctx, header);

  let curY = HEADER_HEIGHT + PAD_TOP;

  // 1. Top Band — FIB Priority File
  if (fib && topBandH > 0) {
    drawCardShell(ctx, PAD_SIDE, curY, INNER_WIDTH, topBandH);

    // 5px cyan left accent bar clipped to card radius
    ctx.save();
    drawRoundedRectPath(ctx, PAD_SIDE, curY, INNER_WIDTH, topBandH, CARD_RADIUS);
    ctx.clip();
    ctx.fillStyle = '#06B6D4';
    ctx.fillRect(PAD_SIDE, curY, 5, topBandH);
    ctx.restore();

    // Right column: clean rounded 16:9 preview image
    const thumbH = topBandH - 28; // 148px
    const thumbW = Math.round(thumbH * (16 / 9)); // 263px
    const thumbX = PAD_SIDE + INNER_WIDTH - thumbW - 16;
    const thumbY = curY + Math.round((topBandH - thumbH) / 2);
    drawCoverImageFrame(ctx, fibImg, thumbX, thumbY, thumbW, thumbH, fib.title, [10, 10, 10, 10]);

    // Left column: cyan pill, title, subtitle, payout row
    const leftX = PAD_SIDE + 22;
    const leftMaxW = thumbX - leftX - 20;

    const pillRes = drawPill(ctx, 'FIB PRIORITY FILE', 'cyan', leftX, curY + 16, 18, 10, 5, 6);

    let ty = curY + 16 + pillRes.height + 12;
    const titleLayout = layoutAutoShrinkTitle(scratchCtx, fib.title, leftMaxW, 30, 22);
    setFont(ctx, 'bold', titleLayout.fontSize);
    ctx.fillStyle = COLOR_TEXT_PRIMARY;
    for (const line of titleLayout.lines) {
      ctx.fillText(line, leftX, ty + titleLayout.fontSize);
      ty += titleLayout.lineHeight;
    }

    if (fib.subtitle?.trim()) {
      setFont(ctx, 'semibold', 16);
      ctx.fillStyle = COLOR_TEXT_META;
      ctx.fillText(truncateText(ctx, fib.subtitle.trim(), leftMaxW), leftX, ty + 18);
    }

    // Payout row at bottom of left column
    if (fib.priorityPayout && fib.priorityPayout > 0) {
      const payBaselineY = curY + topBandH - 18;
      let px = leftX;

      setFont(ctx, 'bold', 24);
      const priorityStr = formatDollars(fib.priorityPayout);
      ctx.fillStyle = COLOR_BOOST_GREEN;
      ctx.fillText(priorityStr, px, payBaselineY);
      px += ctx.measureText(priorityStr).width + 12;

      if (fib.basePayout && fib.basePayout > 0) {
        setFont(ctx, 'semibold', 18);
        const strikeW = drawStrikethroughText(
          ctx,
          formatDollars(fib.basePayout),
          px,
          payBaselineY - 1,
          COLOR_TEXT_STRIKE,
          1.9,
        );
        px += strikeW + 12;
      }

      if (fib.challengesNote?.trim()) {
        setFont(ctx, 'semibold', 16);
        ctx.fillStyle = COLOR_TEXT_SUB;
        const remaining = leftX + leftMaxW - px;
        if (remaining > 60) {
          ctx.fillText(truncateText(ctx, fib.challengesNote.trim(), remaining), px, payBaselineY - 1);
        }
      }
    }

    curY += topBandH + CARD_GAP;
  }

  // 2. Bottom Band — Trials & Races (3x1 Row) with Real GTA V Dark Map Crops
  if (trials.length > 0 && bottomBandH > 0) {
    const rowTotalW = trialCols * trialCardW + (trialCols - 1) * CARD_GAP;
    const startX = Math.round((CANVAS_WIDTH - rowTotalW) / 2);

    trials.forEach((trial, i) => {
      const m = measuredTrials[i];
      const mapImg = trialMaps[i];
      const x = startX + i * (trialCardW + CARD_GAP);

      drawCardShell(ctx, x, curY, trialCardW, bottomBandH);

      // Top 16:9 dark GTA V map crop
      ctx.save();
      drawRoundedRectPath(ctx, x, curY, trialCardW, mapH, [CARD_RADIUS, CARD_RADIUS, 0, 0]);
      ctx.clip();
      ctx.fillStyle = '#12151B';
      ctx.fillRect(x, curY, trialCardW, mapH);
      if (mapImg && mapImg.width > 0 && mapImg.height > 0) {
        ctx.drawImage(mapImg, x, curY, trialCardW, mapH);
      }
      // Subtle bottom fade into card body
      const fade = ctx.createLinearGradient(x, curY + mapH - 28, x, curY + mapH);
      fade.addColorStop(0, 'rgba(34, 36, 41, 0)');
      fade.addColorStop(1, 'rgba(34, 36, 41, 0.72)');
      ctx.fillStyle = fade;
      ctx.fillRect(x, curY + mapH - 28, trialCardW, 28);
      ctx.restore();

      // Compact top-left pill (18px Bold, high-contrast palette)
      drawPill(ctx, trial.category.toUpperCase(), trial.tone, x + 10, curY + 10, 18, 10, 5, 6);

      // Card footer below map
      const tx = x + 14;
      let ty = curY + mapH + 14;

      setFont(ctx, 'bold', m.title.fontSize);
      ctx.fillStyle = COLOR_TEXT_PRIMARY;
      for (const line of m.title.lines) {
        ctx.fillText(line, tx, ty + m.title.fontSize);
        ty += m.title.lineHeight;
      }

      if (m.subLine) {
        setFont(ctx, 'semibold', 15);
        ctx.fillStyle = COLOR_TEXT_META;
        ctx.fillText(m.subLine, tx, ty + 18);
      }

      if (trial.payoutHint) {
        setFont(ctx, 'bold', 21);
        ctx.fillStyle = COLOR_BOOST_GREEN;
        ctx.fillText(trial.payoutHint, tx, curY + bottomBandH - 16);
      }
    });
  }

  return canvas.encode('webp', WEBP_QUALITY);
}
