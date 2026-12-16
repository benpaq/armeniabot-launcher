'use strict';
// The Steam Deck (benpaq 2026-12-16: "make it specifically for Steam Deck"). The app's Linux build (an AppImage) runs
// on any 64-bit Linux, and this file tells it when it is on a Steam Deck, and whether it was started from Steam's
// Gaming Mode (gamescope: one full-screen window at a time, a controller, no tray, no mouse unless the trackpad):
//   deck        the hardware is a Steam Deck (LCD "Jupiter" or OLED "Galileo"), or Steam says so (SteamDeck=1)
//   steamos     the system is SteamOS (Gaming Mode or Desktop Mode)
//   gamingMode  started inside gamescope: Steam's Gaming Mode on a Deck, or Steam's Big Picture session elsewhere
//   steam       started by Steam (a non-Steam game shortcut: Steam sets SteamGameId / SteamAppId)
// ARMENIABOT_DECK=1 (or 0) and ARMENIABOT_GAMING_MODE=1 (or 0) say it outright, for tests and for trying the
// Deck layout on a normal PC.
const fs = require('fs');

function read(file, f = fs) {
  try { return String(f.readFileSync(file, 'utf8')).trim(); } catch { return ''; }
}

function detect({ env = process.env, platform = process.platform, files = fs } = {}) {
  const out = { linux: platform === 'linux', deck: false, steamos: false, gamingMode: false, steam: false, model: '' };
  if (platform !== 'linux') return out;
  const vendor = read('/sys/devices/virtual/dmi/id/board_vendor', files) || read('/sys/devices/virtual/dmi/id/sys_vendor', files);
  const product = read('/sys/devices/virtual/dmi/id/product_name', files) || read('/sys/devices/virtual/dmi/id/board_name', files);
  if (/^valve/i.test(vendor) && /^(jupiter|galileo)$/i.test(product)) { out.deck = true; out.model = /galileo/i.test(product) ? 'OLED' : 'LCD'; }
  if (env.SteamDeck === '1') out.deck = true;
  out.steamos = /^ID=("?)steamos\1$/m.test(read('/etc/os-release', files));
  out.steam = !!(env.SteamGameId || env.SteamAppId || env.STEAM_COMPAT_APP_ID);
  out.gamingMode = env.SteamGamepadUI === '1' || /gamescope/i.test(env.XDG_CURRENT_DESKTOP || '') || !!env.GAMESCOPE_WAYLAND_DISPLAY;
  if (env.ARMENIABOT_DECK === '1') out.deck = true;
  if (env.ARMENIABOT_DECK === '0') out.deck = false;
  if (env.ARMENIABOT_GAMING_MODE === '1') out.gamingMode = true;
  if (env.ARMENIABOT_GAMING_MODE === '0') out.gamingMode = false;
  return out;
}

// What the app does differently because of it (main.js):
//   fullScreen   the library opens full screen (Gaming Mode always; a Deck's own screen in Desktop Mode too)
//   bigPicture   the library starts in Big Picture (its controller view) the first time
//   keyboard     a text box picked with the controller opens Steam's on-screen keyboard (only Gaming Mode has one to open)
//   x11          Chromium draws through X11 (gamescope's own Wayland is not for apps)
//   offerSteam   offer "Add to Steam" (Linux Desktop Mode with Steam installed, not when already started by Steam)
function plan(d) {
  return {
    fullScreen: !!(d.gamingMode || d.deck),
    bigPicture: !!(d.gamingMode || d.deck),
    keyboard: !!d.gamingMode,
    x11: !!d.gamingMode,
    offerSteam: !!(d.linux && !d.gamingMode && !d.steam)
  };
}

// The child programs (LÖVE, Ruffle, ...) must not see this AppImage's own variables: LÖVE's AppRun would take APPDIR
// for its own folder, and a library path of ours could load the wrong libraries into them. Gives back the AppImage's
// path (for updates and Add to Steam), and takes the variables out of process.env.
function cleanEnv(env = process.env) {
  const appImage = env.APPIMAGE || '';
  const appDir = env.APPDIR || '';
  for (const k of ['APPDIR', 'APPIMAGE', 'ARGV0', 'OWD']) delete env[k];
  // (electron-builder's AppRun puts its own folders first in these: the system's own are what the games want)
  if (appImage && appDir) {
    const inside = p => p === appDir || p.startsWith(appDir.replace(/\/+$/, '') + '/');
    for (const k of ['LD_LIBRARY_PATH', 'PATH', 'XDG_DATA_DIRS', 'GSETTINGS_SCHEMA_DIR']) {
      if (!env[k]) continue;
      const keep = env[k].split(':').filter(p => p && !inside(p));
      if (keep.length) env[k] = keep.join(':'); else delete env[k];
    }
  }
  return appImage;
}

module.exports = { detect, plan, cleanEnv };
