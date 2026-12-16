'use strict';
// The app's own settings (benpaq 2026-12-05), kept in %APPDATA%\armeniabot Activities\settings.json so updates keep them.
//   showUnported     the games that aren't in the app yet stay in the library, marked "Not available yet" (off: hidden)
//   desktopShortcut  an update puts the desktop shortcut back (off: updates leave the desktop alone, updater.js)
//   richPresence     Discord shows what you're playing in the app (presence.js)
//   crystalBrowser   Procedural Crystal plays as its browser version, not the native port (build 17, native/host.js)
//   creatorBrowser   Custom Emerald plays as its browser version, not the native port (build 18)
//   boundlessBrowser Pokémon Boundless plays as its browser version, not the native port (build 19)
//   waddleBrowser    Club Penguin plays as its browser version, not the native port on Ruffle (build 24)
//   belthasarBrowser Chrono Trigger plays as its browser version, not the native port (build 27)
//   rogueBrowser     PokéRogue plays as its browser version in the library, not in its own window (build 28)
//   fusionBrowser    Pokémon Infinite Fusion plays as its browser version, not the native port (build 30)
//   quest64Browser   Quest 64 plays as its browser version, not the native port (2026-12-09)
//   nookBrowser      Animal Crossing plays as its browser version, not the native port (Nookery.exe, build 32)
//   mk64Browser      Mario Kart 64 plays as its browser version, not the native port (SpaghettiKart for Windows, build 33)
//   sims2Browser     The Sims 2 plays as its browser version, not the copy made on this PC (2026-12-14, native/sims2.js)
//   kartBrowser      Mario Kart: Double Dash!! plays as its browser version, not the PC copy built from the disc (2026-12-14)
//   trayOnClose      closing the window keeps the app in the taskbar's tray, like Steam (build 21, tray.js); off: it quits
//   openAtLogin      the app starts when you sign in to Windows (2026-12-15, library idea 12)
//   startMinimized   started with Windows: it opens minimized, or only in the tray when trayOnClose is on
//   autoLaunchLast   on start, the game you played last opens by itself
//   blockAds         ads in videos (YouTube, Twitch in Armiinia Home's theater) are blocked (2026-12-16, adblock.js)
const fs = require('fs');
const path = require('path');

const DEFAULTS = Object.freeze({ showUnported: true, desktopShortcut: true, richPresence: true, crystalBrowser: false, creatorBrowser: false, boundlessBrowser: false, waddleBrowser: false, belthasarBrowser: false, rogueBrowser: false, fusionBrowser: false, quest64Browser: false, nookBrowser: false, mk64Browser: false, sims2Browser: false, kartBrowser: false, trayOnClose: false, openAtLogin: false, startMinimized: false, autoLaunchLast: false, blockAds: true });

function clean(o) {
  const out = { ...DEFAULTS };
  for (const k of Object.keys(DEFAULTS)) if (o && typeof o[k] === typeof DEFAULTS[k]) out[k] = o[k];
  return out;
}

function createSettings(dir, onChange = () => {}) {
  const file = path.join(dir, 'settings.json');
  let cur;
  try { cur = clean(JSON.parse(fs.readFileSync(file, 'utf8'))); } catch { cur = { ...DEFAULTS }; }
  return {
    all: () => ({ ...cur }),
    get: k => cur[k],
    // only the known keys, and only their own type; gives back every setting
    set(k, v) {
      if (!(k in DEFAULTS) || typeof v !== typeof DEFAULTS[k]) return { ...cur };
      if (cur[k] === v) return { ...cur };
      cur = { ...cur, [k]: v };
      try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file + '.part', JSON.stringify(cur, null, 2)); fs.renameSync(file + '.part', file); } catch { /* kept for this run */ }
      try { onChange({ ...cur }); } catch { /* fine */ }
      return { ...cur };
    }
  };
}

module.exports = { createSettings, DEFAULTS };
