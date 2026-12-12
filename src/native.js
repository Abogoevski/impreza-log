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
            if (remembered) { localStorage.removeItem(KEY); throw new Error('the saved adapter was not reachable (' + msg(e) + '). Tap Connect adapter again to pick it from the list'); }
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
        const d = await Ble.requestDevice({ optionalServices: ((opts && opts.optionalServices) || []).map(full) });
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
