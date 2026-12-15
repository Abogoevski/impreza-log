// Android app only: gives the page a Web-Bluetooth-shaped navigator.bluetooth backed by the phone's native Bluetooth,
// so index.html runs unchanged. Adds what a web page can't do: start pairing (PIN 1234), remember the adapter,
// keep the screen awake, and share exported files.
import { Capacitor } from '@capacitor/core';
import { BleClient } from '@capacitor-community/bluetooth-le';
import { KeepAwake } from '@capacitor-community/keep-awake';
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';

const KEY = 'il_nativeDev';
const full = u => typeof u === 'number' ? '0000' + u.toString(16).padStart(4, '0') + '-0000-1000-8000-00805f9b34fb' : String(u).toLowerCase();
const log = m => { try { if (typeof clog === 'function') clog(m); else console.log(m); } catch (e) {} };
const msg = e => (e && (e.message || e.errorMessage)) || String(e);
const dv = b => b instanceof DataView ? b : ArrayBuffer.isView(b) ? new DataView(b.buffer, b.byteOffset, b.byteLength) : new DataView(b);

function install(Ble) {
  let ready = null;
  const init = () => ready || (ready = (async () => {
    await Ble.initialize();
    log('APP: native Bluetooth ready');
  })().catch(e => { ready = null; throw e; }));

  const OBD_NAME = /veepeak|obd|elm|vlink|vgate|icar|konnwei/i;
  let skipPaired = false;      // a paired adapter that wouldn't connect: fall back to the search list on the next try

  // Android gives nameless results for adapters like this one when searching, but it knows the names of paired devices
  async function pairedAdapter() {
    if (skipPaired) return null;
    try {
      const list = (await Ble.getBondedDevices()).filter(d => OBD_NAME.test(d.name || ''));
      if (list.length) { log('APP: found paired adapter "' + list[0].name + '" in the phone’s Bluetooth list; using it'); return list[0]; }
      log('APP: no paired OBD adapter in the phone’s Bluetooth list; searching');
    } catch (e) { log('APP: could not read paired devices (' + msg(e) + '); searching'); }
    return null;
  }

  // our own search list: the plugin's built-in one shows only "Unknown" for this adapter
  function pickFromScan(services) {
    return new Promise(async (resolve, reject) => {
      const found = new Map(); let names = {}; let done = false;
      try { for (const d of await Ble.getBondedDevices()) names[d.deviceId] = d.name; } catch (e) {}
      const box = document.createElement('div');
      box.id = 'nativePicker';
      box.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(4,10,28,.92);display:flex;flex-direction:column;padding:24px 16px;font:16px/1.4 system-ui,sans-serif;color:#F2EBDD';
      box.innerHTML = '<div style="font-weight:700;font-size:20px;margin-bottom:4px">Pick your adapter</div><div id="npHint" style="opacity:.75;font-size:14px;margin-bottom:12px">Searching… likely OBD adapters are listed first. Unnamed devices show their address.</div><div id="npList" style="flex:1;overflow:auto"></div><button id="npCancel" style="margin-top:12px;padding:14px;border-radius:12px;border:1px solid #F2EBDD55;background:transparent;color:#F2EBDD;font-size:16px">Cancel</button>';
      document.body.appendChild(box);
      const finish = (fn, v) => { if (done) return; done = true; Promise.resolve(Ble.stopLEScan()).catch(() => {}); box.remove(); fn(v); };
      const score = r => (OBD_NAME.test(r.name) ? 1000 : 0) + (r.serial ? 500 : 0) + (r.name ? 100 : 0) + (r.rssi || -100);
      const draw = () => {
        const list = box.querySelector('#npList'); list.textContent = '';
        for (const r of [...found.values()].sort((a, b) => score(b) - score(a))) {
          const b = document.createElement('button');
          b.className = 'npRow';
          b.style.cssText = 'display:block;width:100%;text-align:left;margin:0 0 8px;padding:12px 14px;border-radius:12px;border:1px solid ' + (OBD_NAME.test(r.name) || r.serial ? '#D9A441' : '#F2EBDD33') + ';background:#0F2457;color:#F2EBDD;font-size:16px';
          b.textContent = (r.name || 'Unnamed device') + (r.serial && !OBD_NAME.test(r.name) ? '  (looks like an OBD adapter)' : '');
          const sub = document.createElement('div'); sub.style.cssText = 'opacity:.65;font-size:13px'; sub.textContent = r.deviceId + '   signal ' + (r.rssi == null ? '?' : r.rssi);
          b.appendChild(sub);
          b.onclick = () => finish(resolve, { deviceId: r.deviceId, name: r.name || (r.serial ? 'OBD adapter' : 'Adapter') });
          list.appendChild(b);
        }
      };
      box.querySelector('#npCancel').onclick = () => finish(reject, Object.assign(new Error('cancelled'), { name: 'NotFoundError' }));
      try {
        await Ble.requestLEScan({ allowDuplicates: false }, res => {
          const id = res.device.deviceId, uu = (res.uuids || []).map(x => String(x).toLowerCase());
          found.set(id, { deviceId: id, name: res.device.name || res.localName || names[id] || '', rssi: res.rssi, serial: uu.some(x => services.includes(x)) });
          draw();
        });
        setTimeout(() => { if (!done) { const h = box.querySelector('#npHint'); if (h) h.textContent = found.size ? 'Tap your adapter. If it is not here: ignition ON, adapter plugged in, other OBD apps closed.' : 'Nothing found yet. Check: ignition ON, adapter plugged in, phone Location on, other OBD apps closed.'; } }, 8000);
      } catch (e) { finish(reject, e); }
    });
  }

  function makeDevice(d, remembered) {
    const dev = new EventTarget();
    dev.name = d.name || 'Adapter'; dev.id = d.deviceId;
    let settling = false;
    const dropped = () => { const was = dev.gatt.connected; dev.gatt.connected = false; if (was && !settling) dev.dispatchEvent(new Event('gattserverdisconnected')); };
    const open = () => Ble.connect(d.deviceId, dropped, { timeout: 15000 });
    const server = {
      async getPrimaryServices() {
        const svcs = await Ble.getServices(d.deviceId);
        return svcs.map(s => {
          const chars = s.characteristics.map(c => {
            const ch = new EventTarget();
            ch.uuid = c.uuid; ch.properties = c.properties; ch.value = null;
            ch.startNotifications = async () => {
              await Ble.startNotifications(d.deviceId, s.uuid, c.uuid, v => { ch.value = v; ch.dispatchEvent(new Event('characteristicvaluechanged')); }, { timeout: 25000 });
              return ch;
            };
            ch.getDescriptors = async () => (c.descriptors || []).map(x => ({ uuid: x.uuid }));
            ch.writeValueWithoutResponse = b => Ble.writeWithoutResponse(d.deviceId, s.uuid, c.uuid, dv(b));
            ch.writeValueWithResponse = ch.writeValue = b => Ble.write(d.deviceId, s.uuid, c.uuid, dv(b));
            return ch;
          });
          return { uuid: s.uuid, getCharacteristics: async () => chars };
        });
      }
    };
    dev.gatt = {
      connected: false,
      async connect() {
        settling = true;
        try {
          try { await open(); }
          catch (e) {
            if (remembered) { localStorage.removeItem(KEY); skipPaired = true; throw new Error('the adapter was not reachable (' + msg(e) + '). Tap Connect adapter again to search for it'); }
            throw e;
          }
          dev.gatt.connected = true;
          localStorage.setItem(KEY, JSON.stringify({ deviceId: d.deviceId, name: dev.name }));
          // this adapter stays silent until the phone is paired with it (PIN 1234); a web page can't start that, an app can
          try {
            if (await Ble.isBonded(d.deviceId)) log('APP: phone is already paired with the adapter');
            else {
              log('APP: asking Android to pair with the adapter. If a prompt appears, enter 1234');
              await Ble.createBond(d.deviceId, { timeout: 60000 });
              log('APP: paired');
            }
          } catch (e) { log('APP: pairing did not finish (' + msg(e) + '); carrying on'); }
          if (!dev.gatt.connected) { log('APP: link dropped while pairing; opening it again'); await open(); dev.gatt.connected = true; }
          return server;
        } finally { settling = false; }
      },
      disconnect() { const was = dev.gatt.connected; dev.gatt.connected = false; Promise.resolve(Ble.disconnect(d.deviceId)).catch(() => {}); if (was) dev.dispatchEvent(new Event('gattserverdisconnected')); }
    };
    return dev;
  }

  const bluetooth = {
    async requestDevice(opts) {
      try {
        await init();
        if (!(await Ble.isEnabled())) throw new Error('Bluetooth is switched off on the phone');
        let saved = null; try { saved = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) {}
        if (saved && saved.deviceId) { log('APP: using the adapter remembered from last time (' + (saved.name || saved.deviceId) + ')'); return makeDevice(saved, true); }
        try { if (!(await Ble.isLocationEnabled())) throw new Error('Location is switched off. Android needs Location on to find Bluetooth devices'); }
        catch (e) { if (/Location is switched off/.test(msg(e))) throw e; }
        const paired = await pairedAdapter();
        if (paired) return makeDevice({ deviceId: paired.deviceId, name: paired.name }, true);
        const d = await pickFromScan(((opts && opts.optionalServices) || []).map(full));
        log('APP: picked "' + d.name + '" ' + d.deviceId + ' from the search list');
        return makeDevice(d, false);
      } catch (e) {
        const m = msg(e);
        if (/cancel/i.test(m)) { const x = new Error('cancelled'); x.name = 'NotFoundError'; throw x; }
        if (/permission|denied/i.test(m)) throw new Error('Android blocked Bluetooth for ImprezaLog. Open the phone’s Settings → Apps → ImprezaLog and turn on Location and Nearby devices');
        throw e instanceof Error ? e : new Error(m);
      }
    }
  };
  Object.defineProperty(navigator, 'bluetooth', { configurable: true, value: bluetooth });

  window.__nativeForget = () => localStorage.removeItem(KEY);
  window.__nativeKeepAwake = () => KeepAwake.keepAwake().catch(() => {});
  window.__nativeDownload = async (name, txt) => {
    const r = await Filesystem.writeFile({ path: name, data: txt, directory: Directory.Cache, encoding: Encoding.UTF8 });
    await Share.share({ title: name, files: [r.uri] });
  };
}

const test = window.__bleClientForTest;
if (test) install(test);
else if (Capacitor.isNativePlatform()) install(BleClient);
