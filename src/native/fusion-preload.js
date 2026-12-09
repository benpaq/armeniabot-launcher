'use strict';
// The preload of Pokémon Infinite Fusion's page window (src/native/fusion.js). The bot's own Infinite Fusion page runs
// in it with everything it does on the web (your save slots, Continue / New Game / co-op runs, the saves on the bot,
// friends on the same map, LINK, duo battles, Poképile, achievements), but the game is the real Windows game beside
// it (Game.exe), not the browser engine. This gives the page window.armeniaNativeGame:
//   .prepare({ status, ready, fail })  get the game's files ready on this PC (the first time: a 2.4 GB download)
//   .copyFrom()                        pick your own Infinite Fusion folder: the files that match are copied from it
//   .start(o)                          start the game: { uid, slot, files: { name: bytes }, boot, scripts, preload }
//   .send(lines)                       messages for the game (one JSON per line, its _net_in)
//   .on({ out, save, removed, exit, toast, pileback })   what the game and the library say
//   .pile(what, nonce)                 Poképile from the in-game PC: the library opens it ('open') / it closed
//   .status(st)                        what you're doing, for the library and Discord
//   .close()                           this window and the game close
const { contextBridge, ipcRenderer } = require('electron');

let prep = null, hooks = {};
const call = (name, ...a) => { const f = hooks[name]; if (typeof f === 'function') { try { f(...a); } catch { /* the page's */ } } };
ipcRenderer.on('fusion:status', (e, text, frac) => { if (prep && prep.status) try { prep.status(String(text), frac); } catch { /* the page's */ } });
ipcRenderer.on('fusion:ready', () => { if (prep && prep.ready) try { prep.ready(); } catch { /* the page's */ } });
ipcRenderer.on('fusion:fail', (e, text) => { if (prep && prep.fail) try { prep.fail(String(text)); } catch { /* the page's */ } });
ipcRenderer.on('fusion:out', (e, text) => call('out', String(text)));
ipcRenderer.on('fusion:save', (e, name, data) => call('save', String(name), data instanceof Uint8Array ? data : new Uint8Array(data || [])));
ipcRenderer.on('fusion:removed', (e, name) => call('removed', String(name)));
ipcRenderer.on('fusion:started', () => call('started'));
ipcRenderer.on('fusion:exit', (e, code, crash) => call('exit', code, crash ? String(crash) : ''));
ipcRenderer.on('fusion:toast', (e, text) => call('toast', String(text)));
ipcRenderer.on('fusion:pileback', (e, what, nonce) => call('pileback', String(what), String(nonce)));

const bytes = v => (v instanceof Uint8Array ? v : typeof v === 'string' ? new TextEncoder().encode(v) : new Uint8Array(v || []));
contextBridge.exposeInMainWorld('armeniaNativeGame', {
  platform: 'windows-native',
  prepare: h => { prep = h || {}; ipcRenderer.send('fusion:prepare'); },
  copyFrom: () => ipcRenderer.invoke('fusion:copy-from'),
  start: o => {
    const files = {};
    for (const [k, v] of Object.entries((o && o.files) || {})) files[String(k)] = bytes(v);
    return ipcRenderer.invoke('fusion:start', {
      uid: String(o.uid || ''), slot: Number(o.slot) || 0, files, boot: String(o.boot || ''),
      scripts: (o.scripts || []).map(([n, t]) => [String(n), String(t)]),
      preload: (o.preload || []).map(([n, t]) => [String(n), String(t)])
    });
  },
  send: lines => ipcRenderer.send('fusion:in', String(lines || '')),
  on: h => { hooks = h || {}; },
  pile: (what, nonce) => ipcRenderer.send('fusion:pile', String(what), String(nonce)),
  status: st => { try { ipcRenderer.send('fusion:page-status', JSON.parse(JSON.stringify(st || {}))); } catch { /* not plain */ } },
  close: () => ipcRenderer.send('fusion:close')
});
