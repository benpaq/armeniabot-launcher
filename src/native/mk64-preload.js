'use strict';
// The preload of Mario Kart 64's page window (src/native/mk64.js). The bot's own MK64 page runs in it with
// everything it does on the web (the race room, the netcode, the solo save on the bot, making the game files from
// your ROM), but the game is a Windows program beside it (SpaghettiKart built natively), not mk64.wasm. This gives the
// page window.armeniaNativeGame:
//   token                  the library's sign-in (the page asks the bot for its race ticket with it)
//   ready(onStatus)        a promise of the build the page tells the room it runs (mk64-native-N: no rollback for this
//                          game), once the Windows program is down from the bot; onStatus(text, frac) meanwhile
//   fs                     the game's files (/mk64/<name>) on this PC's disk: writeFile, readFile, unlink
//   start(settings, hooks) start the game; its questions each frame (pace, pads) and what it says (back, racing, ach,
//                          print, ended) come to the page's hooks, which answer at once
//   face(racer, rgba)      a racer's Discord picture for the game (32 x 32 RGBA, or null)
//   rom()                  the Mario Kart 64 ROM in the ROMs folder ({ name, data }), or null
//   close()                back to the library: this window and the game close
const { contextBridge, ipcRenderer } = require('electron');

const info = ipcRenderer.sendSync('mk64:info') || {};

function fsError(code) { const e = new Error(code); e.code = code; e.errno = code === 'ENOENT' ? 44 : 28; return e; }
function fsCall(op, ...args) {
  const r = ipcRenderer.sendSync('mk64:fs', op, ...args);
  if (r && r.error) throw fsError(r.error);
  return r ? r.value : undefined;
}

let hooks = null;
const hook = (name, ...a) => {
  if (!hooks || typeof hooks[name] !== 'function') return undefined;
  try { return hooks[name](...a); } catch (err) { console.error('[mk64 native]', name, err); return undefined; }
};
// the game asks (it waits for the answer): how many frames to run now, and the race's pads for this frame
ipcRenderer.on('mk64:pace', (e, seq) => {
  const r = hook('pace');
  const n = Array.isArray(r) ? r[0] | 0 : 1;
  ipcRenderer.send('mk64:answer', seq, 'p', n, Array.isArray(r) && r[1] ? 1 : 0);
});
ipcRenderer.on('mk64:pads', (e, seq, bytes, size, count, hash) => {
  const r = hook('pads', bytes, size, count, hash);
  ipcRenderer.send('mk64:answer', seq, 'd', r instanceof Uint8Array && r.length === bytes.length ? r : bytes);
});
// the Windows program coming down from the bot (mk64.js engine()): status, then ready (its build) or fail
let build = String(info.build || ''), fail = String(info.fail || ''), onStatus = null;
const waiters = [];
const settle = () => { if (!build && !fail) return; for (const w of waiters.splice(0)) (build ? w.ok(build) : w.no(new Error(fail))); };
// what the game says
ipcRenderer.on('mk64:said', (e, what, ...a) => {
  if (what === 'status') { if (onStatus) try { onStatus(String(a[0] || ''), a[1]); } catch { /* fine */ } return; }
  if (what === 'ready') { build = String(a[0] || ''); settle(); return; }
  if (what === 'fail' && !hooks) { fail = String(a[0] || 'The PC version did not come down.'); settle(); return; }
  hook(what, ...a);
});

contextBridge.exposeInMainWorld('armeniaNativeGame', {
  token: String(info.token || ''),
  ready: f => { onStatus = typeof f === 'function' ? f : null; return new Promise((ok, no) => { waiters.push({ ok, no }); settle(); }); },
  signin: () => ipcRenderer.invoke('mk64:signin'),
  fs: {
    writeFile(path, data) {
      const b = typeof data === 'string' ? new TextEncoder().encode(data) : data instanceof Uint8Array ? data : new Uint8Array(data);
      fsCall('write', String(path), b);
    },
    readFile(path, o) {
      const v = fsCall('read', String(path));
      return o && o.encoding === 'utf8' ? new TextDecoder().decode(v) : v;
    },
    unlink(path) { fsCall('unlink', String(path)); }
  },
  start: (settings, h) => { hooks = h || {}; ipcRenderer.send('mk64:start', JSON.parse(JSON.stringify(settings || {}))); },
  face: (racer, rgba) => ipcRenderer.send('mk64:face', racer | 0, rgba instanceof Uint8Array && rgba.length === 4096 ? rgba : null),
  rom: () => ipcRenderer.sendSync('mk64:rom') || null,
  close: () => ipcRenderer.send('mk64:close')
});
// the page goes away (a reload after a race, or the window closing): its game goes too
window.addEventListener('pagehide', () => ipcRenderer.send('mk64:page-gone'));
