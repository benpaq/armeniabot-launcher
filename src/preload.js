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
    checkForUpdates: () => ipcRenderer.invoke('native:update')
  });
}
