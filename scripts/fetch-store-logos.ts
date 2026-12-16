import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { createCanvas, loadImage } from '@napi-rs/canvas';

const OUT_DIR = join(process.cwd(), 'assets', 'store_logos');

interface LogoSource {
  slug: string;
  url: string;
  stripWhiteBg?: boolean;
  /** Invert pure black logos to crisp light silver/white for #121316 dark header bar */
  brightenIfDark?: boolean;
}

const LOGOS: LogoSource[] = [
  { slug: 'legendary', url: 'https://gta.wiki/images/LegendaryMotorsport-GTAV-Logo.png' },
  { slug: 'ssasa', url: 'https://gta.wiki/images/SSASA-GTAO-Logo.png' },
  { slug: 'warstock', url: 'https://gta.wiki/images/Warstock_logo_GTA_V.png' },
  { slug: 'pdm', url: 'https://gta.wiki/images/PremiumDeluxeMotorsport-GTAOe-Logo.png' },
  { slug: 'luxury_autos', url: 'https://gta.wiki/images/LuxuryAutos-GTAV-UsedLogo-Texture.png', brightenIfDark: true },
  { slug: 'elitas', url: 'https://gta.wiki/images/Elit%C3%A1s_Travel-GTAV.png', stripWhiteBg: true },
  { slug: 'docktease', url: 'https://gta.wiki/images/DockTease-GTAV-Logo.png' },
  { slug: 'maze_bank', url: 'https://gta.wiki/images/MazeBankForeclosure-GTAO-Logo.png', brightenIfDark: true },
  { slug: 'gun_van_blip', url: 'https://gta.wiki/images/Blips-GTAO-GunVan-Green.png' },
  { slug: 'salvage_yard_blip', url: 'https://gta.wiki/images/Blips-GTAO-SalvageYard.png' },
];

async function processLogo(spec: LogoSource): Promise<void> {
  const res = await fetch(spec.url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/124.0.0.0' },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${spec.slug}`);
  const rawBuf = Buffer.from(await res.arrayBuffer());
  const img = await loadImage(rawBuf);

  const canvas = createCanvas(img.width, img.height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0);

  const imgData = ctx.getImageData(0, 0, img.width, img.height);
  const d = imgData.data;

  // Strip near-white background pixels if needed
  if (spec.stripWhiteBg) {
    for (let i = 0; i < d.length; i += 4) {
      if (d[i] > 235 && d[i + 1] > 235 && d[i + 2] > 235) {
        d[i + 3] = 0;
      }
    }
  }

  // Check average luminance of opaque pixels; if very dark, lift to warm gold/white for dark header bar
  if (spec.brightenIfDark) {
    let lumSum = 0;
    let count = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] > 60) {
        lumSum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        count++;
      }
    }
    const avgLum = count > 0 ? lumSum / count : 255;
    if (avgLum < 70) {
      for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3] > 20) {
          // Tint dark silhouette to crisp off-white/gold
          d[i] = Math.min(255, 228 + Math.round(d[i] * 0.2));
          d[i + 1] = Math.min(255, 224 + Math.round(d[i + 1] * 0.2));
          d[i + 2] = Math.min(255, 214 + Math.round(d[i + 2] * 0.2));
        }
      }
      console.log(`  brightened dark logo ${spec.slug} (avgLum=${avgLum.toFixed(1)})`);
    }
  }

  // Auto-trim transparent border padding so contain fit uses the full 380x48 box cleanly
  let minX = img.width;
  let minY = img.height;
  let maxX = 0;
  let maxY = 0;
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      if (d[(y * img.width + x) * 4 + 3] > 15) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  ctx.putImageData(imgData, 0, 0);

  let outBuf: Buffer;
  if (maxX > minX && maxY > minY) {
    const trimW = maxX - minX + 1;
    const trimH = maxY - minY + 1;
    const trimmed = createCanvas(trimW, trimH);
    trimmed.getContext('2d').drawImage(canvas, minX, minY, trimW, trimH, 0, 0, trimW, trimH);
    outBuf = await trimmed.encode('png');
    console.log(`Saved ${spec.slug}.png (${trimW}x${trimH}, ${(outBuf.length / 1024).toFixed(1)} KB)`);
  } else {
    outBuf = await canvas.encode('png');
    console.log(`Saved ${spec.slug}.png (${img.width}x${img.height}, ${(outBuf.length / 1024).toFixed(1)} KB)`);
  }

  writeFileSync(join(OUT_DIR, `${spec.slug}.png`), outBuf);
}

async function main(): Promise<void> {
  mkdirSync(OUT_DIR, { recursive: true });
  for (const spec of LOGOS) {
    await processLogo(spec);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
