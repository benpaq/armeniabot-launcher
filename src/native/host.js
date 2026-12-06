'use strict';
// The native ports in the app (2026-12-06): games that run as a Windows program of their own instead of their web
// page in the app's built-in browser. Only Procedural Crystal so far (crystal.js): its Lua game on LÖVE 11.5, the
// engine it was made for, with the files it plays coming from the bot every start (so the PC and the web always play
// the same build). The engine (love.exe and its DLLs, from love2d.org: scripts/fetch-love.js) and the native layer
// (native/crystal) ship inside the app; nothing of the game itself does, and never a ROM.
//
// The library page asks for a start (with its pass from the bot) and hears what happens: state, ach, status, pile,
// library, close, ended, crash (the 'native:game-event' message, preload.js).
const fs = require('fs');
const path = require('path');
const { createCrystal } = require('./crystal');

// where the engine and the native layers are: inside the installed app (resources\native), or the repo's own
// native\ folder when the app runs from its source (npm start; ARMENIABOT_LOVE for a LÖVE somewhere else)
function nativeRoot(app) {
  return app.isPackaged ? path.join(process.resourcesPath, 'native') : path.join(__dirname, '..', '..', 'native');
}
function loveExe(app) {
  if (process.env.ARMENIABOT_LOVE) return process.env.ARMENIABOT_LOVE;
  return path.join(nativeRoot(app), 'love', process.platform === 'win32' ? 'love.exe' : 'love');
}

// a picture (any format Chromium reads) as 24 x 24 RGBA, the way the game wants a friend's Discord picture
function rgba24(nativeImage, buf) {
  const img = nativeImage.createFromBuffer(buf);
  if (img.isEmpty()) return null;
  const px = img.resize({ width: 24, height: 24, quality: 'good' }).toBitmap();   // (BGRA, Chromium's own order)
  if (px.length !== 24 * 24 * 4) return null;
  const out = Buffer.alloc(px.length);
  for (let i = 0; i < px.length; i += 4) { out[i] = px[i + 2]; out[i + 1] = px[i + 1]; out[i + 2] = px[i]; out[i + 3] = px[i + 3]; }
  return out;
}

function createNative({ app, net, nativeImage, dialog, shell, roms, server, userAgent, getWindow, send, log = console }) {
  const has = id => id === 'crystal' && fs.existsSync(loveExe(app)) && fs.existsSync(path.join(nativeRoot(app), 'crystal', 'conf.lua'));
  const dataRoot = path.join(app.getPath('userData'), 'native');
  // what happened, for the library page; the library's window comes forward when the game hands back to it
  function emit(ev) {
    const w = getWindow();
    if (['library', 'close', 'ended', 'crash'].includes(ev.type) || (ev.type === 'pile' && ev.what === 'open')) {
      if (w && !w.isDestroyed()) { if (w.isMinimized()) w.restore(); w.show(); w.focus(); }
    }
    send(ev);
  }
  async function pickRom(kind) {
    const rom = !kind || kind === 'rom';
    const r = await dialog.showOpenDialog(getWindow() || undefined, {
      title: rom ? 'Pick your Pokémon Crystal ROM' : 'Pick a file', defaultPath: roms.folder, properties: ['openFile'],
      filters: rom ? [{ name: 'Pokémon Crystal (.gbc, or a .zip with it)', extensions: ['gbc', 'gb', 'zip'] }, { name: 'All files', extensions: ['*'] }] : []
    });
    if (r.canceled || !r.filePaths[0]) return null;
    const full = r.filePaths[0];
    const st = fs.statSync(full);
    if (!st.isFile() || st.size > 64 * 1024 * 1024) return null;
    return { name: path.basename(full), data: fs.readFileSync(full) };
  }
  const games = {
    crystal: createCrystal({
      server, fetch: (url, o) => net.fetch(url, o), WebSocket: globalThis.WebSocket || null, userAgent,
      dataDir: path.join(dataRoot, 'crystal'),
      shimDir: path.join(nativeRoot(app), 'crystal'),
      runtime: () => ({ exe: loveExe(app), args: [] }),
      // LÖVE keeps a game's saves in %APPDATA%\LOVE\<identity> (the cries the game asks for go there too)
      saveRoot: () => path.join(app.getPath('appData'), process.platform === 'win32' || process.platform === 'darwin' ? 'LOVE' : 'love'),
      roms: { folder: roms.folder, list: async () => roms.list(), read: async name => Buffer.from(roms.read(name)) },
      pickRom,
      openFolder: dir => shell.openPath(dir),
      toRgba24: buf => { try { return rgba24(nativeImage, buf); } catch { return null; } },
      emit, log
    })
  };
  return {
    has,
    async launch(id, o) {
      if (!has(id)) throw new Error('This game has no native port in this app.');
      return games[id].launch({ ticket: o && o.ticket, channel: (o && o.channel) || '' });
    },
    running: id => !!(games[id] && games[id].running()),
    front: id => { if (games[id]) games[id].front(); },
    write: (id, name, text) => { if (games[id]) games[id].write(name, text); },
    toast: (id, kind, title, body) => { if (games[id]) games[id].toast(kind, title, body); },
    anyRunning: () => Object.values(games).some(g => g.running()),
    stopAll: () => { for (const g of Object.values(games)) g.stop(); },
    logFile: id => (games[id] ? games[id].logFile : '')
  };
}

module.exports = { createNative, rgba24, loveExe, nativeRoot };
