'use strict';
// The preload of Animal Crossing's page window (src/native/nook.js). The bot's own Animal Crossing page runs in it with
// everything it does on the web (the towns, the bot link, the town saves, the train, "My own town", HD pictures), but
// the game is a Windows program beside it (Nookery.exe), not the browser build. This gives the page
// window.armeniaNativeGame:
//   nook: true                      (the page knows it's this one)
//   fs                              files the way the browser build's FS has them: /nook/... (the game's own folder)
//                                   and /keep/... (what the page keeps between plays; in a browser that's OPFS)
//   signin()                        the library's Discord sign-in (what the library hands the page in its frame)
//   disc() / pickDisc() / forgetDisc()   the player's disc image: in the ROMs folder, or picked anywhere on the PC
//   prepare(mode)                   empty save folders for this start
//   hd({ version, files, on })      the HD pack's list (placeholders on this PC) or off
//   start({ name })                 the game starts (with the player's name for Rover's question)
//   net(bytes) / state(on, seat, need) / clock(s) / volume(m, mu, s) / remerge(path) / people(list)
//                                   the town link, the way web_town.c has it in the browser
//   toast(text) / view('game'|'page') / line(text) / close()
//   on(fn)                          what the game says: { type: net|event|dirty|line|volume|ended, ... }
const { contextBridge, ipcRenderer } = require('electron');

function fsError(code) { const e = new Error(code); e.code = code; e.errno = code === 'ENOENT' ? 44 : 28; return e; }
function call(op, ...args) {
  const r = ipcRenderer.sendSync('nook:fs', op, ...args);
  if (r && r.error) throw fsError(r.error);
  return r ? r.value : undefined;
}
const fs = {
  readFile(path, o) {
    const v = call('read', String(path));
    if (o && o.encoding === 'utf8') return new TextDecoder().decode(v);
    return v;
  },
  writeFile(path, data) {
    const b = typeof data === 'string' ? new TextEncoder().encode(data) : data instanceof Uint8Array ? data : new Uint8Array(data);
    call('write', String(path), b);
  },
  unlink(path) { call('unlink', String(path)); },
  readdir(path) { return call('readdir', String(path)); },
  mkdirTree(path) { call('mkdir', String(path)); },
  mkdir(path) { call('mkdir', String(path)); },
  stat(path) { return call('stat', String(path)); },
  isFile(mode) { return (mode & 0o170000) === 0o100000; },
  isDir(mode) { return (mode & 0o170000) === 0o040000; }
};

const listeners = new Set();
ipcRenderer.on('nook:ev', (e, ev) => { for (const fn of listeners) { try { fn(ev); } catch { /* the page's */ } } });
const ask = (ch, ...a) => ipcRenderer.invoke('nook:ask', ch, ...a);
const tell = (ch, ...a) => ipcRenderer.send('nook:tell', ch, ...a);

contextBridge.exposeInMainWorld('armeniaNativeGame', {
  nook: true,
  fs,
  signin: () => ipcRenderer.invoke('nook:signin'),
  disc: () => ask('disc'),
  pickDisc: () => ask('pickDisc'),
  forgetDisc: () => ask('forgetDisc'),
  prepare: mode => ask('prepare', String(mode)),
  hd: o => ask('hd', { version: String((o && o.version) || ''), files: (o && Array.isArray(o.files)) ? o.files.map(f => String(Array.isArray(f) ? f[0] : f)) : [], on: !!(o && o.on) }),
  start: o => ask('start', { name: String((o && o.name) || '') }),
  net: bytes => tell('net', bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)),
  state: (on, seat, need) => tell('state', !!on, Number.isInteger(seat) ? seat : -1, !!need),
  clock: s => tell('clock', Number(s) || 0),
  volume: (m, mu, s) => tell('volume', Number(m), Number(mu), Number(s)),
  remerge: p => ask('remerge', String(p)),
  people: list => tell('people', (Array.isArray(list) ? list : []).map(p => ({ seat: Number(p.seat), id: String(p.id || ''), name: String(p.name || '') }))),
  toast: t => tell('toast', String(t || '')),
  view: v => tell('view', v === 'game' ? 'game' : 'page'),
  line: t => tell('line', String(t || '')),
  close: () => tell('close'),
  on: fn => { if (typeof fn === 'function') listeners.add(fn); }
});
