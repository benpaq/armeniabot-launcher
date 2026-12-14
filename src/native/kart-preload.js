'use strict';
// The preload of Mario Kart: Double Dash!!'s page window (src/native/kart.js). The bot's own Mario Kart page runs in it
// with everything it does on the web (the lobby, the room, custom tracks, pictures, the saves on the bot), but the
// game is a Windows program beside it that this PC built from its own disc, not mkdd.wasm. This gives the page
// window.armeniaNativeGame:
//   game, token            'kart'; the library's sign-in (the page asks the room with it)
//   status()               { build, disc, compat, needs, building }: is the PC copy built (and the newest), the disc
//   build(onProgress)      build it now (the page shows onProgress({ step, text, frac, error })); resolves when done
//   cancel(), pickDisc()   stop a build; pick the disc image by hand ({ ok, disc } or { ok: false, why })
//   fs                     the game's folder on this PC (avatars/<id>.rgba, custom-track.pack, saves/...):
//                          writeFile, readFile, stat, unlink
//   start(vars, hooks)     start the game with the page's environment; its online half comes to hooks.message(type,
//                          bytes) and goes back with toGame(type, bytes); what happens to hooks.said(what, ...)
//   toGame(type, bytes)    to the game (page_host.cpp's 's' 'r' 'm' 'q')
//   stop(), show(), close() end the game; bring this window back; back to the library (this window and the game close)
//   openLog(which)         the game's log or the build's ('build'), in Notepad
const { contextBridge, ipcRenderer } = require('electron');

const info = ipcRenderer.sendSync('kart:ask-sync', 'info') || {};
const ask = (ch, ...a) => ipcRenderer.sendSync('kart:ask-sync', ch, ...a);

function fsError(code) { const e = new Error(code); e.code = code; return e; }
function fsCall(op, ...args) {
  const r = ipcRenderer.sendSync('kart:ask-sync', 'fs', op, ...args);
  if (r && r.error) throw fsError(r.error);
  return r ? r.value : undefined;
}

let hooks = null, onBuild = null;
const waiters = [];
const hook = (name, ...a) => {
  if (!hooks || typeof hooks[name] !== 'function') return;
  try { hooks[name](...a); } catch (err) { console.error('[kart native]', name, err); }
};
ipcRenderer.on('kart:game', (e, type, bytes) => hook('message', type, bytes));
ipcRenderer.on('kart:said', (e, what, ...a) => {
  if (what === 'build') {
    const st = a[0] || {};
    if (onBuild) try { onBuild(st); } catch { /* fine */ }
    if (st.step === 'done' || st.step === 'failed') for (const w of waiters.splice(0)) (st.step === 'done' ? w.ok(st) : w.no(Object.assign(new Error(st.text || 'The build failed.'), { detail: st.error || '' })));
    return;
  }
  hook('said', what, ...a);
});

contextBridge.exposeInMainWorld('armeniaNativeGame', {
  game: 'kart',
  token: String(info.token || ''),
  status: () => ask('status'),
  build: f => {
    onBuild = typeof f === 'function' ? f : null;
    return new Promise((ok, no) => {
      waiters.push({ ok, no });
      const st = ask('build');
      if (st && st.building && onBuild) try { onBuild(st.building); } catch { /* fine */ }
    });
  },
  cancel: () => ask('cancel'),
  pickDisc: () => ipcRenderer.invoke('kart:ask', 'pickDisc'),
  fs: {
    writeFile(path, data) {
      const b = typeof data === 'string' ? new TextEncoder().encode(data) : data instanceof Uint8Array ? data : new Uint8Array(data);
      fsCall('write', String(path), b);
    },
    readFile(path, o) {
      const v = fsCall('read', String(path));
      return o && o.encoding === 'utf8' ? new TextDecoder().decode(v) : v;
    },
    stat(path) { return fsCall('stat', String(path)); },
    unlink(path) { fsCall('unlink', String(path)); }
  },
  start: (vars, h) => { hooks = h || {}; return ipcRenderer.invoke('kart:ask', 'start', JSON.parse(JSON.stringify(vars || {}))); },
  toGame: (type, bytes) => ipcRenderer.send('kart:tell', 'toGame', String(type), bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || [])),
  stop: () => ipcRenderer.send('kart:tell', 'stop'),
  show: () => ipcRenderer.send('kart:tell', 'show'),
  openLog: which => ipcRenderer.send('kart:tell', 'openLog', which === 'build' ? 'build' : 'game'),
  close: () => ipcRenderer.send('kart:tell', 'close')
});
// the page going away (a reload, or the window closing): its game goes too
window.addEventListener('pagehide', () => ipcRenderer.send('kart:tell', 'page-gone'));
