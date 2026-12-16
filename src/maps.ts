import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { createCanvas, loadImage, type Image } from '@napi-rs/canvas';
import { normalizeKey } from './prices';

export type TrialKind = 'premium_race' | 'hsw_time_trial' | 'time_trial';

export interface TrialCoordEntry {
  name: string;
  type: TrialKind;
  start: [number, number];
  finish?: [number, number];
  location?: string;
}

const DEFAULT_TILE_URL_TEMPLATE =
  'https://raw.githubusercontent.com/CreepPork/GTAV-Maps/master/road/{z}-{x}_{y}.png';
const TILE_ZOOM = 4;
const TILE_GRID = 6; // z=4 has 6x6 tiles (0..5) covering 1375x1375 opaque map pixels
const TILE_SIZE = 256;
const TILE_FETCH_TIMEOUT_MS = 10000;

const CACHE_DIR = join(process.cwd(), '.cache', 'gtav_maps');
const TILES_CACHE_DIR = join(CACHE_DIR, 'tiles');
const STITCHED_DARK_CACHE_PATH = join(CACHE_DIR, `gtav_dark_z${TILE_ZOOM}.webp`);
const FALLBACK_DARK_MAP_PATH = join(process.cwd(), 'assets', 'maps', 'gtav_dark_fallback.webp');
const COORDS_PATH = join(process.cwd(), 'assets', 'maps', 'trials_coords.json');

let coordsCache: Record<string, TrialCoordEntry> | null = null;
let darkMapImagePromise: Promise<Image | null> | null = null;
const blipCache = new Map<string, Image | null>();

export function loadTrialCoords(): Record<string, TrialCoordEntry> {
  if (coordsCache) return coordsCache;
  try {
    if (existsSync(COORDS_PATH)) {
      const raw = JSON.parse(readFileSync(COORDS_PATH, 'utf-8')) as Record<string, unknown>;
      const out: Record<string, TrialCoordEntry> = {};
      for (const [k, v] of Object.entries(raw)) {
        if (k.startsWith('_') || !v || typeof v !== 'object') continue;
        const entry = v as Partial<TrialCoordEntry>;
        if (Array.isArray(entry.start) && entry.start.length === 2) {
          out[normalizeKey(k)] = {
            name: entry.name ?? k,
            type: entry.type ?? 'time_trial',
            start: [Number(entry.start[0]), Number(entry.start[1])],
            ...(Array.isArray(entry.finish) && entry.finish.length === 2
              ? { finish: [Number(entry.finish[0]), Number(entry.finish[1])] as [number, number] }
              : {}),
            ...(entry.location ? { location: entry.location } : {}),
          };
        }
      }
      coordsCache = out;
      return coordsCache;
    }
  } catch (err) {
    console.warn(`  [maps] WARN: failed to parse trials_coords.json: ${(err as Error).message}`);
  }
  coordsCache = {};
  return coordsCache;
}

export function lookupTrialCoord(trialName: string): TrialCoordEntry | null {
  const key = normalizeKey(trialName);
  if (!key) return null;
  const db = loadTrialCoords();
  if (db[key]) return db[key];

  // Partial containment match for minor naming variations
  let best: { entry: TrialCoordEntry; score: number } | null = null;
  for (const [k, entry] of Object.entries(db)) {
    if (k.length < 4) continue;
    if (key.includes(k) || k.includes(key)) {
      const score = Math.min(key.length, k.length);
      if (!best || score > best.score) best = { entry, score };
    }
  }
  return best?.entry ?? null;
}

/**
 * Deterministic pixel filter converting CreepPork/GTAV-Maps road tiles into a
 * clean dark-mode tactical road/terrain map (#12151B–#181C23 background,
 * crisp light/mid-grey roads & coastlines, no bright white or tan glare).
 */
export function applyDarkMapFilter(d: Uint8ClampedArray): void {
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i];
    const g = d[i + 1];
    const b = d[i + 2];
    const a = d[i + 3];

    if (a < 20) {
      d[i] = 18;
      d[i + 1] = 21;
      d[i + 2] = 27;
      d[i + 3] = 255;
      continue;
    }

    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    const isWater = (b - r > 22 && b > 95) || (b - g > 18 && b > 110);

    if (isWater) {
      // Deep #12151B ocean with subtle coastal shallow-water contour
      const shallow = Math.max(0, Math.min(1, (lum - 75) / 140));
      d[i] = Math.round(18 + shallow * 10);
      d[i + 1] = Math.round(21 + shallow * 13);
      d[i + 2] = Math.round(27 + shallow * 18);
      d[i + 3] = 255;
    } else if (lum < 140) {
      // Road / highway / runway strokes: darker source line -> crisper light/mid-grey road
      const strength = Math.max(0, Math.min(1, (140 - lum) / 120));
      d[i] = Math.round(34 + strength * 138);
      d[i + 1] = Math.round(39 + strength * 145);
      d[i + 2] = Math.round(48 + strength * 155);
      d[i + 3] = 255;
    } else {
      // Terrain & urban blocks
      const isUrban = Math.abs(r - g) < 12 && Math.abs(g - b) < 12 && lum > 165;
      if (isUrban) {
        d[i] = 35;
        d[i + 1] = 40;
        d[i + 2] = 50;
        d[i + 3] = 255;
      } else {
        const t = Math.max(0, Math.min(1, (lum - 140) / 80));
        d[i] = Math.round(26 + t * 7);
        d[i + 1] = Math.round(30 + t * 8);
        d[i + 2] = Math.round(38 + t * 9);
        d[i + 3] = 255;
      }
    }
  }
}

/**
 * Maps GTA V world coordinates [x, y] to pixel coordinates on the opaque
 * CreepPork/GTAV-Maps stitched canvas (standard Leaflet CRS transformation).
 */
export function worldToMapPixel(
  wx: number,
  wy: number,
  mapW: number,
  mapH: number,
): { px: number; py: number } {
  return {
    px: (0.02072 * wx + 117.3) * (mapW / 256),
    py: (-0.0205 * wy + 172.8) * (mapH / 256),
  };
}

async function fetchTileCached(z: number, x: number, y: number): Promise<Image | null> {
  const tileFilename = `${z}-${x}_${y}.png`;
  const localPath = join(TILES_CACHE_DIR, tileFilename);

  if (existsSync(localPath)) {
    try {
      return await loadImage(readFileSync(localPath));
    } catch {
      /* re-fetch if corrupted */
    }
  }

  const template = process.env.GTAV_MAP_TILE_URL?.trim() || DEFAULT_TILE_URL_TEMPLATE;
  const url = template
    .replace('{z}', String(z))
    .replace('{x}', String(x))
    .replace('{y}', String(y));

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TILE_FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { 'User-Agent': 'GTAOWeeklyBot/1.0' },
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 100) return null;
    mkdirSync(TILES_CACHE_DIR, { recursive: true });
    writeFileSync(localPath, buf);
    return await loadImage(buf);
  } catch {
    clearTimeout(timer);
    return null;
  }
}

async function buildOrLoadDarkMap(): Promise<Image | null> {
  // 1. Fast path: already stitched & darkened in local cache
  if (existsSync(STITCHED_DARK_CACHE_PATH)) {
    try {
      return await loadImage(readFileSync(STITCHED_DARK_CACHE_PATH));
    } catch {
      /* rebuild if corrupted */
    }
  }

  // 2. Fetch real GTA V map tiles (with per-tile disk cache) and stitch + darken
  try {
    const coords: Array<{ x: number; y: number }> = [];
    for (let x = 0; x < TILE_GRID; x++) {
      for (let y = 0; y < TILE_GRID; y++) {
        coords.push({ x, y });
      }
    }

    const tiles: Array<{ x: number; y: number; img: Image }> = [];
    let cursor = 0;
    const worker = async (): Promise<void> => {
      while (cursor < coords.length) {
        const idx = cursor++;
        const { x, y } = coords[idx];
        const img = await fetchTileCached(TILE_ZOOM, x, y);
        if (img) tiles.push({ x, y, img });
      }
    };
    await Promise.all(Array.from({ length: 8 }, () => worker()));

    if (tiles.length >= TILE_GRID * TILE_GRID * 0.75) {
      const fullSize = TILE_GRID * TILE_SIZE;
      const scratch = createCanvas(fullSize, fullSize);
      const sctx = scratch.getContext('2d');
      for (const t of tiles) {
        sctx.drawImage(t.img, t.x * TILE_SIZE, t.y * TILE_SIZE);
      }

      const imgData = sctx.getImageData(0, 0, fullSize, fullSize);
      const d = imgData.data;

      // Measure opaque bounds before applying dark filter (trim empty bottom/right tile margin)
      let maxOpaqueX = 0;
      let maxOpaqueY = 0;
      for (let y = 0; y < fullSize; y += 2) {
        for (let x = 0; x < fullSize; x += 2) {
          if (d[(y * fullSize + x) * 4 + 3] > 20) {
            if (x > maxOpaqueX) maxOpaqueX = x;
            if (y > maxOpaqueY) maxOpaqueY = y;
          }
        }
      }

      applyDarkMapFilter(d);
      sctx.putImageData(imgData, 0, 0);

      const mapW = Math.max(256, maxOpaqueX + 1);
      const mapH = Math.max(256, maxOpaqueY + 1);
      const trimmed = createCanvas(mapW, mapH);
      trimmed.getContext('2d').drawImage(scratch, 0, 0, mapW, mapH, 0, 0, mapW, mapH);

      const webpBuf = await trimmed.encode('webp', 88);
      mkdirSync(CACHE_DIR, { recursive: true });
      writeFileSync(STITCHED_DARK_CACHE_PATH, webpBuf);
      console.log(`  [maps] cached darkened GTA V map (${mapW}x${mapH}, ${(webpBuf.length / 1024).toFixed(1)} KB)`);
      return await loadImage(webpBuf);
    }
  } catch (err) {
    console.warn(`  [maps] WARN: remote tile fetch failed: ${(err as Error).message}`);
  }

  // 3. Offline fallback: bundled darkened GTA V overview map
  if (existsSync(FALLBACK_DARK_MAP_PATH)) {
    try {
      return await loadImage(readFileSync(FALLBACK_DARK_MAP_PATH));
    } catch {
      /* ignore */
    }
  }

  return null;
}

export async function getDarkGTAVMap(): Promise<Image | null> {
  if (!darkMapImagePromise) {
    darkMapImagePromise = buildOrLoadDarkMap();
  }
  return darkMapImagePromise;
}

async function loadBlipImage(kind: TrialKind): Promise<Image | null> {
  const filename =
    kind === 'premium_race'
      ? 'blip_premium_race.png'
      : kind === 'hsw_time_trial'
        ? 'blip_hsw_trial.png'
        : 'blip_time_trial.png';

  if (blipCache.has(filename)) return blipCache.get(filename) ?? null;
  const fullPath = join(process.cwd(), 'assets', 'maps', filename);
  if (!existsSync(fullPath)) {
    blipCache.set(filename, null);
    return null;
  }
  try {
    const img = await loadImage(readFileSync(fullPath));
    blipCache.set(filename, img);
    return img;
  } catch {
    blipCache.set(filename, null);
    return null;
  }
}

function drawCheckeredFinishMarker(
  ctx: ReturnType<ReturnType<typeof createCanvas>['getContext']>,
  cx: number,
  cy: number,
  radius: number,
): void {
  ctx.save();
  // Subtle glow ring
  const glow = ctx.createRadialGradient(cx, cy, radius * 0.4, cx, cy, radius * 2.1);
  glow.addColorStop(0, 'rgba(168, 85, 247, 0.55)');
  glow.addColorStop(1, 'rgba(168, 85, 247, 0)');
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(cx, cy, radius * 2.1, 0, Math.PI * 2);
  ctx.fill();

  // Dark outer ring + white border
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.fillStyle = '#111214';
  ctx.fill();
  ctx.lineWidth = Math.max(2, radius * 0.16);
  ctx.strokeStyle = '#FFFFFF';
  ctx.stroke();

  // Clipped checkered interior
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, radius - 1.5, 0, Math.PI * 2);
  ctx.clip();
  const cell = Math.max(4, Math.round(radius * 0.5));
  const startX = Math.floor(cx - radius);
  const startY = Math.floor(cy - radius);
  for (let row = 0; row * cell < radius * 2 + cell; row++) {
    for (let col = 0; col * cell < radius * 2 + cell; col++) {
      ctx.fillStyle = (row + col) % 2 === 0 ? '#FFFFFF' : '#18191C';
      ctx.fillRect(startX + col * cell, startY + row * cell, cell, cell);
    }
  }
  ctx.restore();
  ctx.restore();
}

function drawBlipWithGlow(
  ctx: ReturnType<ReturnType<typeof createCanvas>['getContext']>,
  blip: Image | null,
  cx: number,
  cy: number,
  blipSize: number,
  glowColor: string,
  fallbackColor: string,
): void {
  ctx.save();
  const glowR = blipSize * 0.95;
  const glow = ctx.createRadialGradient(cx, cy, blipSize * 0.15, cx, cy, glowR);
  glow.addColorStop(0, glowColor);
  glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(cx, cy, glowR, 0, Math.PI * 2);
  ctx.fill();

  // Crisp dark backing halo so the blip pops against bright roads
  ctx.beginPath();
  ctx.arc(cx, cy, blipSize * 0.52, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(18, 21, 27, 0.82)';
  ctx.fill();
  ctx.lineWidth = Math.max(2, blipSize * 0.06);
  ctx.strokeStyle = fallbackColor;
  ctx.stroke();

  if (blip && blip.width > 0 && blip.height > 0) {
    const scale = Math.min((blipSize * 0.88) / blip.width, (blipSize * 0.88) / blip.height);
    const dw = blip.width * scale;
    const dh = blip.height * scale;
    ctx.drawImage(blip, cx - dw / 2, cy - dh / 2, dw, dh);
  } else {
    ctx.beginPath();
    ctx.arc(cx, cy, blipSize * 0.34, 0, Math.PI * 2);
    ctx.fillStyle = fallbackColor;
    ctx.fill();
  }
  ctx.restore();
}

/**
 * Renders a crisp dark-mode real GTA V map crop with pinned GTA Online blip(s)
 * and optional dashed purple route line for point-to-point HSW Time Trials.
 */
export async function renderTrialMapCrop(opts: {
  trialKind: TrialKind;
  coord: TrialCoordEntry | null;
  width: number;
  height: number;
}): Promise<Image | null> {
  const { trialKind, coord, width, height } = opts;
  const darkMap = await getDarkGTAVMap();
  if (!darkMap || darkMap.width <= 0 || darkMap.height <= 0) return null;

  const mapW = darkMap.width;
  const mapH = darkMap.height;
  const aspect = width / height;

  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#12151B';
  ctx.fillRect(0, 0, width, height);

  const blip = await loadBlipImage(trialKind);
  const glowColor =
    trialKind === 'premium_race'
      ? 'rgba(245, 184, 46, 0.55)'
      : trialKind === 'hsw_time_trial'
        ? 'rgba(145, 70, 255, 0.55)'
        : 'rgba(59, 130, 246, 0.55)';
  const ringColor =
    trialKind === 'premium_race'
      ? '#F5B82E'
      : trialKind === 'hsw_time_trial'
        ? '#A855F7'
        : '#3B82F6';

  const blipSize = Math.round(Math.min(width, height) * 0.24);

  if (!coord) {
    // Fallback: dark full-map overview crop centered on San Andreas island with blip centered
    const cropW = mapW * 0.88;
    const cropH = cropW / aspect;
    const sx = Math.max(0, Math.min(mapW - cropW, (mapW - cropW) / 2));
    const sy = Math.max(0, Math.min(mapH - cropH, mapH * 0.48 - cropH / 2));
    ctx.drawImage(darkMap, sx, sy, cropW, cropH, 0, 0, width, height);

    drawBlipWithGlow(ctx, blip, width / 2, height / 2, blipSize, glowColor, ringColor);
    return await loadImage(await canvas.encode('png'));
  }

  const startPx = worldToMapPixel(coord.start[0], coord.start[1], mapW, mapH);

  if (coord.finish) {
    // Point-to-point route (e.g., HSW Time Trial): frame both start & finish with generous padding
    const finishPx = worldToMapPixel(coord.finish[0], coord.finish[1], mapW, mapH);
    const dx = Math.abs(finishPx.px - startPx.px);
    const dy = Math.abs(finishPx.py - startPx.py);
    const midX = (startPx.px + finishPx.px) / 2;
    const midY = (startPx.py + finishPx.py) / 2;

    const paddedW = Math.max(dx * 1.55, mapW * 0.34);
    const paddedH = Math.max(dy * 1.65, paddedW / aspect);
    let cropW = Math.max(paddedW, paddedH * aspect);
    let cropH = cropW / aspect;

    if (cropW > mapW) {
      cropW = mapW;
      cropH = cropW / aspect;
    }
    if (cropH > mapH) {
      cropH = mapH;
      cropW = cropH * aspect;
    }

    const sx = Math.max(0, Math.min(mapW - cropW, midX - cropW / 2));
    const sy = Math.max(0, Math.min(mapH - cropH, midY - cropH / 2));
    ctx.drawImage(darkMap, sx, sy, cropW, cropH, 0, 0, width, height);

    const toCanvas = (pt: { px: number; py: number }) => ({
      x: ((pt.px - sx) / cropW) * width,
      y: ((pt.py - sy) / cropH) * height,
    });
    const sPt = toCanvas(startPx);
    const fPt = toCanvas(finishPx);

    // Subtle dark backing stroke + crisp dashed purple route line
    ctx.save();
    ctx.lineCap = 'round';
    ctx.setLineDash([Math.round(width * 0.028), Math.round(width * 0.018)]);
    ctx.strokeStyle = 'rgba(18, 21, 27, 0.85)';
    ctx.lineWidth = Math.max(6, Math.round(width * 0.014));
    ctx.beginPath();
    ctx.moveTo(sPt.x, sPt.y);
    ctx.lineTo(fPt.x, fPt.y);
    ctx.stroke();

    ctx.strokeStyle = '#A855F7';
    ctx.lineWidth = Math.max(3, Math.round(width * 0.008));
    ctx.beginPath();
    ctx.moveTo(sPt.x, sPt.y);
    ctx.lineTo(fPt.x, fPt.y);
    ctx.stroke();
    ctx.restore();

    drawCheckeredFinishMarker(ctx, fPt.x, fPt.y, Math.round(blipSize * 0.34));
    drawBlipWithGlow(ctx, blip, sPt.x, sPt.y, Math.round(blipSize * 0.92), glowColor, ringColor);
  } else {
    // Single-point trial or race: crisp zoomed 16:9 crop centered on start
    const cropW = mapW * 0.28;
    const cropH = cropW / aspect;
    const sx = Math.max(0, Math.min(mapW - cropW, startPx.px - cropW / 2));
    const sy = Math.max(0, Math.min(mapH - cropH, startPx.py - cropH / 2));
    ctx.drawImage(darkMap, sx, sy, cropW, cropH, 0, 0, width, height);

    const cx = ((startPx.px - sx) / cropW) * width;
    const cy = ((startPx.py - sy) / cropH) * height;
    drawBlipWithGlow(ctx, blip, cx, cy, blipSize, glowColor, ringColor);
  }

  return await loadImage(await canvas.encode('png'));
}
