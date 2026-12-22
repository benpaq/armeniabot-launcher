'use strict';
// The preload of Pokémon Boundless's page window (src/native/boundless.js). The bot's own Boundless page runs in it
// with everything it does on the web (the lobby, LOOK, RULES, the ROM steps, Showdown battles, the save on the bot,
// co-op), but the game is a Windows program beside it (LÖVE), not love.js. This gives the page:
//   window.armeniaNativeGame.fs     the game's files the way love.js's Module.FS has them: /tmp/... (the files the
//                                   page and the game hand each other) and the save folder (/home/web_user/love/g3link
//                                   = this PC's own save folder for the player)
//   .start({ status, link, fail })  get the game ready and start it (the page's status line hears how it goes; the
//                                   game's pcgweb: links come to link)
//   .go()                           the page's files are in: the game may start
//   .rom(sha1)                      a ROM from the ROMs folder by its SHA-1, or null
//   .close()                        START > QUIT: the game and this window close
// and it watches the page: the window shows while the lobby, a card or the loading screen is up and hides while you
// play (the game's window comes forward), and the page's buttons over the game (SAVES, LOOK, RULES) become buttons
// in the game's own window.
const { contextBridge, ipcRenderer } = require('electron');

const bin = v => (v instanceof Uint8Array ? v : null);
function fsError(code) { const e = new Error(code); e.code = code; e.errno = code === 'ENOENT' ? 44 : 28; return e; }
function call(op, ...args) {
  const r = ipcRenderer.sendSync('boundless:fs', op, ...args);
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
    const b = typeof data === 'string' ? new TextEncoder().encode(data) : bin(data) || new Uint8Array(data);
    call('write', String(path), b);
  },
  unlink(path) { call('unlink', String(path)); },
  rename(from, to) { call('rename', String(from), String(to)); },
  readdir(path) { return call('readdir', String(path)); },
  mkdirTree(path) { call('mkdir', String(path)); },
  mkdir(path) { call('mkdir', String(path)); },
  stat(path) { return call('stat', String(path)); },
  analyzePath(path) { try { return { exists: !!call('stat', String(path)) }; } catch { return { exists: false }; } },
  isDir(mode) { return (mode & 0o170000) === 0o040000; }
};

let hooks = null;
ipcRenderer.on('boundless:status', (e, text, part) => { if (hooks && hooks.status) try { hooks.status(String(text), part); } catch { /* the page's */ } });
ipcRenderer.on('boundless:link', (e, url) => { if (hooks && hooks.link) try { hooks.link(String(url)); } catch { /* the page's */ } });
ipcRenderer.on('boundless:fail', (e, text) => { if (hooks && hooks.fail) try { hooks.fail(String(text)); } catch { /* the page's */ } });
// a button in the game's window was pressed: the page's own button
ipcRenderer.on('boundless:button', (e, id) => {
  const b = document.getElementById(String(id));
  if (b && !b.hidden && !b.disabled) b.click();
});

contextBridge.exposeInMainWorld('armeniaNativeGame', {
  fs,
  start: h => { hooks = h || {}; ipcRenderer.send('boundless:start'); },
  go: () => ipcRenderer.send('boundless:go'),
  rom: sha => { const r = ipcRenderer.sendSync('boundless:rom', String(sha)); return r ? bin(r) : null; },
  close: () => ipcRenderer.send('boundless:close')
});

// ---- what shows: this window, or the game ------------------------------------------------------------------------
const CARDS = ['lb-modal', 'look', 'rules', 'pick', 'first'];
const BUTTONS = ['saves-btn', 'look-btn', 'rules-btn'];
function shown(id) { const e = document.getElementById(id); return !!(e && !e.hidden && getComputedStyle(e).display !== 'none'); }
let lastView = null, lastButtons = null;
function look() {
  if (!document.body) return;
  const lobby = document.body.classList.contains('lobby-on');
  const boot = shown('boot');
  const card = CARDS.some(shown);
  const view = lobby || boot || card ? (lobby || boot ? 'page' : 'card') : 'game';
  if (view !== lastView) { lastView = view; ipcRenderer.send('boundless:view', view); }
  const buttons = view === 'game' ? BUTTONS.filter(shown).map(id => `${id}\t${document.getElementById(id).textContent.trim()}`).join('\n') : '';
  if (buttons !== lastButtons) { lastButtons = buttons; ipcRenderer.send('boundless:buttons', buttons); }
}
window.addEventListener('DOMContentLoaded', () => {
  if (!/^https?:$/.test(location.protocol)) return;       // (the app's own "can't reach it" page: it stays on screen)
  new MutationObserver(look).observe(document.body, { attributes: true, subtree: true, childList: true, attributeFilter: ['hidden', 'class', 'style'] });
  setInterval(look, 500);
  look();
});
