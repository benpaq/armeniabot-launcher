'use strict';
// The page is the bot's own library (play.armeniabot.com). This tells it that it is inside the PC app,
// which games are ready here, and gives it a few things only the app can do. Nothing else of the
// computer is reachable from the page.
const { contextBridge, ipcRenderer } = require('electron');

const info = ipcRenderer.sendSync('native:info');   // { app, version, build, server, ported }

if (info && location.origin === info.server) {
  const ported = info.ported || {};
  contextBridge.exposeInMainWorld('armeniaNative', {
    app: 'armeniabot Activities',
    version: info.version,
    build: info.build,
    platform: process.platform,
    // a game is ready in the app (ported); every other game says "Not available yet"
    has: id => Object.prototype.hasOwnProperty.call(ported, String(id)),
    ported: () => Object.keys(ported),
    openExternal: url => ipcRenderer.send('native:open', String(url || '')),
    checkForUpdates: () => ipcRenderer.invoke('native:update')
  });
}
