'use strict';
// The page is the bot's own library (play.armeniabot.com). This tells it that it is inside the PC app, which
// games are ready here and installed, and gives it the few things only the app can do (install, uninstall,
// the ROMs folder). Nothing else of the computer is reachable from the page.
const { contextBridge, ipcRenderer } = require('electron');

const info = ipcRenderer.sendSync('native:info');   // { app, version, build, server, games, romFolder }

if (info && location.origin === info.server) {
  let games = info.games || {};                       // id -> { ported, builtin, online, installed, update, busy, progress, size, error, rom }
  const listeners = new Set();
  ipcRenderer.on('native:games', (e, next) => {
    games = next || {};
    for (const fn of listeners) { try { fn(); } catch { /* the page's own */ } }
  });
  const copy = o => JSON.parse(JSON.stringify(o || { ported: false }));
  // the app's settings (settings.js) and whether the window is full screen; the page hears when either changes
  let settings = info.settings || {}, full = !!info.fullscreen;
  ipcRenderer.on('native:settings', (e, next) => { settings = next || {}; for (const fn of listeners) { try { fn(); } catch { /* the page's own */ } } });
  ipcRenderer.on('native:fullscreen', (e, on) => { full = !!on; for (const fn of listeners) { try { fn(); } catch { /* the page's own */ } } });
  contextBridge.exposeInMainWorld('armeniaNative', {
    app: 'armeniabot Activities',
    version: info.version,
    build: info.build,
    platform: process.platform,
    // a game is ready in the app (ported); every other game says "Not available yet"
    has: id => !!(games[String(id)] && games[String(id)].ported),
    // { ported, builtin, online, installed, update, busy, progress (0..1), size (bytes), error, rom }
    state: id => copy(games[String(id)]),
    install: id => ipcRenderer.invoke('native:install', String(id)),
    uninstall: id => ipcRenderer.invoke('native:uninstall', String(id)),
    // called when any game's state changes (an install's progress, a new list of ready games)
    onChange: fn => { if (typeof fn === 'function') listeners.add(fn); },
    // the player's own ROMs, in Documents\armeniabot Activities\ROMs (never uploaded)
    roms: {
      folder: info.romFolder,
      list: () => ipcRenderer.invoke('native:roms', 'list'),
      read: name => ipcRenderer.invoke('native:roms', 'read', String(name)),
      open: () => ipcRenderer.invoke('native:roms', 'open'),
      // the PC's own file picker, starting in the ROMs folder: { name, data } or null (accept: the game's ".nds,.zip" list)
      pick: accept => ipcRenderer.invoke('native:roms', 'pick', String(accept || ''))
    },
    openExternal: url => ipcRenderer.send('native:open', String(url || '')),
    checkForUpdates: () => ipcRenderer.invoke('native:update'),
    // { showUnported, desktopShortcut } (build 8), richPresence (build 9)
    settings: {
      get: () => JSON.parse(JSON.stringify(settings)),
      set: (key, value) => ipcRenderer.invoke('native:settings', String(key), value).then(all => { if (all) settings = all; return all; })
    },
    // Discord rich presence (build 9): what's open now, { id, title, details, state, image, icon } or null; the app
    // shows it only while the richPresence setting is on
    presence: g => ipcRenderer.send('native:presence', g && typeof g === 'object' ? JSON.parse(JSON.stringify(g)) : null),
    // { on, ready, connected, user, error, tries } (build 11)
    presenceStatus: () => ipcRenderer.invoke('native:presence-status'),
    // the window's full screen (F11 / Alt+Enter do the same): isOn(), toggle(on?) (build 8)
    fullscreen: {
      isOn: () => full,
      toggle: on => ipcRenderer.invoke('native:fullscreen', typeof on === 'boolean' ? on : undefined)
    }
  });
}
