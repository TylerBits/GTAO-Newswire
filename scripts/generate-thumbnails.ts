import { existsSync, mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { createCanvas, GlobalFonts, loadImage, type SKRSContext2D } from '@napi-rs/canvas';

const OUT_DIR = join(process.cwd(), 'assets', 'thumbnails');
const SIZE = 256;
const TILE_BG = '#232428';
const TILE_BORDER = '#34373F';
const RADIUS = 36;

interface TileSpec {
  slug: string;
  accent: string;
  sourceUrl?: string;
  /** Strip near-white background pixels when compositing logo PNGs onto dark tile */
  stripWhiteBg?: boolean;
  /** Render crisp custom emblem instead of messy/low-contrast source image */
  monogram?: { top: string; bottom?: string };
}

const TILES: TileSpec[] = [
  {
    slug: 'bonuses',
    accent: '#F5B82E',
    monogram: { top: '4X', bottom: 'GTA$' },
  },
  {
    slug: 'warstock',
    accent: '#8B9A46',
    sourceUrl: 'https://gta.wiki/images/Warstock_logo_GTA_V.png',
  },
  {
    slug: 'legendary_motorsport',
    accent: '#D92B2B',
    sourceUrl: 'https://gta.wiki/images/LegendaryMotorsport-GTAV-Logo.png',
  },
  {
    slug: 'southern_sa_super_autos',
    accent: '#F5B82E',
    sourceUrl: 'https://gta.wiki/images/SSASA-GTAO-Logo.png',
  },
  {
    slug: 'elitas_travel',
    accent: '#3B82F6',
    sourceUrl: 'https://gta.wiki/images/Elit%C3%A1s_Travel-GTAV.png',
    stripWhiteBg: true,
  },
  {
    slug: 'docktease',
    accent: '#0EA5E9',
    sourceUrl: 'https://gta.wiki/images/DockTease-GTAV-Logo.png',
  },
  {
    slug: 'properties',
    accent: '#A855F7',
    monogram: { top: 'MAZE', bottom: 'BANK' },
  },
  {
    slug: 'gun_van',
    accent: '#76E04A',
    sourceUrl: 'https://gta.wiki/images/Blips-GTAO-GunVan-Green.png',
  },
  {
    slug: 'pdm',
    accent: '#1E5BC6',
    sourceUrl: 'https://gta.wiki/images/PremiumDeluxeMotorsport-GTAOe-Logo.png',
  },
  {
    slug: 'luxury_autos',
    accent: '#C8A951',
    monogram: { top: 'LUXURY', bottom: 'AUTOS' },
  },
  {
    slug: 'free_test',
    accent: '#A855F7',
    monogram: { top: 'FREE', bottom: '& TEST' },
  },
  {
    slug: 'salvage_yard',
    accent: '#EA580C',
    monogram: { top: 'SALVAGE', bottom: 'YARD' },
  },
  {
    slug: 'rotating_trials',
    accent: '#06B6D4',
    monogram: { top: 'FIB &', bottom: 'TRIALS' },
  },
];

function drawRoundedRect(ctx: SKRSContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function registerFonts(): void {
  const dir = join(process.cwd(), 'assets', 'fonts');
  const bold = join(dir, 'Inter-Bold.ttf');
  const semi = join(dir, 'Inter-SemiBold.ttf');
  if (existsSync(bold)) GlobalFonts.registerFromPath(bold, 'Inter Bold');
  if (existsSync(semi)) GlobalFonts.registerFromPath(semi, 'Inter SemiBold');
}

function drawBaseTile(ctx: SKRSContext2D, accent: string): void {
  ctx.clearRect(0, 0, SIZE, SIZE);
  ctx.save();
  drawRoundedRect(ctx, 2, 2, SIZE - 4, SIZE - 4, RADIUS);
  ctx.fillStyle = TILE_BG;
  ctx.fill();

  // Subtle top-to-bottom ambient glow tinted with section accent
  ctx.clip();
  const grad = ctx.createRadialGradient(SIZE / 2, SIZE * 0.25, 10, SIZE / 2, SIZE / 2, SIZE * 0.72);
  grad.addColorStop(0, `${accent}26`);
  grad.addColorStop(1, 'rgba(35, 36, 40, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, SIZE, SIZE);

  // Subtle bottom accent bar
  ctx.fillStyle = accent;
  ctx.fillRect(0, SIZE - 10, SIZE, 10);
  ctx.restore();

  // Outer crisp border
  drawRoundedRect(ctx, 2, 2, SIZE - 4, SIZE - 4, RADIUS);
  ctx.lineWidth = 3;
  ctx.strokeStyle = TILE_BORDER;
  ctx.stroke();
}

async function renderTile(spec: TileSpec): Promise<Buffer> {
  const canvas = createCanvas(SIZE, SIZE);
  const ctx = canvas.getContext('2d');
  drawBaseTile(ctx, spec.accent);

  if (spec.sourceUrl) {
    try {
      const res = await fetch(spec.sourceUrl, {
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/124.0.0.0' },
      });
      if (res.ok) {
        const buf = Buffer.from(await res.arrayBuffer());
        const img = await loadImage(buf);

        // Optionally strip solid white/near-white background pixels onto a scratch canvas
        const pad = 28;
        const maxW = SIZE - pad * 2;
        const maxH = SIZE - pad * 2 - 8;
        const scale = Math.min(maxW / img.width, maxH / img.height);
        const drawW = Math.round(img.width * scale);
        const drawH = Math.round(img.height * scale);
        const drawX = Math.round((SIZE - drawW) / 2);
        const drawY = Math.round((SIZE - drawH) / 2) - 4;

        if (spec.stripWhiteBg) {
          const tmp = createCanvas(drawW, drawH);
          const tctx = tmp.getContext('2d');
          tctx.drawImage(img, 0, 0, drawW, drawH);
          const imgData = tctx.getImageData(0, 0, drawW, drawH);
          const d = imgData.data;
          for (let i = 0; i < d.length; i += 4) {
            if (d[i] > 235 && d[i + 1] > 235 && d[i + 2] > 235) {
              d[i + 3] = 0;
            }
          }
          tctx.putImageData(imgData, 0, 0);
          ctx.drawImage(tmp, drawX, drawY);
        } else {
          ctx.drawImage(img, drawX, drawY, drawW, drawH);
        }

        return canvas.encode('png');
      }
    } catch (err) {
      console.warn(`  [thumbs] fallback monogram for ${spec.slug}: ${(err as Error).message}`);
    }
  }

  // Crisp monogram emblem for sections without clean transparent square logos
  const mono = spec.monogram ?? { top: spec.slug.slice(0, 4).toUpperCase() };
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  // Inner subtle ring accent
  ctx.beginPath();
  ctx.arc(SIZE / 2, SIZE / 2 - 4, 86, 0, Math.PI * 2);
  ctx.strokeStyle = `${spec.accent}44`;
  ctx.lineWidth = 4;
  ctx.stroke();

  if (mono.bottom) {
    const topSize = mono.top.length > 5 ? 36 : 48;
    const botSize = mono.bottom.length > 5 ? 28 : 34;
    ctx.font = `700 ${topSize}px "Inter Bold", sans-serif`;
    ctx.fillStyle = spec.accent;
    ctx.fillText(mono.top, SIZE / 2, SIZE / 2 - 22);

    ctx.font = `700 ${botSize}px "Inter Bold", sans-serif`;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillText(mono.bottom, SIZE / 2, SIZE / 2 + 24);
  } else {
    ctx.font = '700 54px "Inter Bold", sans-serif';
    ctx.fillStyle = spec.accent;
    ctx.fillText(mono.top, SIZE / 2, SIZE / 2 - 4);
  }

  return canvas.encode('png');
}

async function main(): Promise<void> {
  registerFonts();
  mkdirSync(OUT_DIR, { recursive: true });
  for (const spec of TILES) {
    const buf = await renderTile(spec);
    const outPath = join(OUT_DIR, `${spec.slug}.png`);
    writeFileSync(outPath, buf);
    console.log(`Generated ${spec.slug}.png (${(buf.length / 1024).toFixed(1)} KB)`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
