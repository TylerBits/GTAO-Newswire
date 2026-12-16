import { existsSync } from 'fs';
import { join } from 'path';
import {
  createCanvas,
  GlobalFonts,
  loadImage,
  type Canvas,
  type Image,
  type SKRSContext2D,
} from '@napi-rs/canvas';

// ── Constants & Design Tokens ─────────────────────────────────────────────────

export const CANVAS_WIDTH = 1200;
const DPI_SCALE = 2;
const WEBP_QUALITY = 90;

const PAD_TOP = 18;
const PAD_SIDE = 22;
const PAD_BOTTOM = 20;
const CARD_GAP = 14;
const CARD_RADIUS = 14;
const INNER_WIDTH = CANVAS_WIDTH - PAD_SIDE * 2; // 1156px

const COLOR_BG = '#18191C';
const COLOR_CARD = '#222429';
const COLOR_CARD_BORDER = '#343841';
const COLOR_PLACEHOLDER = '#1E2024';
const COLOR_WEAPON_FRAME = '#2A2D35';
const COLOR_TEXT_PRIMARY = '#FFFFFF';
const COLOR_TEXT_MUTED = '#A1A7B3';
const COLOR_TEXT_SUB = '#C0C6D2';
const COLOR_TEXT_STRIKE = '#A1A7B3';
const COLOR_BOOST_GREEN = '#4ADE80';
const COLOR_CHIP_BG = '#1B1D22';
const COLOR_CHIP_BORDER = '#2F333D';

// Strict badge contrast pairs: NEVER white text on yellow/gold/lime/cyan.
export type BadgeTone =
  | 'red'
  | 'blue'
  | 'purple'
  | 'magenta'
  | 'green'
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
  orange:  { bg: '#EA580C', fg: '#FFFFFF' },
  gold:    { bg: '#F5B82E', fg: '#111214' },
  lime:    { bg: '#76E04A', fg: '#111214' },
  cyan:    { bg: '#22D3EE', fg: '#111214' },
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
  /** Top-right badges (only passed when discounted/free; omit on full-price showroom cars) */
  badges?: BadgeSpec[];
}

export interface WeaponCardData {
  name: string;
  imageUrl?: string | null;
  originalPrice?: number | null;
  salePrice?: number | null;
  isFree?: boolean;
  subtitle?: string | null;
  /** Supports dual/stacked badges (e.g. standard discount + GTA+ offer) */
  badges?: BadgeSpec[];
}

export interface RoleVehicleCardData {
  name: string;
  roleLabel: string;
  roleTone: BadgeTone;
  manufacturer?: string | null;
  vehicleClass?: string | null;
  subtitle?: string | null;
  imageUrl?: string | null;
  /** Top-right badge(s), e.g., CLAIMABLE or FREE or 30% OFF */
  rightBadges?: BadgeSpec[];
  /** Bottom metadata line: unlock requirement or role description */
  bottomNote?: string | null;
  originalPrice?: number | null;
  salePrice?: number | null;
  isFree?: boolean;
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

export interface RotatingHighlightItem {
  tag: string;
  tagTone: BadgeTone;
  title: string;
  subtitle?: string | null;
  /** Multi-target list rendered as clean stacked lines/chips (e.g. Heist Primary Targets) */
  items?: string[];
  imageUrl?: string | null;
}

export interface TrialCardData {
  category: string;
  tone: BadgeTone;
  name: string;
  restriction?: string | null;
  payoutHint?: string | null;
}

export interface RotatingTrialsInfographicData {
  highlights: RotatingHighlightItem[];
  trials: TrialCardData[];
}

// ── Image Fetching & Caching ──────────────────────────────────────────────────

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
  const ascent = m.actualBoundingBoxAscent || 12;
  const descent = m.actualBoundingBoxDescent || 3;
  const baselineY = boxY + boxH / 2 + (ascent - descent) / 2;
  ctx.fillStyle = color;
  ctx.fillText(text, centerX - m.width / 2, baselineY);
}

/**
 * Draws strikethrough text with the horizontal bar placed at the exact visual
 * vertical midpoint computed from actualBoundingBoxAscent & actualBoundingBoxDescent.
 */
function drawStrikethroughText(
  ctx: SKRSContext2D,
  text: string,
  x: number,
  baselineY: number,
  color: string,
  strokeWidth = 1.8,
): number {
  const m = ctx.measureText(text);
  ctx.fillStyle = color;
  ctx.fillText(text, x, baselineY);

  const ascent = m.actualBoundingBoxAscent || 12;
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

function measurePillWidth(ctx: SKRSContext2D, label: string, fontSize: number, padX = 12): number {
  setFont(ctx, 'bold', fontSize);
  return Math.ceil(ctx.measureText(label).width + padX * 2);
}

function drawPill(
  ctx: SKRSContext2D,
  label: string,
  tone: BadgeTone,
  x: number,
  y: number,
  fontSize = 15,
  height = 30,
  padX = 12,
  radius = 8,
): number {
  const colors = BADGE_PALETTE[tone] ?? BADGE_PALETTE.neutral;
  setFont(ctx, 'bold', fontSize);
  const textW = ctx.measureText(label).width;
  const pillW = Math.ceil(textW + padX * 2);

  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.5)';
  ctx.shadowBlur = 7;
  ctx.shadowOffsetY = 2;
  drawRoundedRectPath(ctx, x, y, pillW, height, radius);
  ctx.fillStyle = colors.bg;
  ctx.fill();
  ctx.restore();

  drawCenteredTextInBox(ctx, label, x + pillW / 2, y, height, colors.fg);
  return pillW;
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
      return { fontSize: size, lines: [text], lineHeight: Math.round(size * 1.2) };
    }
  }
  setFont(ctx, 'bold', minSize);
  const lines = wrapText(ctx, text, maxWidth, 2);
  return { fontSize: minSize, lines, lineHeight: Math.round(minSize * 1.2) };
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
    // Ultra-wide logos (e.g., property signage > 2.25:1) use padded contain so text isn't clipped;
    // standard vehicle/scene photos always render full-bleed cover.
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

    setFont(ctx, 'semibold', 17);
    const lines = wrapText(ctx, placeholderTitle, w - 40, 2);
    const lineH = 24;
    const startY = y + (h - lines.length * lineH) / 2;
    lines.forEach((line, i) => {
      drawCenteredTextInBox(ctx, line, x + w / 2, startY + i * lineH, lineH, '#687080');
    });
  }

  ctx.restore();
}

/**
 * Draws a weapon cutout (`contain` fit) over a lighter #2A2D35 frame with a
 * subtle radial center spotlight glow so black/dark weapons pop cleanly.
 */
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

  // Subtle radial center spotlight glow behind weapon cutouts
  const rad = ctx.createRadialGradient(
    x + w * 0.48,
    y + h * 0.52,
    8,
    x + w * 0.48,
    y + h * 0.52,
    w * 0.56,
  );
  rad.addColorStop(0, 'rgba(255, 255, 255, 0.16)');
  rad.addColorStop(0.55, 'rgba(255, 255, 255, 0.05)');
  rad.addColorStop(1, 'rgba(42, 45, 53, 0)');
  ctx.fillStyle = rad;
  ctx.fillRect(x, y, w, h);

  if (img && img.width > 0 && img.height > 0) {
    const padX = 20;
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
    setFont(ctx, 'semibold', 16);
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
  if (count <= 0) return { cols: 1, cardWidth: 571, rows: [] };

  let cols: number;
  let cardWidth: number;
  if (count === 1 || count === 2 || count === 4) {
    cols = 2;
    cardWidth = Math.floor((INNER_WIDTH - CARD_GAP) / 2); // 571px (<= 600px = 1/2 canvas)
  } else {
    cols = 3;
    cardWidth = Math.floor((INNER_WIDTH - CARD_GAP * 2) / 3); // 376px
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
  const safeH = Math.max(120, Math.ceil(logicalHeight));
  const canvas = createCanvas(CANVAS_WIDTH * DPI_SCALE, safeH * DPI_SCALE);
  const ctx = canvas.getContext('2d');
  ctx.scale(DPI_SCALE, DPI_SCALE);
  ctx.fillStyle = COLOR_BG;
  ctx.fillRect(0, 0, CANVAS_WIDTH, safeH);
  return { canvas, ctx };
}

// ── Shared Price Layout Helper ────────────────────────────────────────────────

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
    return { primaryText, primaryColor, strikeText: null, stacked: false, height: Math.round(primarySize * 1.22) };
  }

  setFont(ctx, 'bold', primarySize);
  const pW = ctx.measureText(primaryText).width;
  setFont(ctx, 'regular', strikeSize);
  const sW = ctx.measureText(strikeText).width;

  const stacked = pW + 12 + sW > maxWidth;
  const height = stacked
    ? Math.round(primarySize * 1.18) + 4 + Math.round(strikeSize * 1.2)
    : Math.round(primarySize * 1.22);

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
  setFont(ctx, 'regular', strikeSize);
  if (layout.stacked) {
    const sBaseline = topY + Math.round(primarySize * 1.18) + 4 + strikeSize;
    drawStrikethroughText(ctx, layout.strikeText, x, sBaseline, COLOR_TEXT_STRIKE, 1.8);
  } else {
    drawStrikethroughText(ctx, layout.strikeText, x + pW + 12, pBaseline - 1, COLOR_TEXT_STRIKE, 1.8);
  }
}

// ── Archetype 1: Store Vehicle Card Grid ──────────────────────────────────────

export async function renderStoreVehicleGrid(items: StoreVehicleCardData[]): Promise<Buffer> {
  ensureFontsRegistered();
  const grid = computeGrid(items.length);
  const isTwoCol = grid.cols === 2;
  // Flatter 16:9 banner keeps multi-row grids under Discord's height cap so all stacked embeds match width
  const imgH = Math.round((grid.cardWidth * 9) / 16);
  const padX = isTwoCol ? 18 : 15;
  const padYTop = 12;
  const padYBottom = 14;
  const innerW = grid.cardWidth - padX * 2;
  const metaSize = isTwoCol ? 14 : 13;
  const titleIdeal = isTwoCol ? 28 : 24;
  const titleMin = isTwoCol ? 20 : 18;
  const subSize = isTwoCol ? 16 : 15;
  const pricePrimarySize = isTwoCol ? 26 : 23;
  const priceStrikeSize = isTwoCol ? 19 : 17;

  const scratchCtx = createCanvas(10, 10).getContext('2d');

  const measured = items.map((item) => {
    const man = item.manufacturer?.trim() && !/^n\/a$/i.test(item.manufacturer.trim())
      ? item.manufacturer.trim().toUpperCase()
      : '';
    const cls = item.vehicleClass?.trim() && !/^n\/a$/i.test(item.vehicleClass.trim())
      ? item.vehicleClass.trim().toUpperCase()
      : '';
    const hasMeta = Boolean(man || cls);
    const title = layoutAutoShrinkTitle(scratchCtx, item.name, innerW, titleIdeal, titleMin);

    let subtitleLine = '';
    if (item.subtitle?.trim()) {
      setFont(scratchCtx, 'regular', subSize);
      subtitleLine = truncateText(scratchCtx, item.subtitle.trim(), innerW);
    }

    const priceLayout = measurePriceRow(scratchCtx, innerW, pricePrimarySize, priceStrikeSize, {
      originalPrice: item.originalPrice,
      salePrice: item.salePrice,
      isFree: item.isFree,
    });

    let bodyH = padYTop;
    if (hasMeta) bodyH += metaSize + 8;
    bodyH += title.lines.length * title.lineHeight;
    if (subtitleLine) bodyH += 4 + subSize + 4;
    if (priceLayout) bodyH += 8 + priceLayout.height;
    bodyH += padYBottom;

    return { hasMeta, manText: man, clsText: cls, title, subtitleLine, priceLayout, bodyHeight: bodyH };
  });

  const rowHeights = grid.rows.map((row) =>
    Math.max(...row.map((cell) => imgH + measured[cell.index].bodyHeight)),
  );
  const totalHeight =
    PAD_TOP +
    rowHeights.reduce((a, b) => a + b, 0) +
    Math.max(0, rowHeights.length - 1) * CARD_GAP +
    PAD_BOTTOM;

  const images = await prefetchImages(items.map((i) => i.imageUrl));
  const { canvas, ctx } = createHighDpiCanvas(totalHeight);

  let curY = PAD_TOP;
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

      // Top-right discount/free pills (only when provided)
      if (item.badges && item.badges.length > 0) {
        let badgeY = curY + 12;
        for (const badge of item.badges.slice(0, 2)) {
          const pillW = measurePillWidth(ctx, badge.label, 15, 12);
          drawPill(ctx, badge.label, badge.tone, x + w - pillW - 12, badgeY, 15, 30, 12, 8);
          badgeY += 36;
        }
      }

      let textY = curY + imgH + padYTop;
      const textX = x + padX;

      if (m.hasMeta) {
        setFont(ctx, 'semibold', metaSize);
        ctx.fillStyle = COLOR_TEXT_MUTED;
        const metaBaseline = textY + metaSize;
        let clsW = 0;
        if (m.clsText) {
          const clsFit = truncateText(ctx, m.clsText, m.manText ? innerW * 0.48 : innerW);
          clsW = ctx.measureText(clsFit).width;
          ctx.fillText(clsFit, textX + innerW - clsW, metaBaseline);
        }
        if (m.manText) {
          const manMaxW = clsW > 0 ? Math.max(80, innerW - clsW - 12) : innerW;
          ctx.fillText(truncateText(ctx, m.manText, manMaxW), textX, metaBaseline);
        }
        textY += metaSize + 8;
      }

      setFont(ctx, 'bold', m.title.fontSize);
      ctx.fillStyle = COLOR_TEXT_PRIMARY;
      for (const line of m.title.lines) {
        ctx.fillText(line, textX, textY + m.title.fontSize);
        textY += m.title.lineHeight;
      }

      if (m.subtitleLine) {
        textY += 4;
        setFont(ctx, 'regular', subSize);
        ctx.fillStyle = COLOR_TEXT_SUB;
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

export async function renderWeaponGrid(items: WeaponCardData[]): Promise<Buffer> {
  ensureFontsRegistered();
  const grid = computeGrid(items.length);
  const isTwoCol = grid.cols === 2;
  // Compact 16:9 frame keeps 3x3 (9-weapon) Gun Van under 860px tall for uniform Discord width
  const imgH = Math.round(((grid.cardWidth * 9) / 16) * (isTwoCol ? 0.72 : 0.78));
  const padX = isTwoCol ? 16 : 14;
  const padYTop = 10;
  const padYBottom = 12;
  const innerW = grid.cardWidth - padX * 2;
  const titleIdeal = isTwoCol ? 25 : 22;
  const titleMin = 16;
  const pricePrimarySize = isTwoCol ? 23 : 21;
  const priceStrikeSize = isTwoCol ? 18 : 16;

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
      setFont(scratchCtx, 'regular', 14);
      subtitleLine = truncateText(scratchCtx, item.subtitle.trim(), innerW);
    }

    let bodyH = padYTop + title.lines.length * title.lineHeight;
    if (subtitleLine) bodyH += 4 + 18;
    if (priceLayout) bodyH += 6 + priceLayout.height;
    bodyH += padYBottom;

    return { title, subtitleLine, priceLayout, bodyHeight: bodyH };
  });

  const rowHeights = grid.rows.map((row) =>
    Math.max(...row.map((cell) => imgH + measured[cell.index].bodyHeight)),
  );
  const totalHeight =
    PAD_TOP +
    rowHeights.reduce((a, b) => a + b, 0) +
    Math.max(0, rowHeights.length - 1) * CARD_GAP +
    PAD_BOTTOM;

  const images = await prefetchImages(items.map((i) => i.imageUrl));
  const { canvas, ctx } = createHighDpiCanvas(totalHeight);

  let curY = PAD_TOP;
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

      // Larger, crisper dual/stacked badges top-right (e.g. "30% OFF" + "GTA+ FREE")
      if (item.badges && item.badges.length > 0) {
        let badgeY = curY + 10;
        for (const badge of item.badges.slice(0, 2)) {
          const pillW = measurePillWidth(ctx, badge.label, 14, 11);
          drawPill(ctx, badge.label, badge.tone, x + w - pillW - 10, badgeY, 14, 28, 11, 7);
          badgeY += 34;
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
        setFont(ctx, 'regular', 14);
        ctx.fillStyle = COLOR_TEXT_SUB;
        ctx.fillText(m.subtitleLine, textX, textY + 14);
        textY += 18;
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

export async function renderRoleVehicleGrid(items: RoleVehicleCardData[]): Promise<Buffer> {
  ensureFontsRegistered();
  const grid = computeGrid(items.length);
  const isTwoCol = grid.cols === 2;
  const imgH = Math.round((grid.cardWidth * 9) / 16);
  const padX = isTwoCol ? 18 : 15;
  const padYTop = 12;
  const padYBottom = 14;
  const innerW = grid.cardWidth - padX * 2;
  const metaSize = isTwoCol ? 14 : 13;
  const titleIdeal = isTwoCol ? 27 : 24;
  const titleMin = 17;
  const subSize = isTwoCol ? 16 : 15;
  const noteSize = isTwoCol ? 16 : 15;
  const noteLineH = Math.round(noteSize * 1.32);
  const pricePrimarySize = isTwoCol ? 25 : 22;
  const priceStrikeSize = isTwoCol ? 19 : 17;

  const scratchCtx = createCanvas(10, 10).getContext('2d');

  const measured = items.map((item) => {
    const man = item.manufacturer?.trim() && !/^n\/a$/i.test(item.manufacturer.trim())
      ? item.manufacturer.trim().toUpperCase()
      : '';
    const cls = item.vehicleClass?.trim() && !/^n\/a$/i.test(item.vehicleClass.trim())
      ? item.vehicleClass.trim().toUpperCase()
      : '';
    const hasMeta = Boolean(man || cls);
    const title = layoutAutoShrinkTitle(scratchCtx, item.name, innerW, titleIdeal, titleMin);

    let subtitleLine = '';
    if (item.subtitle?.trim()) {
      setFont(scratchCtx, 'regular', subSize);
      subtitleLine = truncateText(scratchCtx, item.subtitle.trim(), innerW);
    }

    let noteLines: string[] = [];
    if (item.bottomNote?.trim()) {
      setFont(scratchCtx, 'semibold', noteSize);
      noteLines = wrapText(scratchCtx, item.bottomNote.trim(), innerW, 2);
    }

    const priceLayout =
      noteLines.length === 0
        ? measurePriceRow(scratchCtx, innerW, pricePrimarySize, priceStrikeSize, {
            originalPrice: item.originalPrice,
            salePrice: item.salePrice,
            isFree: item.isFree,
          })
        : null;

    let bodyH = padYTop;
    if (hasMeta) bodyH += metaSize + 8;
    bodyH += title.lines.length * title.lineHeight;
    if (subtitleLine) bodyH += 4 + subSize + 4;
    if (noteLines.length > 0) bodyH += 8 + noteLines.length * noteLineH;
    else if (priceLayout) bodyH += 8 + priceLayout.height;
    bodyH += padYBottom;

    return { hasMeta, manText: man, clsText: cls, title, subtitleLine, noteLines, priceLayout, bodyHeight: bodyH };
  });

  const rowHeights = grid.rows.map((row) =>
    Math.max(...row.map((cell) => imgH + measured[cell.index].bodyHeight)),
  );
  const totalHeight =
    PAD_TOP +
    rowHeights.reduce((a, b) => a + b, 0) +
    Math.max(0, rowHeights.length - 1) * CARD_GAP +
    PAD_BOTTOM;

  const images = await prefetchImages(items.map((i) => i.imageUrl));
  const { canvas, ctx } = createHighDpiCanvas(totalHeight);

  let curY = PAD_TOP;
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

      // Top-left role pill
      const roleLabel = item.roleLabel.toUpperCase();
      const rightReserve = item.rightBadges?.length ? 128 : 24;
      setFont(ctx, 'bold', 14);
      const fitRole = truncateText(ctx, roleLabel, w - rightReserve - 22);
      drawPill(ctx, fitRole, item.roleTone, x + 12, curY + 12, 14, 28, 11, 8);

      // Optional top-right badge(s) (e.g. CLAIMABLE, FREE, 30% OFF)
      if (item.rightBadges && item.rightBadges.length > 0) {
        let badgeY = curY + 12;
        for (const badge of item.rightBadges.slice(0, 2)) {
          const pillW = measurePillWidth(ctx, badge.label, 14, 11);
          drawPill(ctx, badge.label, badge.tone, x + w - pillW - 12, badgeY, 14, 28, 11, 8);
          badgeY += 34;
        }
      }

      let textY = curY + imgH + padYTop;
      const textX = x + padX;

      if (m.hasMeta) {
        setFont(ctx, 'semibold', metaSize);
        ctx.fillStyle = COLOR_TEXT_MUTED;
        const metaBaseline = textY + metaSize;
        let clsW = 0;
        if (m.clsText) {
          const clsFit = truncateText(ctx, m.clsText, m.manText ? innerW * 0.48 : innerW);
          clsW = ctx.measureText(clsFit).width;
          ctx.fillText(clsFit, textX + innerW - clsW, metaBaseline);
        }
        if (m.manText) {
          const manMaxW = clsW > 0 ? Math.max(80, innerW - clsW - 12) : innerW;
          ctx.fillText(truncateText(ctx, m.manText, manMaxW), textX, metaBaseline);
        }
        textY += metaSize + 8;
      }

      setFont(ctx, 'bold', m.title.fontSize);
      ctx.fillStyle = COLOR_TEXT_PRIMARY;
      for (const line of m.title.lines) {
        ctx.fillText(line, textX, textY + m.title.fontSize);
        textY += m.title.lineHeight;
      }

      if (m.subtitleLine) {
        textY += 4;
        setFont(ctx, 'regular', subSize);
        ctx.fillStyle = COLOR_TEXT_SUB;
        ctx.fillText(m.subtitleLine, textX, textY + subSize);
        textY += subSize + 4;
      }

      if (m.noteLines.length > 0) {
        const noteBlockH = m.noteLines.length * noteLineH;
        const noteStartY = Math.max(textY + 6, curY + rowH - padYBottom - noteBlockH);
        setFont(ctx, 'semibold', noteSize);
        ctx.fillStyle = '#E2E6EE';
        m.noteLines.forEach((line, i) => {
          ctx.fillText(line, textX, noteStartY + i * noteLineH + noteSize);
        });
      } else if (m.priceLayout) {
        const priceTopY = Math.max(textY + 6, curY + rowH - padYBottom - m.priceLayout.height);
        drawPriceRow(ctx, m.priceLayout, textX, priceTopY, pricePrimarySize, priceStrikeSize);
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

  // Subtle diagonal gloss bands for depth (never a flat grey box)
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
  const padX = isHero ? 20 : 16;
  const padBottom = isHero ? 16 : 14;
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

  // Deep smooth bottom dark gradient scrim for crisp foreground legibility
  const scrim = ctx.createLinearGradient(x, y + h * 0.18, x, y + h);
  scrim.addColorStop(0, 'rgba(14, 15, 19, 0.04)');
  scrim.addColorStop(0.46, 'rgba(14, 15, 19, 0.68)');
  scrim.addColorStop(0.76, 'rgba(14, 15, 19, 0.92)');
  scrim.addColorStop(1, 'rgba(14, 15, 19, 0.98)');
  ctx.fillStyle = scrim;
  ctx.fillRect(x, y, w, h);

  // Top-left multiplier badge
  const pillFont = isHero ? 15 : 14;
  const pillH = isHero ? 30 : 28;
  drawPill(ctx, card.multiplierLabel.toUpperCase(), tone, x + padX, y + 14, pillFont, pillH, 12, 8);

  // Measure payout row(s) anchored at bottom
  const boostSize = isHero ? 22 : 19;
  const strikeSize = isHero ? 17 : 15;
  const scopeSize = isHero ? 16 : 14;
  const p = card.payout;

  let payoutBlockH = 0;
  let payoutSingleLine = false;

  if (p.boostedText) {
    setFont(ctx, 'bold', boostSize);
    const bW = ctx.measureText(p.boostedText).width;
    let sW = 0;
    if (p.baseText) {
      setFont(ctx, 'regular', strikeSize);
      sW = ctx.measureText(p.baseText).width + 10;
    }
    setFont(ctx, 'regular', scopeSize);
    const scopeWithBullet = p.scopeText ? `  •  ${p.scopeText}` : '';
    const scW = scopeWithBullet ? ctx.measureText(scopeWithBullet).width : 0;

    payoutSingleLine = bW + sW + scW <= innerW;
    payoutBlockH = payoutSingleLine
      ? boostSize + 4
      : boostSize + 6 + scopeSize + 4;
  } else {
    setFont(ctx, 'semibold', scopeSize);
    const lines = wrapText(ctx, p.scopeText, innerW, 2);
    payoutBlockH = lines.length * (scopeSize + 5);
  }

  // Layout title above payout block
  const titleIdeal = isHero ? 27 : 22;
  const titleMin = isHero ? 19 : 16;
  const titleLayout = layoutAutoShrinkTitle(ctx, card.title, innerW, titleIdeal, titleMin);
  const titleBlockH = titleLayout.lines.length * titleLayout.lineHeight;
  const gapBetween = 8;

  let curY = y + h - padBottom - payoutBlockH - gapBetween - titleBlockH;

  // Draw Title
  setFont(ctx, 'bold', titleLayout.fontSize);
  ctx.fillStyle = COLOR_TEXT_PRIMARY;
  for (const line of titleLayout.lines) {
    ctx.fillText(line, x + padX, curY + titleLayout.fontSize);
    curY += titleLayout.lineHeight;
  }

  curY += gapBetween;

  // Draw Payout Row
  if (p.boostedText) {
    let px = x + padX;
    const pBaseY = curY + boostSize;
    setFont(ctx, 'bold', boostSize);
    ctx.fillStyle = COLOR_BOOST_GREEN;
    ctx.fillText(p.boostedText, px, pBaseY);
    px += ctx.measureText(p.boostedText).width;

    if (p.baseText) {
      px += 10;
      setFont(ctx, 'regular', strikeSize);
      const sw = drawStrikethroughText(ctx, p.baseText, px, pBaseY - 1, COLOR_TEXT_STRIKE, 1.7);
      px += sw;
    }

    if (p.scopeText) {
      setFont(ctx, 'regular', scopeSize);
      ctx.fillStyle = COLOR_TEXT_SUB;
      if (payoutSingleLine) {
        ctx.fillText(`  •  ${p.scopeText}`, px, pBaseY - 1);
      } else {
        const fitScope = truncateText(ctx, p.scopeText, innerW);
        ctx.fillText(fitScope, x + padX, curY + boostSize + 6 + scopeSize);
      }
    }
  } else {
    setFont(ctx, 'semibold', scopeSize);
    ctx.fillStyle = COLOR_TEXT_SUB;
    const lines = wrapText(ctx, p.scopeText, innerW, 2);
    lines.forEach((line, li) => {
      ctx.fillText(line, x + padX, curY + li * (scopeSize + 5) + scopeSize);
    });
  }

  ctx.restore();

  // Crisp outer card border
  drawRoundedRectPath(ctx, x, y, w, h, CARD_RADIUS);
  ctx.lineWidth = 1;
  ctx.strokeStyle = COLOR_CARD_BORDER;
  ctx.stroke();
}

export async function renderBonusesInfographic(data: BonusesPhotoData): Promise<Buffer> {
  ensureFontsRegistered();
  const scratchCtx = createCanvas(10, 10).getContext('2d');

  const urlsToFetch: Array<string | null | undefined> = [
    data.weeklyChallenge?.imageUrl,
    ...data.headlineBonuses.map((b) => b.imageUrl),
    ...data.standardBonuses.map((b) => b.imageUrl),
  ];
  const images = await prefetchImages(urlsToFetch);

  // Row 1: Weekly Challenge Banner
  let challengeH = 0;
  let chTitleLines: string[] = [];
  let chSubLine = '';
  let chPillW = 0;
  if (data.weeklyChallenge && data.weeklyChallenge.title.trim()) {
    if (data.weeklyChallenge.rewardPill) {
      chPillW = measurePillWidth(scratchCtx, data.weeklyChallenge.rewardPill, 18, 18);
    }
    const textMaxW = INNER_WIDTH - 48 - (chPillW ? chPillW + 28 : 0);
    setFont(scratchCtx, 'bold', 23);
    chTitleLines = wrapText(scratchCtx, data.weeklyChallenge.title.trim(), textMaxW, 2);
    if (data.weeklyChallenge.subtext?.trim()) {
      setFont(scratchCtx, 'regular', 15);
      chSubLine = truncateText(scratchCtx, data.weeklyChallenge.subtext.trim(), textMaxW);
    }
    challengeH = Math.max(
      128,
      18 + 28 + 12 + chTitleLines.length * 29 + (chSubLine ? 6 + 20 : 0) + 18,
    );
  }

  // Row 2: Headline Multipliers (4X / 3X / 5X)
  const headlineGrid = computeGrid(data.headlineBonuses.length);
  const heroCardH = headlineGrid.cols === 2 ? 256 : 226;

  // Rows 3+: Standard Multipliers (2X)
  const standardGrid = computeGrid(data.standardBonuses.length);
  const stdCardH = standardGrid.cols === 2 ? 236 : 212;

  // Optional compact Rewards & Unlocks footer strip
  const rewards = (data.rewardsAndUnlocks ?? []).filter(Boolean).slice(0, 5);
  let rewardsH = 0;
  let rewardLines: Array<{ lines: string[]; height: number }> = [];
  if (rewards.length > 0) {
    setFont(scratchCtx, 'regular', 15);
    rewardLines = rewards.map((r) => {
      const lines = wrapText(scratchCtx, r, INNER_WIDTH - 56, 2);
      return { lines, height: lines.length * 21 + 6 };
    });
    rewardsH = 16 + 26 + 10 + rewardLines.reduce((s, r) => s + r.height, 0) + 14;
  }

  const sectionHeights: number[] = [];
  if (challengeH > 0) sectionHeights.push(challengeH);
  for (let r = 0; r < headlineGrid.rows.length; r++) sectionHeights.push(heroCardH);
  for (let r = 0; r < standardGrid.rows.length; r++) sectionHeights.push(stdCardH);
  if (rewardsH > 0) sectionHeights.push(rewardsH);

  const totalHeight =
    PAD_TOP +
    sectionHeights.reduce((a, b) => a + b, 0) +
    Math.max(0, sectionHeights.length - 1) * CARD_GAP +
    PAD_BOTTOM;

  const { canvas, ctx } = createHighDpiCanvas(totalHeight);
  let curY = PAD_TOP;

  // Draw Row 1: Weekly Challenge Banner
  if (challengeH > 0 && data.weeklyChallenge) {
    const ch = data.weeklyChallenge;
    ctx.save();
    drawRoundedRectPath(ctx, PAD_SIDE, curY, INNER_WIDTH, challengeH, CARD_RADIUS);
    ctx.clip();

    ctx.fillStyle = '#1E1D1A';
    ctx.fillRect(PAD_SIDE, curY, INNER_WIDTH, challengeH);

    // Right-faded artwork blended cleanly into left-to-right dark scrim
    const art = ch.imageUrl ? (images.get(ch.imageUrl) ?? null) : null;
    if (art && art.width > 0 && art.height > 0) {
      const artW = Math.round(INNER_WIDTH * 0.56);
      const artX = PAD_SIDE + INNER_WIDTH - artW;
      const scale = Math.max(artW / art.width, challengeH / art.height);
      const dw = art.width * scale;
      const dh = art.height * scale;
      ctx.drawImage(art, artX + (artW - dw) / 2, curY + (challengeH - dh) / 2, dw, dh);

      const scrim = ctx.createLinearGradient(PAD_SIDE + INNER_WIDTH * 0.35, curY, PAD_SIDE + INNER_WIDTH, curY);
      scrim.addColorStop(0, 'rgba(30, 29, 26, 1)');
      scrim.addColorStop(0.45, 'rgba(30, 29, 26, 0.84)');
      scrim.addColorStop(1, 'rgba(30, 29, 26, 0.36)');
      ctx.fillStyle = scrim;
      ctx.fillRect(PAD_SIDE, curY, INNER_WIDTH, challengeH);
    } else {
      const glow = ctx.createLinearGradient(PAD_SIDE, curY, PAD_SIDE + INNER_WIDTH, curY);
      glow.addColorStop(0, '#262219');
      glow.addColorStop(1, '#1D1E22');
      ctx.fillStyle = glow;
      ctx.fillRect(PAD_SIDE, curY, INNER_WIDTH, challengeH);
    }

    // Gold left accent bar
    ctx.fillStyle = '#F5B82E';
    ctx.fillRect(PAD_SIDE, curY, 6, challengeH);
    ctx.restore();

    // Gold border
    drawRoundedRectPath(ctx, PAD_SIDE, curY, INNER_WIDTH, challengeH, CARD_RADIUS);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#C99624';
    ctx.stroke();

    // Top-left gold pill
    drawPill(ctx, 'WEEKLY CHALLENGE', 'gold', PAD_SIDE + 22, curY + 18, 13, 26, 12, 7);

    // Objective title + subtext
    let ty = curY + 54;
    setFont(ctx, 'bold', 23);
    ctx.fillStyle = COLOR_TEXT_PRIMARY;
    for (const line of chTitleLines) {
      ctx.fillText(line, PAD_SIDE + 22, ty + 22);
      ty += 29;
    }
    if (chSubLine) {
      setFont(ctx, 'regular', 15);
      ctx.fillStyle = COLOR_TEXT_SUB;
      ctx.fillText(chSubLine, PAD_SIDE + 22, ty + 18);
    }

    // Right gold reward pill
    if (ch.rewardPill) {
      const pillH = 42;
      const pillX = PAD_SIDE + INNER_WIDTH - chPillW - 22;
      const pillY = curY + Math.round((challengeH - pillH) / 2);
      drawPill(ctx, ch.rewardPill, 'gold', pillX, pillY, 18, pillH, 18, 10);
    }

    curY += challengeH + CARD_GAP;
  }

  // Draw Row 2: Headline Multipliers (4X / 3X)
  for (const row of headlineGrid.rows) {
    for (const cell of row) {
      const card = data.headlineBonuses[cell.index];
      const img = card.imageUrl ? (images.get(card.imageUrl) ?? null) : null;
      drawBonusPhotoCard(ctx, card, img, cell.x, curY, cell.width, heroCardH, true);
    }
    curY += heroCardH + CARD_GAP;
  }

  // Draw Rows 3+: Standard Multipliers (2X)
  for (const row of standardGrid.rows) {
    for (const cell of row) {
      const card = data.standardBonuses[cell.index];
      const img = card.imageUrl ? (images.get(card.imageUrl) ?? null) : null;
      drawBonusPhotoCard(ctx, card, img, cell.x, curY, cell.width, stdCardH, false);
    }
    curY += stdCardH + CARD_GAP;
  }

  // Draw optional Rewards & Unlocks strip
  if (rewardsH > 0) {
    drawCardShell(ctx, PAD_SIDE, curY, INNER_WIDTH, rewardsH);
    const rx = PAD_SIDE + 20;
    let ry = curY + 16;
    drawPill(ctx, 'REWARDS & UNLOCKS', 'cyan', rx, ry, 13, 26, 11, 7);
    ry += 26 + 12;

    setFont(ctx, 'regular', 15);
    for (const item of rewardLines) {
      ctx.fillStyle = '#22D3EE';
      ctx.beginPath();
      ctx.arc(rx + 6, ry + 11, 3.5, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#ECEFF4';
      item.lines.forEach((line, li) => {
        ctx.fillText(line, rx + 20, ry + li * 21 + 15);
      });
      ry += item.height;
    }
  }

  return canvas.encode('webp', WEBP_QUALITY);
}

// ── Archetype 4B: Rotating Content & Weekly Trials Infographic ────────────────

export async function renderRotatingTrialsInfographic(
  data: RotatingTrialsInfographicData,
): Promise<Buffer> {
  ensureFontsRegistered();
  const scratchCtx = createCanvas(10, 10).getContext('2d');

  const highlights = data.highlights.slice(0, 2);
  const trials = data.trials.slice(0, 3);
  const images = await prefetchImages(highlights.map((h) => h.imageUrl));

  // Measure Top Band (FIB Priority File + Heist Primary Targets with stacked chips)
  const hCardW =
    highlights.length === 2
      ? Math.floor((INNER_WIDTH - CARD_GAP) / 2)
      : INNER_WIDTH;

  let topBandH = 0;
  if (highlights.length > 0) {
    const heights = highlights.map((hl) => {
      const hasImg = Boolean(hl.imageUrl && images.get(hl.imageUrl));
      let h = 18 + 28 + 14;
      if (hl.items && hl.items.length > 1) {
        h += 28 + 10 + hl.items.length * 36 + 14;
      } else {
        h += 32 + (hl.subtitle ? 8 + 40 : 0) + 18;
      }
      return Math.max(hasImg ? 168 : 136, h);
    });
    topBandH = Math.max(...heights);
  }

  // Measure Bottom Band (3x1 Trials Row)
  const trialCols = Math.max(1, trials.length);
  const trialCardW =
    trials.length === 3
      ? Math.floor((INNER_WIDTH - CARD_GAP * 2) / 3)
      : Math.floor((INNER_WIDTH - CARD_GAP) / 2);

  const measuredTrials = trials.map((t) => {
    const innerW = trialCardW - 36;
    const title = layoutAutoShrinkTitle(scratchCtx, t.name, innerW, 24, 17);
    let subLine = '';
    if (t.restriction?.trim()) {
      setFont(scratchCtx, 'regular', 16);
      subLine = truncateText(scratchCtx, t.restriction.trim(), innerW);
    }
    const h =
      22 +
      28 +
      14 +
      title.lines.length * title.lineHeight +
      (subLine ? 8 + 20 : 0) +
      (t.payoutHint ? 14 + 22 : 0) +
      18;
    return { title, subLine, h };
  });

  const bottomBandH = trials.length > 0 ? Math.max(154, ...measuredTrials.map((m) => m.h)) : 0;

  const totalHeight =
    PAD_TOP +
    topBandH +
    (topBandH > 0 && bottomBandH > 0 ? CARD_GAP : 0) +
    bottomBandH +
    PAD_BOTTOM;

  const { canvas, ctx } = createHighDpiCanvas(totalHeight);
  let curY = PAD_TOP;

  // Draw Top Band
  if (highlights.length > 0) {
    highlights.forEach((hl, i) => {
      const x = PAD_SIDE + i * (hCardW + CARD_GAP);
      drawCardShell(ctx, x, curY, hCardW, topBandH);

      const accentColor = BADGE_PALETTE[hl.tagTone].bg;
      ctx.save();
      drawRoundedRectPath(ctx, x, curY, hCardW, topBandH, CARD_RADIUS);
      ctx.clip();
      ctx.fillStyle = accentColor;
      ctx.fillRect(x, curY, 6, topBandH);
      ctx.restore();

      const img = hl.imageUrl ? (images.get(hl.imageUrl) ?? null) : null;
      const textStartX = x + 22;
      let textMaxW = hCardW - 44;

      if (img && (!hl.items || hl.items.length <= 1)) {
        const thumbH = Math.min(topBandH - 28, 136);
        const thumbW = Math.round(thumbH * (16 / 9));
        const thumbX = x + hCardW - thumbW - 14;
        const thumbY = curY + Math.round((topBandH - thumbH) / 2);
        drawCoverImageFrame(ctx, img, thumbX, thumbY, thumbW, thumbH, hl.title, [10, 10, 10, 10]);
        textMaxW = thumbX - textStartX - 16;
      }

      drawPill(ctx, hl.tag.toUpperCase(), hl.tagTone, textStartX, curY + 18, 13, 28, 11, 7);

      let ty = curY + 56;
      const titleLayout = layoutAutoShrinkTitle(scratchCtx, hl.title, textMaxW, 25, 18);
      setFont(ctx, 'bold', titleLayout.fontSize);
      ctx.fillStyle = COLOR_TEXT_PRIMARY;
      for (const line of titleLayout.lines) {
        ctx.fillText(line, textStartX, ty + titleLayout.fontSize);
        ty += titleLayout.lineHeight;
      }

      if (hl.items && hl.items.length > 1) {
        // Render multi-target heist names as clean stacked chips
        ty += 8;
        const chipW = textMaxW;
        const chipH = 30;
        for (const target of hl.items) {
          drawRoundedRectPath(ctx, textStartX, ty, chipW, chipH, 8);
          ctx.fillStyle = COLOR_CHIP_BG;
          ctx.fill();
          ctx.lineWidth = 1;
          ctx.strokeStyle = COLOR_CHIP_BORDER;
          ctx.stroke();

          ctx.fillStyle = accentColor;
          ctx.beginPath();
          ctx.arc(textStartX + 13, ty + chipH / 2, 3.5, 0, Math.PI * 2);
          ctx.fill();

          setFont(ctx, 'semibold', 15);
          ctx.fillStyle = '#F3F4F6';
          ctx.fillText(truncateText(ctx, target, chipW - 34), textStartX + 26, ty + 20);
          ty += chipH + 6;
        }
      } else if (hl.subtitle?.trim()) {
        setFont(ctx, 'regular', 16);
        ctx.fillStyle = COLOR_TEXT_SUB;
        const subLines = wrapText(ctx, hl.subtitle.trim(), textMaxW, 2);
        subLines.forEach((sl, si) => {
          ctx.fillText(sl, textStartX, ty + 8 + si * 22 + 15);
        });
      }
    });

    curY += topBandH + CARD_GAP;
  }

  // Draw Bottom Band (3x1 Trials Row)
  if (trials.length > 0) {
    const rowTotalW = trialCols * trialCardW + (trialCols - 1) * CARD_GAP;
    const startX = Math.round((CANVAS_WIDTH - rowTotalW) / 2);

    trials.forEach((trial, i) => {
      const m = measuredTrials[i];
      const x = startX + i * (trialCardW + CARD_GAP);
      drawCardShell(ctx, x, curY, trialCardW, bottomBandH);

      const accentColor = BADGE_PALETTE[trial.tone].bg;
      ctx.save();
      drawRoundedRectPath(ctx, x, curY, trialCardW, bottomBandH, CARD_RADIUS);
      ctx.clip();
      ctx.fillStyle = accentColor;
      ctx.fillRect(x, curY, trialCardW, 5);
      ctx.restore();

      const tx = x + 18;
      drawPill(ctx, trial.category.toUpperCase(), trial.tone, tx, curY + 18, 13, 28, 11, 7);

      let ty = curY + 60;
      setFont(ctx, 'bold', m.title.fontSize);
      ctx.fillStyle = COLOR_TEXT_PRIMARY;
      for (const line of m.title.lines) {
        ctx.fillText(line, tx, ty + m.title.fontSize);
        ty += m.title.lineHeight;
      }

      if (m.subLine) {
        setFont(ctx, 'regular', 16);
        ctx.fillStyle = COLOR_TEXT_SUB;
        ctx.fillText(m.subLine, tx, ty + 20);
      }

      if (trial.payoutHint) {
        setFont(ctx, 'bold', 17);
        ctx.fillStyle = COLOR_BOOST_GREEN;
        ctx.fillText(trial.payoutHint, tx, curY + bottomBandH - 18);
      }
    });
  }

  return canvas.encode('webp', WEBP_QUALITY);
}
