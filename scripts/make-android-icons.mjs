// Renders the launcher icons for the Android app into android-res/ (committed; copied into the project at build time).
import { chromium } from 'playwright';
import { mkdirSync, readFileSync } from 'fs';
const b64 = f => 'data:image/png;base64,' + readFileSync(f).toString('base64');
const plain = b64('icons/icon-512.png'), mask = b64('icons/icon-maskable-512.png');
const browser = await chromium.launch();
const shot = async (src, size, out, round) => {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  await page.setContent(`<body style="margin:0;background:transparent"><img src="${src}" style="width:${size}px;height:${size}px;display:block;${round ? 'border-radius:50%' : ''}">`);
  await page.screenshot({ path: out, omitBackground: true });
  await page.close();
};
for (const [d, s, f] of [['mdpi', 48, 108], ['hdpi', 72, 162], ['xhdpi', 96, 216], ['xxhdpi', 144, 324], ['xxxhdpi', 192, 432]]) {
  const dir = `android-res/mipmap-${d}`; mkdirSync(dir, { recursive: true });
  await shot(plain, s, `${dir}/ic_launcher.png`);
  await shot(plain, s, `${dir}/ic_launcher_round.png`, true);
  await shot(mask, f, `${dir}/ic_launcher_foreground.png`);
}
await browser.close();
console.log('android-res/ written');
