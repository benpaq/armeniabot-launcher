'use strict';
// The preload of Chrono Trigger's page window (src/native/belthasar.js). The bot's own Belthasar page runs in it with
// everything it does in the browser (the lobby, ct_assets.dat in this window's storage, the party link and options,
// the saves), but its engine is the app's Windows program instead of belthasar.wasm. This gives the page
// (window.armeniaNativeGame, play.js's NATIVE):
//   .belthasar          true (this is the Belthasar window)
//   .signin()           your sign-in, from the library (what the library hands a page in its frame) -> Promise<token>
//   .start({ files, assetsSha, flags, args, net })   start the game: its files, the start's options, its arguments
//   .push(first, recs)  the party's frames from the bot (9-byte records from frame `first`)
//   .flag(which, v)     an option while it runs (the volume)
//   .view('game'|'page') the game is on (this window hides) / this window is wanted again
//   .close()            this window and the game close; the library comes forward
//   .on(fn)             what the game says: { t: S|H|R|A|I|M|V|line|status|fail|end, ... }
const { contextBridge, ipcRenderer } = require('electron');

const listeners = new Set();
ipcRenderer.on('belthasar:ev', (e, ev) => { for (const fn of listeners) { try { fn(ev); } catch (err) { console.error(err); } } });
const bytes = v => (v instanceof Uint8Array ? v : v instanceof ArrayBuffer ? new Uint8Array(v) : null);

contextBridge.exposeInMainWorld('armeniaNativeGame', {
  belthasar: true,
  signin: () => ipcRenderer.invoke('belthasar:signin'),
  start: o => {
    const files = {};
    for (const [k, v] of Object.entries((o && o.files) || {})) { const b = bytes(v); if (b) files[String(k)] = b; }
    const flags = Array.isArray(o && o.flags) ? o.flags.map(([w, v]) => [Number(w) | 0, Number(v) | 0]) : [];
    const args = Array.isArray(o && o.args) ? o.args.map(String) : [];
    ipcRenderer.send('belthasar:start', { files, assetsSha: String((o && o.assetsSha) || ''), flags, args, net: !!(o && o.net) });
  },
  push: (first, recs) => { const b = bytes(recs); if (b) ipcRenderer.send('belthasar:push', Number(first), b); },
  flag: (w, v) => ipcRenderer.send('belthasar:flag', Number(w) | 0, Number(v) | 0),
  view: v => ipcRenderer.send('belthasar:view', v === 'game' ? 'game' : 'page'),
  close: () => ipcRenderer.send('belthasar:close'),
  on: fn => { if (typeof fn === 'function') listeners.add(fn); }
});
