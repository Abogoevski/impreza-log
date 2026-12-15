// Tests the Android app's Bluetooth layer (src/native.js) with a fake native plugin: the page must connect through it,
// pair first (the fake adapter stays silent until paired, like the real Veepeak), show live data, and reconnect
// to the remembered adapter without the device list.
import { chromium } from 'playwright';
import { createServer } from 'http';
import { readFileSync, existsSync } from 'fs';
import { join, extname } from 'path';
import { execSync } from 'child_process';
execSync('node scripts/build-www.mjs', { stdio: 'inherit' });
const types = { '.html': 'text/html', '.js': 'text/javascript', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const server = createServer((q, r) => { const p = join('www', decodeURIComponent(q.url.split('?')[0]).replace(/^\/$/, '/index.html')); if (!existsSync(p)) { r.writeHead(404); return r.end(); } r.writeHead(200, { 'content-type': types[extname(p)] || 'application/octet-stream' }); r.end(readFileSync(p)); }).listen(0);
const base = 'http://localhost:' + server.address().port + '/';
let failed = 0; const check = (name, ok, info = '') => { if (!ok) failed++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (info ? '  — ' + info : '')); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
const page = await ctx.newPage();
const errors = []; page.on('console', m => { if (m.type() === 'error' && !/404/.test(m.text())) errors.push(m.text()); });   // sw.js isn't part of the app bundle page.on('pageerror', e => errors.push('pageerror: ' + e.message));
await page.addInitScript(() => {
  const F = '-0000-1000-8000-00805f9b34fb', u = s => '0000' + s + F;
  const st = window.__fake = { bonded: false, picker: 0, connects: 0, bondAsked: 0, cb: null, onDrop: null, sim: null, inbuf: '', shared: null };
  const reply = text => { const b = new TextEncoder().encode(text); let i = 0; const pump = () => { if (i >= b.length || !st.cb) return; const c = b.slice(i, i + 20); i += 20; st.cb(new DataView(c.buffer)); setTimeout(pump, 2); }; setTimeout(pump, 5); };
  const write = async (id, s, c, v) => {
    if (!(v instanceof DataView)) throw new Error('write needs a DataView');
    if (v.byteLength > 20) throw new Error('chunk over 20 bytes');
    st.inbuf += new TextDecoder().decode(v);
    if (!st.inbuf.includes('\r')) return;
    const cmd = st.inbuf.trim().toUpperCase(); st.inbuf = '';
    st.sim = st.sim || new SimLink();
    const r = await st.sim.send(cmd);
    reply((/^AT|^ST/.test(cmd) ? r : r.replace(/ /g, '')) + '\r\r>');
  };
  window.__bleClientForTest = {
    initialize: async () => {}, isEnabled: async () => true, isLocationEnabled: async () => true,
    getBondedDevices: async () => st.bonded || st.listPaired ? [{ deviceId: 'AA:BB:CC:00:11:22', name: 'Subaru BT' }, { deviceId: '66:1E:87:C6:9E:3F', name: 'VEEPEAK' }] : [{ deviceId: 'AA:BB:CC:00:11:22', name: 'Subaru BT' }],
    requestLEScan: async (o, cb) => { st.picker++; setTimeout(() => { cb({ device: { deviceId: '11:22:33:44:55:66' }, rssi: -40, uuids: [] }); cb({ device: { deviceId: '66:1E:87:C6:9E:3F' }, rssi: -70, uuids: ['0000fff0-0000-1000-8000-00805f9b34fb'] }); }, 200); },
    stopLEScan: async () => { st.scanStopped = true; },
    connect: async (id, onDrop) => { st.connects++; st.onDrop = onDrop; },
    disconnect: async () => {},
    isBonded: async () => st.bonded,
    createBond: async () => { st.bondAsked++; await new Promise(r => setTimeout(r, 300)); st.bonded = true; },
    getServices: async () => [{ uuid: u('fff0'), characteristics: [
      { uuid: u('2902'), properties: { notify: true }, descriptors: [] },
      { uuid: u('fff1'), properties: { notify: true }, descriptors: [{ uuid: u('2902') }] },
      { uuid: u('fff2'), properties: { write: true, writeWithoutResponse: true }, descriptors: [] }] }],
    startNotifications: (id, s, c, cb) => st.bonded ? (st.cb = cb, Promise.resolve()) : new Promise(() => {}),   // silent until paired
    write, writeWithoutResponse: write
  };
});
await page.goto(base, { waitUntil: 'load' });
await page.click('#bConnect');
// not paired yet: our own search list appears; the adapter has no name in the scan but advertises the serial service
await page.waitForSelector('#nativePicker .npRow', { timeout: 10000 });
await sleep(500);
const rows = await page.$$eval('#nativePicker .npRow', els => els.map(e => e.textContent));
check('app layer: search list puts the nameless OBD adapter first and labels it', rows.length === 2 && /looks like an OBD adapter/.test(rows[0]) && /66:1E:87:C6:9E:3F/.test(rows[0]), rows.join(' | '));
await page.click('#nativePicker .npRow');
await page.waitForSelector('#liveWrap', { state: 'visible', timeout: 40000 });
await sleep(3000);
const a = await page.evaluate(() => ({ rpm: window.__app.App.live.rpm, pill: document.querySelector('#conn').textContent, f: { ...window.__fake, cb: null, onDrop: null, sim: null } }));
check('app layer: pairs first, then connects and shows live RPM', a.rpm > 300 && a.pill === 'OBD adapter' && a.f.bondAsked === 1 && a.f.picker === 1, `rpm ${Math.round(a.rpm)}, pill "${a.pill}", pair requests ${a.f.bondAsked}`);
check('app layer: search stopped once a device was picked', a.f.scanStopped === true);
// adapter loses power (car off), comes back: the app's own reconnect must restore live data without the device list
await page.evaluate(() => { window.__fake.cb = null; window.__fake.onDrop('66:1E:87:C6:9E:3F'); });
await sleep(1000);
const pillDrop = await page.textContent('#conn');
await sleep(12000);
const b = await page.evaluate(() => { const before = window.__app.App.live.rpm; return { pill: document.querySelector('#conn').textContent, running: window.__app.App.running, picker: window.__fake.picker, connects: window.__fake.connects }; });
const r1 = await page.evaluate(() => window.__app.App.live.rpm); await sleep(1500); const r2 = await page.evaluate(() => window.__app.App.live.rpm);
check('app layer: car off and on again reconnects by itself, no device list', b.running && b.pill === 'OBD adapter' && b.picker === 1 && b.connects >= 2 && r1 !== r2, `after drop "${pillDrop}", now "${b.pill}", connects ${b.connects}, rpm ${Math.round(r1)}→${Math.round(r2)}`);
// fresh page (app reopened): one tap connects to the remembered adapter
await page.reload({ waitUntil: 'load' });
await page.evaluate(() => { window.__fake.bonded = true; localStorage.removeItem('il_nativeDev'); });   // forget the saved one: the paired list must be enough
await page.click('#bConnect');
await page.waitForSelector('#liveWrap', { state: 'visible', timeout: 40000 });
await sleep(2000);
const c = await page.evaluate(() => ({ rpm: window.__app.App.live.rpm, picker: window.__fake.picker, bondAsked: window.__fake.bondAsked }));
await page.click('nav button[data-v=set]');
const log = await page.textContent('#connLog');
check('app layer: a paired adapter connects in one tap, no search list', c.rpm > 300 && c.picker === 0 && c.bondAsked === 0 && /found paired adapter "VEEPEAK"/.test(log) && /already paired/.test(log), `rpm ${Math.round(c.rpm)}, device list shown ${c.picker}x`);
check('app layer: no console errors', errors.length === 0, errors.slice(0, 5).join(' | '));
console.log('\n--- log ---\n' + log);
await browser.close(); server.close();
console.log(failed ? '\nFAILED' : '\nALL PASSED'); process.exit(failed ? 1 : 0);
