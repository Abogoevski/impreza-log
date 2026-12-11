// Draws the ImprezaLog icon (ivory gauge arc, gold tick, WR-blue field) and renders the PNGs.
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'icons');
mkdirSync(out, { recursive: true });

// scale = how much of the tile the gauge fills (maskable icons need a safe zone)
function svg(scale) {
  const cx = 256, cy = 270, r = 150 * scale, sw = 34 * scale;
  const pt = (rad, deg) => [cx + rad * Math.cos(deg * Math.PI / 180), cy + rad * Math.sin(deg * Math.PI / 180)];
  const [x1, y1] = pt(r, 135), [x2, y2] = pt(r, 405);
  const tick = 305, [tx1, ty1] = pt(r - 62 * scale, tick), [tx2, ty2] = pt(r + 30 * scale, tick);
  const f = n => n.toFixed(1);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <defs><radialGradient id="g" cx="50%" cy="20%" r="90%"><stop offset="0" stop-color="#163275"/><stop offset="1" stop-color="#0F2457"/></radialGradient></defs>
  <rect width="512" height="512" fill="#0F2457"/><rect width="512" height="512" fill="url(#g)"/>
  <path d="M${f(x1)} ${f(y1)}A${f(r)} ${f(r)} 0 1 1 ${f(x2)} ${f(y2)}" fill="none" stroke="#F2EBDD" stroke-width="${f(sw)}" stroke-linecap="round"/>
  <line x1="${f(tx1)}" y1="${f(ty1)}" x2="${f(tx2)}" y2="${f(ty2)}" stroke="#0F2457" stroke-width="${f(sw * 1.25)}" stroke-linecap="round"/>
  <line x1="${f(tx1)}" y1="${f(ty1)}" x2="${f(tx2)}" y2="${f(ty2)}" stroke="#D9A441" stroke-width="${f(sw * 0.7)}" stroke-linecap="round"/>
  <circle cx="${cx}" cy="${cy}" r="${f(15 * scale)}" fill="#F2EBDD"/>
</svg>`;
}

const jobs = [
  ['icon-192.png', 192, 1], ['icon-512.png', 512, 1],
  ['icon-maskable-512.png', 512, 0.72], ['apple-touch-icon.png', 180, 0.9]
];
writeFileSync(join(out, 'icon.svg'), svg(1));
const browser = await chromium.launch();
for (const [name, size, scale] of jobs) {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  await page.setContent(`<body style="margin:0">${svg(scale).replace('width="512" height="512"', `width="${size}" height="${size}"`)}</body>`);
  await page.screenshot({ path: join(out, name) });
  await page.close();
  console.log('wrote', name);
}
await browser.close();
