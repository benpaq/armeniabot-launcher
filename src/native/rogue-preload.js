'use strict';
// PokéRogue's own window (rogue.js): the bot's PokéRogue page, told three things before its scripts run:
//   __ARMENIAMON_DEV_TOKEN__  the library's Discord sign-in, which armenia.js hands the bot (/rogue/hello) for its pass
//                             (inside the library a frame asks the library for it; this window has no library above it)
//   armeniaAch                achievements go to the app, which tells the library (its pop-up and the bot)
//   armeniaNativeGame         that it's the PC app's window (fullscreen(), library())
// and a small LIBRARY / FULL SCREEN pill in the top left, shown when the mouse moves there.
const { contextBridge, ipcRenderer } = require('electron');

const token = ipcRenderer.sendSync('rogue:token') || '';
if (token) contextBridge.exposeInMainWorld('__ARMENIAMON_DEV_TOKEN__', token);

const sent = {};
contextBridge.exposeInMainWorld('armeniaAch', {
  unlock(id) {
    id = String(id || '');
    if (!id || sent[id]) return false;
    sent[id] = 1;
    ipcRenderer.send('rogue:ach', { type: 'unlock', id });
    return true;
  },
  add(id, by, goal) {
    id = String(id || '');
    if (!id || sent[id]) return false;
    ipcRenderer.send('rogue:ach', { type: 'add', id, by: Number(by) || 1, goal: Number(goal) || 1 });
    return true;
  }
});
contextBridge.exposeInMainWorld('armeniaNativeGame', {
  app: 'armeniabot Activities', game: 'rogue',
  fullscreen: () => ipcRenderer.send('rogue:fullscreen'),
  library: () => ipcRenderer.send('rogue:library')
});

// ---- the pill: LIBRARY (the library comes forward, the game keeps going) and FULL SCREEN
let full = false;
function pill() {
  if (document.getElementById('armenia-native-pill')) return;
  const css = document.createElement('style');
  css.textContent = `
#armenia-native-pill{position:fixed;left:8px;top:8px;z-index:2147483000;display:flex;gap:6px;opacity:0;transform:translateY(-6px);
  transition:opacity .18s,transform .18s;pointer-events:none;font:700 12px/1 'Segoe UI',system-ui,sans-serif;letter-spacing:.06em}
#armenia-native-pill.on{opacity:1;transform:none;pointer-events:auto}
#armenia-native-pill button{all:unset;cursor:pointer;padding:7px 11px 7px;border-radius:999px;color:#f4f1ea;background:rgba(24,20,36,.82);
  border:1px solid rgba(255,255,255,.22);box-shadow:0 2px 8px rgba(0,0,0,.35)}
#armenia-native-pill button:hover{background:#e5332a;border-color:#e5332a}`;
  const box = document.createElement('div');
  box.id = 'armenia-native-pill';
  const lib = document.createElement('button');
  lib.type = 'button'; lib.textContent = '‹ LIBRARY'; lib.title = 'Show the library (PokéRogue keeps going)';
  lib.addEventListener('click', () => ipcRenderer.send('rogue:library'));
  const fs = document.createElement('button');
  fs.type = 'button'; fs.title = 'Full screen (F11 or Alt+Enter)';
  const label = () => { fs.textContent = full ? 'EXIT FULL SCREEN' : 'FULL SCREEN'; };
  label();
  fs.addEventListener('click', () => ipcRenderer.send('rogue:fullscreen'));
  ipcRenderer.on('rogue:fullscreen', (e, on) => { full = !!on; label(); });
  box.append(lib, fs);
  document.head.append(css);
  document.body.append(box);
  let hide = 0;
  const show = () => { box.classList.add('on'); clearTimeout(hide); hide = setTimeout(() => { if (!box.matches(':hover')) box.classList.remove('on'); }, 2500); };
  // (only near the top left, so it never sits over the game while you play)
  window.addEventListener('mousemove', e => { if (e.clientX < 320 && e.clientY < 120) show(); }, { passive: true });
  box.addEventListener('mouseleave', () => { hide = setTimeout(() => box.classList.remove('on'), 1200); });
  // (armenia.js's own "‹ Library" button is only made inside the library's frame, so there's no second one)
}
if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', pill);
else pill();
