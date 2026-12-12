// End-to-end check in headless Chromium at a phone viewport.
//   node tests/sim.mjs                 -> serves this folder locally and tests it
//   node tests/sim.mjs https://...     -> tests a deployed copy (shorter run)
import { chromium } from 'playwright';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, extname, normalize } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url)), root = join(here, '..'), shots = join(here, 'shots');
mkdirSync(shots, { recursive: true });
const remote = process.argv[2];
const RUN_MS = remote ? 20000 : 60000;

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml' };
let server, base = remote;
if (!remote) {
  server = http.createServer(async (req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname); if (p.endsWith('/')) p += 'index.html';
    const file = normalize(join(root, p));
    if (!file.startsWith(root)) { res.writeHead(403); return res.end(); }
    try { const body = await readFile(file); res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' }); res.end(body); }
    catch (e) { res.writeHead(404); res.end('not found'); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://localhost:${server.address().port}/`;
}
if (!base.endsWith('/')) base += '/';

const results = []; let failed = false;
const check = (name, ok, extra = '') => { results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`); if (!ok) failed = true; console.log(results[results.length - 1]); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

const browser = await chromium.launch();
const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };

/* ---------------- 1. simulator drive ---------------- */
{
  const ctx = await browser.newContext({ ...phone, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  // 3x simulator speed so several stops happen inside the run (each stop stumbles 60% of the time)
  await page.addInitScript(() => { if (!localStorage.getItem('il_settings')) localStorage.setItem('il_settings', JSON.stringify({ simSpeed: 3, voice: 0 })); });

  const resp = await page.goto(base, { waitUntil: 'load' });
  check('page loads', resp.ok(), `HTTP ${resp.status()}`);
  await page.screenshot({ path: join(shots, '01-start.png') });

  await page.click('#bSim');
  await page.waitForSelector('#liveWrap', { state: 'visible' });
  await sleep(6000);
  await page.screenshot({ path: join(shots, '02-live-6s.png') });
  await sleep(RUN_MS - 6000);
  const dips = () => page.evaluate(() => (window.__app.App.trip ? window.__app.App.trip.events : []).filter(e => e.type === 'dip').length);
  let waited = RUN_MS;
  while (await dips() < 1 && waited < 180000) { await sleep(5000); waited += 5000; }
  check(`simulator ran ${Math.round(waited / 1000)} s; idle-dip event fired`, await dips() >= 1, `${await dips()} dip(s)`);
  await page.screenshot({ path: join(shots, '03-live-end.png'), fullPage: true });

  // scan tool
  await page.click('nav button[data-v=health]');
  await page.click('#bCodes');
  await page.waitForFunction(() => /trouble code/i.test(document.querySelector('#healthOut').textContent) && !/Reading codes/.test(document.querySelector('#healthOut').textContent));
  const codes1 = await page.textContent('#healthOut');
  check('codes read (simulator has P0507 stored)', /P0507/.test(codes1));
  await page.screenshot({ path: join(shots, '04-codes.png'), fullPage: true });
  await page.click('#bClear');
  await page.waitForSelector('#cConfirm', { state: 'visible' });
  await page.screenshot({ path: join(shots, '05-clear-confirm.png') });
  await page.click('#cConfirm');
  await page.waitForFunction(() => /Codes cleared/.test(document.querySelector('#healthOut').textContent));
  await page.click('#bCodes');
  await page.waitForFunction(() => /No trouble codes/.test(document.querySelector('#healthOut').textContent));
  check('codes clear (behind confirmation) and re-read shows none', /No trouble codes/.test(await page.textContent('#healthOut')) && !/P0507/.test(await page.textContent('#healthOut')));
  await page.click('#bReady'); await page.waitForFunction(() => /Monitors/.test(document.querySelector('#healthOut').textContent));
  await page.click('#bVin'); await page.waitForFunction(() => /VIN/.test(document.querySelector('#healthOut').textContent));
  check('readiness and VIN read', /SIMULATOR0IMPREZA/.test(await page.textContent('#healthOut')));

  // car report
  await page.click('#bSurvey');
  await page.waitForSelector('#bCopyReport', { timeout: 90000 });
  const report = await page.textContent('#carReport');
  check('car report lists supported items, readings, and leaves headers off and the VIN out', /Supported live-data items \(\d+\)/.test(report) && /010C\s+41 0C .*= rpm \d+/.test(report) && /ATH0\s+OK/.test(report) && /0904/.test(report) && !/0902/.test(report), (report.match(/Supported live-data items \(\d+\)/) || [''])[0]);
  await page.screenshot({ path: join(shots, '05b-car-report.png'), fullPage: true });
  const rpmAfter = await page.evaluate(async () => { await new Promise(r => setTimeout(r, 1500)); return window.__app.App.running && window.__app.App.live.rpm; });
  check('live data resumes after the car report', rpmAfter > 300, 'rpm ' + Math.round(rpmAfter));

  // connection log
  await page.click('nav button[data-v=set]');
  await page.locator('#connLog').scrollIntoViewIfNeeded();
  const logText = await page.textContent('#connLog');
  check('connection log shows commands and raw responses', /> 0100\s+< 41 00 BE 3F A8 13/.test(logText) && /> 03\s+< 43 01/.test(logText) && /> 04\s+< 44/.test(logText));
  check('VIN is not written to the log', /> 0902\s+< \(answered/.test(logText) && !/49 02 01/.test(logText));
  check('connect details stay pinned at the top of the log', /Simulator started/.test(logText.split('\n')[0]));
  const lines = logText.split('\n').length;
  check('connection log capped at 100 lines', lines <= 100, `${lines} lines`);
  await page.screenshot({ path: join(shots, '06-settings-log.png') });
  await page.click('#bCopyLog');
  await sleep(300);
  const clip = await page.evaluate(() => navigator.clipboard.readText());
  check('Copy log puts the log on the clipboard', /ImprezaLog connection log/.test(clip) && clip.includes('> 0100'));

  // stop -> trip saved
  await page.click('nav button[data-v=drive]');
  await page.click('#bStop');
  await page.waitForSelector('.trip');
  await page.screenshot({ path: join(shots, '07-trips.png'), fullPage: true });
  await page.reload({ waitUntil: 'load' });
  const saved = await page.evaluate(async () => (await window.__app.DB.all()).map(t => ({ dur: t.stats.dur, ev: t.events.length, n: t.samples.length })));
  check('trip saved and still there after reload', saved.length === 1 && saved[0].n > 20, JSON.stringify(saved));
  await page.click('nav button[data-v=trips]');
  await page.click('.trip');
  await page.waitForSelector('#tripChart');
  await page.screenshot({ path: join(shots, '08-trip-detail.png'), fullPage: true });
  await page.click('[data-ev]');
  await page.waitForSelector('#evChart');
  await page.screenshot({ path: join(shots, '09-event.png'), fullPage: true });

  // PWA: manifest, icons, service worker, offline
  const man = await page.evaluate(async () => { const href = document.querySelector('link[rel=manifest]').href; const r = await fetch(href); const m = await r.json(); const icons = []; for (const i of m.icons) { const u = new URL(i.src, href).href; const ir = await fetch(u); const bmp = await createImageBitmap(await ir.blob()); icons.push({ src: i.src, ok: ir.ok, size: bmp.width + 'x' + bmp.height, want: i.sizes, purpose: i.purpose }); } return { m, icons }; });
  check('manifest valid', man.m.name === 'ImprezaLog' && man.m.display === 'standalone' && man.m.orientation === 'portrait' && man.m.theme_color === '#0B1A3D' && man.m.background_color === '#071230' && !!man.m.start_url);
  check('icons load at declared sizes (192, 512, maskable)', man.icons.length === 3 && man.icons.every(i => i.ok && i.size === i.want) && man.icons.some(i => i.purpose === 'maskable'), man.icons.map(i => `${i.src} ${i.size}`).join(', '));
  const sw = await page.evaluate(async () => { const reg = await Promise.race([navigator.serviceWorker.ready, new Promise(r => setTimeout(() => r(null), 15000))]); return reg ? { scope: reg.scope, state: reg.active && reg.active.state } : null; });
  check('service worker registered and active', !!sw && sw.state === 'activated', sw ? sw.scope : 'none');
  const cached = await page.evaluate(async () => { const out = []; for (const k of await caches.keys()) for (const r of await (await caches.open(k)).keys()) out.push(r.url); return out; });
  check('page and Google Fonts are in the offline cache', cached.some(u => /index\.html$/.test(u)) && cached.some(u => u.includes('fonts.googleapis.com')) && cached.some(u => u.includes('fonts.gstatic.com')), `${cached.length} cached files`);
  await page.reload({ waitUntil: 'load' });           // make sure this load is controlled by the worker
  const errsBeforeOffline = errors.length;
  await ctx.setOffline(true);
  let offlineOk = false;
  try { await page.reload({ waitUntil: 'load' }); offlineOk = await page.evaluate(async () => { await document.fonts.ready; return !!document.querySelector('#bSim') && document.fonts.check('600 16px Saira'); }); } catch (e) {}
  check('opens with no signal (offline reload, fonts included)', offlineOk);
  await page.click('#bSim'); await sleep(2500);
  await page.screenshot({ path: join(shots, '10-offline.png') });
  await ctx.setOffline(false);
  check('no console errors', errors.length === 0, errors.slice(0, 5).join(' | ') + (errors.length > errsBeforeOffline ? ' (some while offline)' : ''));
  await ctx.close();
}

/* ---------------- 2. Bluetooth path with a fake Veepeak-style adapter ---------------- */
{
  const ctx = await browser.newContext(phone);
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  const fakeBle = () => {
    localStorage.setItem('il_settings', JSON.stringify({ voice: 0 }));
    const full = s => `0000${s}-0000-1000-8000-00805f9b34fb`;
    window.__ble = { ignition: false, silent: false, options: null, writes: 0 };
    const mkChar = (uuid, props) => Object.assign(new EventTarget(), { uuid: full(uuid), properties: Object.assign({ read: false, write: false, writeWithoutResponse: false, notify: false, indicate: false }, props) });
    const notify = mkChar('fff1', { notify: true, read: true }), write = mkChar('fff2', { write: true, writeWithoutResponse: true });
    notify.startNotifications = async () => notify;
    // what the real Veepeak OBDCheck BLE does: a 2902 entry listed first that can't be subscribed to
    const bogus = mkChar('2902', { notify: true });
    bogus.startNotifications = async () => { window.__ble.bogusTried = true; const e = new Error('GATT Error: Not supported.'); e.name = 'NotSupportedError'; throw e; };
    // a second notify characteristic that also refuses, so the "try the next one" path is exercised too (hidden unless asked for)
    const flaky = mkChar('fff3', { notify: true });
    flaky.startNotifications = async () => { const e = new Error('GATT Error: Not supported.'); e.name = 'NotSupportedError'; throw e; };
    let sim = null, inbuf = '';
    const reply = text => { const bytes = new TextEncoder().encode(text); let i = 0; const pump = () => { if (i >= bytes.length) return; const chunk = bytes.slice(i, i + 20); i += 20; notify.value = new DataView(chunk.buffer); notify.dispatchEvent(new Event('characteristicvaluechanged')); setTimeout(pump, 2); }; setTimeout(pump, 5); };
    write.writeValueWithoutResponse = write.writeValue = async buf => {
      window.__ble.writes++;
      if (buf.byteLength > 20) throw new Error('chunk over 20 bytes');
      inbuf += new TextDecoder().decode(buf);
      if (!inbuf.includes('\r')) return;
      if (window.__ble.silent) { inbuf = ''; return; }                   // adapter stops answering
      const c = inbuf.trim().toUpperCase(); inbuf = '';
      sim = sim || new SimLink();                                       // the app's own simulated car answers
      if (/^0[1-9A]/.test(c) && !window.__ble.ignition) return reply('SEARCHING...\rUNABLE TO CONNECT\r\r>');
      const r = await sim.send(c);
      reply((/^AT|^ST/.test(c) ? r : r.replace(/ /g, '')) + '\r\r>');   // ATS0: no spaces, like the real adapter
    };
    // layout "plain" (default) is the Veepeak one; "unknown" is an unlisted service where the first two notify candidates fail
    const layout = new URLSearchParams(location.search).get('ble') || 'plain';
    if (layout === 'hang' || layout === 'stuck') notify.startNotifications = () => new Promise(() => {});   // never answers, but data still flows
    if (layout === 'stuck') write.writeValueWithoutResponse = write.writeValue = () => { window.__ble.writes++; return new Promise(() => {}); };   // the phone's Bluetooth queue is jammed: writes never finish either
    const service = layout === 'unknown'
      ? { uuid: full('ae30'), getCharacteristics: async () => [bogus, flaky, notify, write] }
      : { uuid: full('fff0'), getCharacteristics: async () => [bogus, notify, write] };
    const g0 = mkChar('2af0', { notify: true }), g1 = mkChar('2af1', { write: true });
    g0.startNotifications = async () => g0; g1.writeValue = g1.writeValueWithoutResponse = async () => {};
    const generic = { uuid: full('18f0'), getCharacteristics: async () => [g0, g1] };
    const dev = Object.assign(new EventTarget(), { name: 'VEEPEAK', id: 'fake-1' });
    dev.gatt = { connected: false, connect: async () => { dev.gatt.connected = true; return { getPrimaryServices: async () => layout === 'plain' ? [service, generic] : [service] }; }, disconnect: () => { dev.gatt.connected = false; dev.dispatchEvent(new Event('gattserverdisconnected')); dev.dispatchEvent(new Event('gattserverdisconnected')); } };
    window.__ble.dev = dev;
    Object.defineProperty(navigator, 'bluetooth', { configurable: true, value: { requestDevice: async o => { window.__ble.options = o; return dev; } } });
  };
  await page.addInitScript(fakeBle);
  await page.goto(base, { waitUntil: 'load' });
  await page.click('#bConnect');
  await page.waitForFunction(() => /ignition is ON/.test(document.querySelector('#btHelp').textContent), null, { timeout: 40000 });
  check('ignition off: plain "car isn’t answering… ignition is ON" message stays on screen', true, (await page.textContent('#btHelp')).trim().slice(0, 90));
  await page.screenshot({ path: join(shots, '11-ignition-off.png') });
  const opts = await page.evaluate(() => window.__ble.options);
  const want = [0xfff0, 0xffe0, 0x18f0, 0xae30, 0xffe5, 'e7810a71-73ae-499d-8c15-faa9aef0c3f2', '6e400001-b5a3-f393-e0a9-e50e24dcca9e'];
  check('requestDevice asks for all 7 BLE-serial services', want.every(u => opts.optionalServices.includes(u)) && opts.acceptAllDevices === true);
  await page.evaluate(() => { window.__ble.ignition = true; });
  await page.click('#bConnect');                                         // retry without re-picking the device
  await page.waitForSelector('#liveWrap', { state: 'visible', timeout: 40000 });
  await sleep(4000);
  const live = await page.evaluate(() => ({ rpm: window.__app.App.live.rpm, pill: document.querySelector('#conn').textContent, help: document.querySelector('#btHelp').textContent }));
  check('ignition on: retry connects, live RPM flows over the BLE path', live.rpm > 300 && live.pill === 'VEEPEAK' && !live.help, `rpm ${Math.round(live.rpm)}, pill "${live.pill}"`);
  await page.click('nav button[data-v=set]');
  await page.locator('#connLog').scrollIntoViewIfNeeded();
  const log = await page.textContent('#connLog');
  check('log records device, services, characteristics picked and the failure', /picked device "VEEPEAK"/.test(log) && /2 service\(s\) found: fff0, 18f0/.test(log) && /using service fff0, write fff2, notify fff1/.test(log) && /UNABLE TO CONNECT/.test(log));
  check('Veepeak layout: the 2902 entry is listed in the log but never subscribed to', /service fff0: 2902\[notify\] fff1/.test(log) && !/notify 2902/.test(log) && !(await page.evaluate(() => window.__ble.bogusTried)));
  await page.screenshot({ path: join(shots, '12-ble-log.png') });
  console.log('\n--- connection log from the fake-adapter run ---\n' + log + '\n');
  // adapter goes silent mid-drive: timeouts must not push the connect details out of the log
  await page.evaluate(() => { window.__ble.silent = true; });
  await sleep(80000);
  await page.click('nav button[data-v=set]');
  const log2 = (await page.textContent('#connLog')).split('\n');
  check('silent adapter: device and service lines survive, log stays within 100 lines', log2.length <= 100 && /picked device "VEEPEAK"/.test(log2.slice(0, 5).join('\n')) && log2.some(l => /using service fff0/.test(l)) && log2.some(l => /TIMEOUT/.test(l)) && log2.some(l => /not logging each one/.test(l)), log2.length + ' lines');
  check('no console errors (Bluetooth run)', errors.length === 0, errors.slice(0, 5).join(' | '));
  await ctx.close();

  // unplug after a failed first try, then connect again: no old reconnect loop may disturb the new session
  const ctx2 = await browser.newContext(phone);
  const page2 = await ctx2.newPage();
  const errors2 = [];
  page2.on('console', m => { if (m.type() === 'error') errors2.push(m.text()); });
  page2.on('pageerror', e => errors2.push('pageerror: ' + e.message));
  await page2.addInitScript(fakeBle);
  await page2.goto(base, { waitUntil: 'load' });
  await page2.click('#bConnect');
  await page2.waitForFunction(() => /ignition is ON/.test(document.querySelector('#btHelp').textContent), null, { timeout: 40000 });
  await page2.evaluate(() => { window.__ble.dev.gatt.disconnect(); window.__ble.ignition = true; });   // unplug, replug, ignition on
  await sleep(500);
  const pillAfterDrop = await page2.textContent('#conn');
  await page2.click('#bConnect');
  await page2.waitForSelector('#liveWrap', { state: 'visible', timeout: 40000 });
  await sleep(remote ? 12000 : 75000);                                   // longer than the old loop's 12 x 5 s
  const st = await page2.evaluate(() => ({ live: getComputedStyle(document.querySelector('#liveWrap')).display !== 'none', pill: document.querySelector('#conn').textContent, running: window.__app.App.running, rpm: window.__app.App.live.rpm }));
  await page2.click('nav button[data-v=set]');
  const log3 = await page2.textContent('#connLog');
  check('unplug after failed try, reconnect: session stays live, no stale reconnect loop', pillAfterDrop === 'Not connected' && st.live && st.running && st.pill === 'VEEPEAK' && st.rpm > 300 && !/Reconnect attempt/.test(log3) && (log3.match(/> ATZ/g) || []).length === 2, `after drop "${pillAfterDrop}", pill "${st.pill}", live ${st.live}, running ${st.running}, rpm ${Math.round(st.rpm)}, ATZ x${(log3.match(/> ATZ/g) || []).length}`);
  check('"adapter disconnected" is logged once per disconnect', (log3.match(/adapter disconnected/g) || []).length === 1, (log3.match(/adapter disconnected/g) || []).length + ' line(s)');
  check('no console errors (unplug run)', errors2.length === 0, errors2.slice(0, 5).join(' | '));
  await ctx2.close();

  // unlisted service where notify candidates refuse: the app must walk on to the one that works
  const ctx3 = await browser.newContext(phone);
  const page3 = await ctx3.newPage();
  const errors3 = [];
  page3.on('console', m => { if (m.type() === 'error') errors3.push(m.text()); });
  page3.on('pageerror', e => errors3.push('pageerror: ' + e.message));
  await page3.addInitScript(fakeBle);
  await page3.goto(base + '?ble=unknown', { waitUntil: 'load' });
  await page3.evaluate(() => { window.__ble.ignition = true; });
  await page3.click('#bConnect');
  await page3.waitForSelector('#liveWrap', { state: 'visible', timeout: 40000 });
  await sleep(3000);
  const rpm3 = await page3.evaluate(() => window.__app.App.live.rpm);
  await page3.click('nav button[data-v=set]');
  const log4 = await page3.textContent('#connLog');
  check('notify refused: falls back to the next characteristic, finishes setup, live RPM', rpm3 > 300 && /notify fff3 refused \(NotSupportedError: GATT Error: Not supported\.\); trying the next one/.test(log4) && /using service ae30, write fff2, notify fff1/.test(log4) && !/notify 2902/.test(log4), 'rpm ' + Math.round(rpm3));
  check('no console errors (fallback run)', errors3.length === 0, errors3.slice(0, 5).join(' | '));
  await ctx3.close();

  // subscription call never returns (what the real phone's log suggests): the app must not hang
  const ctx4 = await browser.newContext(phone);
  const page4 = await ctx4.newPage();
  const errors4 = [];
  page4.on('console', m => { if (m.type() === 'error') errors4.push(m.text()); });
  page4.on('pageerror', e => errors4.push('pageerror: ' + e.message));
  await page4.addInitScript(fakeBle);
  await page4.goto(base + '?ble=hang', { waitUntil: 'load' });
  await page4.evaluate(() => { window.__ble.ignition = true; });
  await page4.click('#bConnect');
  await page4.waitForSelector('#liveWrap', { state: 'visible', timeout: 60000 });
  await sleep(3000);
  const rpm4 = await page4.evaluate(() => window.__app.App.live.rpm);
  await page4.click('nav button[data-v=set]');
  const log5 = await page4.textContent('#connLog');
  check('subscription hangs: times out, listens anyway, live RPM', rpm4 > 300 && /subscribing to notify fff1…/.test(log5) && /notify fff1 refused \(no reply after 30 s\)/.test(log5) && (log5.match(/subscribing to notify fff1/g) || []).length === 1 && /never confirmed the subscription/.test(log5) && /using service fff0, write fff2, notify fff1/.test(log5), 'rpm ' + Math.round(rpm4));
  check('no console errors (hang run)', errors4.length === 0, errors4.slice(0, 5).join(' | '));
  await ctx4.close();

  // subscription AND writes never return (jammed phone Bluetooth): the app must stop and say so, not sit on "Initializing"
  const ctx5 = await browser.newContext(phone);
  const page5 = await ctx5.newPage();
  const errors5 = [];
  page5.on('console', m => { if (m.type() === 'error') errors5.push(m.text()); });
  page5.on('pageerror', e => errors5.push('pageerror: ' + e.message));
  await page5.addInitScript(fakeBle);
  await page5.goto(base + '?ble=stuck', { waitUntil: 'load' });
  await page5.click('#bConnect');
  let help5 = '';
  try { await page5.waitForFunction(() => /Bluetooth/.test(document.querySelector('#btHelp').textContent), null, { timeout: 80000 }); help5 = (await page5.textContent('#btHelp')).trim(); } catch (e) {}
  const st5 = await page5.evaluate(() => ({ pill: document.querySelector('#conn').textContent, writes: window.__ble.writes, linked: window.__ble.dev.gatt.connected }));
  await page5.click('nav button[data-v=set]');
  const log6 = await page5.textContent('#connLog');
  check('jammed Bluetooth: gives up with a plain message, drops the link, one write tried', /Bluetooth/.test(help5) && st5.pill === 'Not connected' && st5.writes === 1 && !st5.linked && /phone did not send/.test(log6), `pill "${st5.pill}", writes ${st5.writes}, help "${help5.slice(0, 70)}"`);
  check('no console errors (jammed run)', errors5.length === 0, errors5.slice(0, 5).join(' | '));
  await ctx5.close();
}

await browser.close();
if (server) server.close();
console.log('\n' + results.join('\n'));
console.log(failed ? '\nFAILED' : '\nALL PASSED');
process.exit(failed ? 1 : 0);
