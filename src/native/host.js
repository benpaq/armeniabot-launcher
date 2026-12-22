'use strict';
// The native ports in the app (2026-12-06): games that run as a Windows program of their own instead of their web
// page in the app's built-in browser. Only Procedural Crystal so far (crystal.js): its Lua game on LÖVE 11.5, the
// engine it was made for, with the files it plays coming from the bot every start (so the PC and the web always play
// the same build); and Custom Emerald (creator.js, app build 18), the same engine's Gen 3 side; Gold Guy Drop (drop.js, app build 23); Club Penguin (waddle.js, app build 24), a Flash game, on Ruffle's own desktop
// program (ruffle.exe, scripts/fetch-ruffle.js) instead of LÖVE;
// Chrono Trigger (belthasar.js, app build 27): the Belthasar C engine as a Windows program, downloaded from the bot;
// Pokémon Infinite Fusion (fusion.js, app build 30), a Windows game already: its own Game.exe. The engine (love.exe
// and its DLLs, from love2d.org: scripts/fetch-love.js); and Quest 64 (quest64.js), not a LÖVE game: its N64
// emulator core built for Windows under the bot's own Quest 64 page, in a window of the app's (q64-preload.js); and Mario Kart 64
// (mk64.js, app build 33): SpaghettiKart as a Windows program, downloaded from the bot; and the native layer (native/common, shared, plus
// native/<game>) ship inside the app; nothing of the game itself does, and never a ROM.
//
// The library page asks for a start (with its pass from the bot) and hears what happens: state, ach, status, pile,
// library, close, ended, crash (the 'native:game-event' message, preload.js).
const fs = require('fs');
const path = require('path');
const { createCrystal } = require('./crystal');
const { createCreator } = require('./creator');
const { createBoundless } = require('./boundless');
const { createDrop } = require('./drop');
const { createKh } = require('./kh');
const { createFusion } = require('./fusion');
const { createRogue } = require('./rogue');
const { createQuest64 } = require('./quest64');
const { createWaddle } = require('./waddle');
const { createBelthasar } = require('./belthasar');
const { createMk64 } = require('./mk64');
const { createNook } = require('./nook');
const { createKart } = require('./kart');
const { createSims2 } = require('./sims2');
const { createEngines, forGame, unzip } = require('./engines');
const { createWatch } = require('../applog');
// the engine versions this app build downloads (scripts/engines.js writes it at build time; none when run from source)
const ENGINE_MANIFEST = (() => { try { return require('../engines.json'); } catch { return {}; } })();

// where the engine and the native layers are: inside the installed app (resources\native), or the repo's own
// native\ folder when the app runs from its source (npm start; ARMENIABOT_LOVE for a LÖVE somewhere else)
function nativeRoot(app) {
  return app.isPackaged ? path.join(process.resourcesPath, 'native') : path.join(__dirname, '..', '..', 'native');
}
// (2026-12-11) the engines are downloaded when a game needs them (engines.js): eng.dirOf(name) is where; without eng
// (tests), the old place inside the app
const engineDir = (app, eng, name, src) => (eng ? eng.dirOf(name) : path.join(nativeRoot(app), src));
function loveExe(app, eng) {
  if (process.env.ARMENIABOT_LOVE) return process.env.ARMENIABOT_LOVE;
  // (Linux, 2026-12-16: LÖVE's own AppImage, unpacked; its AppRun finds its libraries beside it)
  return path.join(engineDir(app, eng, 'love', 'love'), process.platform === 'win32' ? 'love.exe' : 'AppRun');
}

// Ruffle, the Flash player Club Penguin runs on (its desktop program; ARMENIABOT_RUFFLE for one somewhere else)
function ruffleExe(app, eng) {
  if (process.env.ARMENIABOT_RUFFLE) return process.env.ARMENIABOT_RUFFLE;
  return path.join(engineDir(app, eng, 'ruffle', 'ruffle'), process.platform === 'win32' ? 'ruffle.exe' : 'ruffle');
}

// Animal Crossing (nook.js): its own Windows program, built from the port's source on GitHub (nook-native.yml) and
// shipped inside the app (ARMENIABOT_NOOK for one somewhere else, e.g. a Linux build while working on the app)
function nookExe(app, eng) {
  if (process.env.ARMENIABOT_NOOK) return process.env.ARMENIABOT_NOOK;
  const dir = engineDir(app, eng, 'nook', 'nook');
  // (the build says what its program is called: nook-native.json, collect.js)
  try { const exe = JSON.parse(fs.readFileSync(path.join(dir, 'nook-native.json'), 'utf8')).exe; if (/^[\w.-]+$/.test(exe)) return path.join(dir, exe); } catch { /* not there */ }
  return path.join(dir, process.platform === 'win32' ? 'Nookery.exe' : 'Nookery');
}

// a picture (any format Chromium reads) as 32 x 32 RGBA (the tags over Animal Crossing players' heads)
function rgba32(nativeImage, buf) {
  const img = nativeImage.createFromBuffer(buf);
  if (img.isEmpty()) return null;
  const px = img.resize({ width: 32, height: 32, quality: 'good' }).toBitmap();
  if (px.length !== 32 * 32 * 4) return null;
  const out = Buffer.alloc(px.length);
  for (let i = 0; i < px.length; i += 4) { out[i] = px[i + 2]; out[i + 1] = px[i + 1]; out[i + 2] = px[i]; out[i + 3] = px[i + 3]; }
  return out;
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

// a picture from the bot (a data: URL, PNG) as { width, height, rgba }
function decodeImage(nativeImage, url) {
  const img = nativeImage.createFromDataURL(String(url));
  if (img.isEmpty()) return null;
  const { width, height } = img.getSize();
  const px = img.toBitmap();
  if (px.length !== width * height * 4) return null;
  const rgba = Buffer.alloc(px.length);
  for (let i = 0; i < px.length; i += 4) { rgba[i] = px[i + 2]; rgba[i + 1] = px[i + 1]; rgba[i + 2] = px[i]; rgba[i + 3] = px[i + 3]; }
  return { width, height, rgba };
}
// a picture of the game (RGBA) as a small JPEG data: URL (spectate)
function encodeFrame(nativeImage, rgba, width, height) {
  const bgra = Buffer.alloc(rgba.length);
  for (let i = 0; i < rgba.length; i += 4) { bgra[i] = rgba[i + 2]; bgra[i + 1] = rgba[i + 1]; bgra[i + 2] = rgba[i]; bgra[i + 3] = 255; }
  const img = nativeImage.createFromBitmap(bgra, { width, height });
  if (img.isEmpty()) return null;
  return 'data:image/jpeg;base64,' + img.toJPEG(80).toString('base64');
}

const PORTS = ['crystal', 'creator', 'boundless', 'drop', 'waddle', 'belthasar', 'rogue', 'fusion', 'quest64', 'mk64', 'kart', 'sims2'];
// ports on Ruffle (Flash), not LÖVE
const ON_RUFFLE = new Set(['waddle', 'belthasar']);
// Kingdom Hearts 358/2 Days (app build 34, kh.js): its own Windows program (khdays-native.exe, built by
// .github/workflows/build.yml from native/kh-src), not LÖVE; its page stays in the library and starts it
function khExeDir(app, eng) {
  if (process.env.ARMENIABOT_KH_DIR) return process.env.ARMENIABOT_KH_DIR;
  return engineDir(app, eng, 'kh', path.join('kh', 'bin'));
}
// ports that are plain LÖVE games already and need no native layer of the app's (native/<id>)
const NO_LAYER = new Set(['drop']);
// ports whose engine is not LÖVE: their own program, from the bot (Windows only; ARMENIABOT_CT_ENGINE elsewhere, for tests)
// (Infinite Fusion: the game's own Game.exe, downloaded with the game; ARMENIABOT_FUSION_RUNNER elsewhere, for tests)
const OWN_ENGINE = {
  belthasar: () => process.platform === 'win32' || !!process.env.ARMENIABOT_CT_ENGINE,
  fusion: () => process.platform === 'win32' || !!process.env.ARMENIABOT_FUSION_RUNNER,
  // (Mario Kart 64: SpaghettiKart for Windows from the bot; ARMENIABOT_MK64_ENGINE elsewhere, for tests)
  mk64: () => process.platform === 'win32' || !!process.env.ARMENIABOT_MK64_ENGINE,
  // (Mario Kart: Double Dash!!: built on this PC from the player's own disc, kart.js; ARMENIABOT_KART_TOOLS elsewhere,
  // for tests: a folder with the tools for this OS)
  kart: () => process.platform === 'win32' || !!process.env.ARMENIABOT_KART_TOOLS
};
// ports that are web games at heart (no LÖVE): the game installed on this PC in a window of its own (rogue.js)
const WINDOW_PORTS = new Set(['rogue']);
// what the library says about how such a port runs (state(id).nativeNote; the library's PORT line)
const NOTES = {
  kart: 'PORT: built on this PC from your own disc the first time you open it (10 to 40 minutes, once; the app downloads the compiler), then a Windows program of its own. It races in the same rooms as the browser version. After an app update with Mario Kart changes, it builds again by itself, and only what changed.',
  sims2: 'PORT: your own copy, made on this PC from your disc the first time you play (a few minutes) and again by itself when an update changes the game\'s code. It runs on Direct3D 12. Playing together, visits and CURSED mode\'s picture effects are in the browser version.',
  rogue: 'PORT: installed on this PC and opening in a window of its own. PokéRogue is a web game at heart, so it runs on the app\'s built-in engine, but its pictures and sounds are kept on this PC, so it starts fast.'
};
// Infinite Fusion's engine: the game's own Game.exe (Windows); elsewhere only for tests (ARMENIABOT_FUSION_RUNNER=wine)
function fusionRuntime(gameDir) {
  const runner = process.env.ARMENIABOT_FUSION_RUNNER;
  if (process.platform !== 'win32' && runner) {
    const appdata = process.env.ARMENIABOT_FUSION_APPDATA;
    return { exe: runner, args: ['Game.exe'], saveDir: appdata ? (org, app) => path.join(appdata, org, app) : null };
  }
  return { exe: path.join(gameDir, 'Game.exe'), args: [] };
}
// The Sims 2 (2026-12-14, sims2.js): made on the player's PC from their disc with the 'mingw' compiler and the 'sims2'
// runtime engines, then its own Windows program (Direct3D 12). Elsewhere only for tests: ARMENIABOT_SIMS2_CXX (a
// compiler for Windows programs that runs here) + ARMENIABOT_SIMS2_RECOMP (the recompiler built for here)
const SIMS2_HERE = () => process.platform === 'win32' || !!(process.env.ARMENIABOT_SIMS2_CXX && process.env.ARMENIABOT_SIMS2_RECOMP);
// ports that don't run on LÖVE at all (Quest 64: an N64 emulator core of its own, native/quest64)
const NOT_LOVE = new Set(['quest64']);
// Quest 64's emulator files (q64host + the core): resources\native\quest64\bin, or ARMENIABOT_Q64_BIN (tests)
function q64Bin(app, eng) { return process.env.ARMENIABOT_Q64_BIN || path.join(engineDir(app, eng, 'q64', 'quest64'), 'bin'); }
const ROM_FILTER = {
  crystal: { title: 'Pick your Pokémon Crystal ROM', filters: [{ name: 'Pokémon Crystal (.gbc, or a .zip with it)', extensions: ['gbc', 'gb', 'zip'] }] },
  creator: { title: 'Pick your Pokémon Emerald ROM', filters: [{ name: 'Pokémon Emerald (.gba, or a .zip with it)', extensions: ['gba', 'zip'] }] },
  boundless: { title: 'Pick a ROM', filters: [{ name: 'Game Boy Advance ROM (.gba, or a .zip with it)', extensions: ['gba', 'zip'] }] }
};

// Mario Kart: Double Dash!!'s build away from Windows (tests only): ARMENIABOT_KART_TOOLS=<dir> with python3, cmake,
// ninja and a clang (its bin/), ARMENIABOT_KART_WORK for the build folder
function kartTestTools() {
  const dir = process.env.ARMENIABOT_KART_TOOLS;
  if (!dir || process.platform === 'win32') return {};
  return {
    tools: () => ({ python: process.env.ARMENIABOT_KART_PYTHON || '/usr/bin/python3', llvm: path.join(dir, 'bin'), cmake: process.env.ARMENIABOT_KART_CMAKE || '/usr/bin/cmake', ninja: process.env.ARMENIABOT_KART_NINJA || '/usr/bin/ninja' }),
    fakeGen: process.env.ARMENIABOT_KART_FAKE_GEN || undefined,
    cc: 'clang', cxx: 'clang++', toolchainArgs: String(process.env.ARMENIABOT_KART_CMAKE_ARGS || '').split(' ').filter(Boolean)
  };
}

function createNative({ app, net, nativeImage, dialog, shell, roms, server, userAgent, getWindow, send, sendKh = () => {}, BrowserWindow, ipcMain, session, log = console, onEngines = () => {}, engineManifest = ENGINE_MANIFEST }) {
  // the engines (engines.js): on this PC, or downloaded the first time a game needs one
  const eng = createEngines({
    dir: path.join(app.getPath('userData'), 'engines'), net, manifest: engineManifest, packaged: app.isPackaged,
    repoNative: path.join(__dirname, '..', '..', 'native'), resourcesNative: path.join(process.resourcesPath || '', 'native'),
    log, onChange: name => onEngines(name)
  });
  // an engine counts when it's on this PC or this build can download it (launch() gets it first)
  const engineOk = (name, file) => (eng.ready(name) ? fs.existsSync(file) : eng.possible(name));
  const has = id => id === 'sims2' ? SIMS2_HERE() && forGame('sims2').every(n => eng.possible(n)) : id === 'kh' ? (eng.ready('kh') ? kh.available() : eng.possible('kh')) : id === 'nook' ? engineOk('nook', nookExe(app, eng)) : PORTS.includes(id) && (WINDOW_PORTS.has(id) ? true : NOT_LOVE.has(id) ? (eng.ready('q64') ? games[id].has() : eng.possible('q64')) : OWN_ENGINE[id] ? OWN_ENGINE[id]() : ON_RUFFLE.has(id) ? engineOk('ruffle', ruffleExe(app, eng)) : engineOk('love', loveExe(app, eng)) && (NO_LAYER.has(id) || (fs.existsSync(path.join(nativeRoot(app), id, 'conf.lua'))
    && fs.existsSync(path.join(nativeRoot(app), 'common', 'native', 'init.lua')))));
  const shims = id => [path.join(nativeRoot(app), 'common'), path.join(nativeRoot(app), id)];
  const dataRoot = path.join(app.getPath('userData'), 'native');
  // KH: the page in the library asks for it (native:kh in main.js) and hears it (sendKh)
  const kh = createKh({ dataDir: path.join(dataRoot, 'kh'), exeDir: () => khExeDir(app, eng), send: ev => { sendKh(ev); if (ev.t === 'ended') emit({ type: 'ended', game: 'kh', code: ev.code === null ? 0 : ev.code, crashed: false }); }, log });
  // what happened, for the library page; the library's window comes forward when the game hands back to it
  let stopping = false;            // (the app is closing: its window doesn't come forward for that)
  function emit(ev) {
    const w = getWindow();
    if (!stopping && ['library', 'close', 'ended', 'crash'].includes(ev.type) || (!stopping && ev.type === 'pile' && ev.what === 'open')) {
      if (w && !w.isDestroyed()) { if (w.isMinimized()) w.restore(); w.show(); w.focus(); }
    }
    send(ev);
  }
  async function pickRom(game, kind) {
    const rom = !kind || kind === 'rom';
    const f = ROM_FILTER[game] || ROM_FILTER.crystal;
    const r = await dialog.showOpenDialog(getWindow() || undefined, {
      title: rom ? f.title : 'Pick a file', defaultPath: roms.folder, properties: ['openFile'],
      filters: rom ? [...f.filters, { name: 'All files', extensions: ['*'] }] : []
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
      shimDir: shims('crystal'),
      runtime: () => ({ exe: loveExe(app, eng), args: [] }),
      // LÖVE keeps a game's saves in %APPDATA%\LOVE\<identity> (the cries the game asks for go there too)
      saveRoot: () => path.join(app.getPath('appData'), process.platform === 'win32' || process.platform === 'darwin' ? 'LOVE' : 'love'),
      roms: { folder: roms.folder, list: async () => roms.list(), read: async name => Buffer.from(roms.read(name)) },
      pickRom: kind => pickRom('crystal', kind),
      openFolder: dir => shell.openPath(dir),
      toRgba24: buf => { try { return rgba24(nativeImage, buf); } catch { return null; } },
      emit, log
    }),
    creator: createCreator({
      server, fetch: (url, o) => net.fetch(url, o), WebSocket: globalThis.WebSocket || null, userAgent,
      dataDir: path.join(dataRoot, 'creator'),
      shimDir: shims('creator'),
      runtime: () => ({ exe: loveExe(app, eng), args: [] }),
      saveRoot: () => path.join(app.getPath('appData'), process.platform === 'win32' || process.platform === 'darwin' ? 'LOVE' : 'love'),
      roms: { folder: roms.folder, list: async () => roms.list(), read: async name => Buffer.from(roms.read(name)) },
      pickRom: kind => pickRom('creator', kind),
      openFolder: dir => shell.openPath(dir),
      decodeImage: url => decodeImage(nativeImage, url),
      encodeFrame: (px, w, h) => encodeFrame(nativeImage, px, w, h),
      emit, log
    }),
    // Pokémon Boundless: the game on LÖVE, and the bot's own Boundless page (lobby, LOOK, RULES, Showdown, the save
    // on the bot, co-op) in a window of the app's beside it (boundless.js, boundless-preload.js)
    boundless: createBoundless({
      server, fetch: (url, o) => net.fetch(url, o),
      dataDir: path.join(dataRoot, 'boundless'),
      shimDir: shims('boundless'),
      runtime: () => ({ exe: loveExe(app, eng), args: [] }),
      saveRoot: () => path.join(app.getPath('appData'), process.platform === 'win32' || process.platform === 'darwin' ? 'LOVE' : 'love'),
      roms: { folder: roms.folder },
      openPage: (url, o) => boundlessPage(url, o),
      emit, log
    }),
    // Gold Guy Drop (app build 23): Techmino, a LÖVE game made for desktops, so no native layer; the leaderboard and
    // the cloud save on the bot through parts/ggd.lua's line to the app (drop.js)
    drop: createDrop({
      server, fetch: (url, o) => net.fetch(url, o),
      dataDir: path.join(dataRoot, 'drop'),
      runtime: () => ({ exe: loveExe(app, eng), args: [] }),
      saveRoot: () => path.join(app.getPath('appData'), process.platform === 'win32' || process.platform === 'darwin' ? 'LOVE' : 'love'),
      emit, log
    }),
    // Club Penguin (app build 24): the Flash game on Ruffle's desktop program; the app stands in for the local Waddle
    // Forever server the game expects, with its files and sockets coming from the bot's island (waddle.js)
    waddle: createWaddle({
      server, fetch: (url, o) => net.fetch(url, o), WebSocket: globalThis.WebSocket || null,
      dataDir: path.join(dataRoot, 'waddle'),
      runtime: () => ({ exe: ruffleExe(app, eng), args: [] }),
      emit, log
    }),
    // Chrono Trigger (app build 27): the Belthasar engine as a Windows program (from the bot), and the bot's own
    // Belthasar page (lobby, party, saves) in a window of the app's that starts it (belthasar.js, belthasar-preload.js)
    belthasar: createBelthasar({
      server, fetch: (url, o) => net.fetch(url, o),
      dataDir: path.join(dataRoot, 'belthasar'),
      // (ARMENIABOT_CT_ENGINE: an engine build somewhere else, e.g. a Linux one while working on the app)
      runtime: () => (process.env.ARMENIABOT_CT_ENGINE ? { exe: process.env.ARMENIABOT_CT_ENGINE, args: [] } : null),
      openPage: (url, o) => pageWindow(url, o, { title: 'Chrono Trigger', icon: path.join(__dirname, 'belthasar-icon.png'), preload: 'belthasar-preload.js', bg: '#0a0d2e', width: 1100, height: 760 }),
      emit, log
    }),
    // PokéRogue (app build 28): the bot's PokéRogue page in a window of its own, its files kept on this PC (rogue.js)
    rogue: createRogue({
      server, session, BrowserWindow, shell,
      dataDir: path.join(dataRoot, 'rogue'),
      preload: path.join(__dirname, 'rogue-preload.js'),
      // (the game's own icon, once its files are on this PC)
      icon: () => { const f = path.join(dataRoot, 'rogue', 'files', 'logo512.png'); return fs.existsSync(f) ? f : path.join(__dirname, '..', 'icon.png'); },
      emit, log
    }),
    // Pokémon Infinite Fusion (app build 30): the real Windows game (Game.exe) with the game's files from its own
    // GitHub, and the bot's own Infinite Fusion page (save slots, co-op, the saves on the bot) in a window beside it
    // (fusion.js, fusion-preload.js)
    fusion: createFusion({
      server, fetch: (url, o) => net.fetch(url, o),
      dataDir: path.join(dataRoot, 'fusion'),
      appData: app.getPath('appData'),
      runtime: gameDir => fusionRuntime(gameDir),
      openPage: (url, o) => pageWindow(url, o, { title: 'Pokémon Infinite Fusion', icon: path.join(nativeRoot(app), 'fusion', 'icon.png'), preload: 'fusion-preload.js', bg: '#0d0f1a' }),
      pickFolder: async () => {
        const r = await dialog.showOpenDialog(getWindow() || undefined, { title: 'Pick your Infinite Fusion folder (the one with Game.exe)', properties: ['openDirectory'] });
        return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
      },
      emit, log
    }),
    // Quest 64: the N64 core built for Windows (q64host.dll + mupen64plus_next_libretro.dll), driven by
    // the bot's own Quest 64 page in a window of its own (quest64.js, q64-preload.js); OpenGL ES through ANGLE's
    // DLLs in native\quest64\angle (scripts/fetch-angle.js: Electron 44+ keeps its own ANGLE inside the exe)
    quest64: createQuest64({
      server, dataDir: path.join(dataRoot, 'quest64'), binDir: () => q64Bin(app, eng),
      angleDir: () => (process.platform === 'win32' ? path.join(eng.dirOf('q64'), 'angle') : ''),
      roms: { folder: roms.folder },
      openWindow: (url, o) => quest64Page(url, o),
      emit, log
    }),
    // Mario Kart 64 (app build 33): SpaghettiKart as a Windows program (from the bot), and the bot's own MK64 page (the
    // race room, the netcode, the saves) in a window of the app's that starts it (mk64.js, mk64-preload.js)
    mk64: createMk64({
      server, fetch: (url, o) => net.fetch(url, o),
      dataDir: path.join(dataRoot, 'mk64'),
      // (ARMENIABOT_MK64_ENGINE: a build somewhere else, e.g. a Linux one while working on the app)
      runtime: () => (process.env.ARMENIABOT_MK64_ENGINE ? { exe: process.env.ARMENIABOT_MK64_ENGINE, args: [] } : null),
      bundled: () => eng.dirOf('mk64'),
      roms: { folder: roms.folder },
      openPage: (url, o) => pageWindow(url, o, { title: 'Mario Kart 64', icon: path.join(__dirname, 'mk64-icon.png'), preload: 'mk64-preload.js', bg: '#16308a', width: 1100, height: 760 }),
      emit, log
    }),
    // Mario Kart: Double Dash!! (2026-12-14): built on this PC from the player's own disc (Project Tandem's source, the
    // "kart" engine), and the bot's own Mario Kart page (the lobby, the room, the race relay, custom tracks, the saves)
    // in a window of the app's that starts it and carries its online half (kart.js, kart-preload.js)
    kart: createKart({
      server, fetch: (url, o) => net.fetch(url, o),
      dataDir: path.join(dataRoot, 'kart'),
      sourceDir: () => eng.dirOf('kart'),
      // (a downloaded engine's version is its folder's; run from the repo, kart.js hashes the folder)
      sourceVersion: () => (app.isPackaged && eng.ready('kart') && eng.manifest().kart && eng.where('kart').endsWith(eng.manifest().kart.version) ? eng.manifest().kart.version : ''),
      unzip: (zip, dest) => unzip(zip, dest),
      roms: { folder: roms.folder },
      ...kartTestTools(),
      pickDisc: async () => {
        const r = await dialog.showOpenDialog(getWindow() || undefined, {
          title: 'Pick your Mario Kart: Double Dash!! (USA) disc image', defaultPath: roms.folder, properties: ['openFile'],
          filters: [{ name: 'GameCube disc image (.iso, .gcm, .ciso)', extensions: ['iso', 'gcm', 'ciso'] }, { name: 'All files', extensions: ['*'] }]
        });
        return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
      },
      openPath: file => shell.openPath(file),
      openPage: (url, o) => pageWindow(url, o, { title: 'Mario Kart: Double Dash!!', icon: path.join(__dirname, 'kart-icon.png'), preload: 'kart-preload.js', bg: '#101a3a', width: 1100, height: 760 }),
      emit, log
    }),
    // Animal Crossing (2026-12-09): Nookery built for Windows, and the bot's own Animal Crossing page (towns, saves,
    // the train, HD pictures) in a window of the app's beside it (nook.js, nook-preload.js)
    // The Sims 2 (2026-12-14): the player's own copy, compiled on this PC from their disc the first time and again
    // when an app update changes the runtime or the recompiler; its own window for all that (sims2.js, sims2.html)
    sims2: createSims2({
      server, fetch: (url, o) => net.fetch(url, o),
      dataDir: path.join(dataRoot, 'sims2'),
      engineDir: name => eng.dirOf(name),
      roms: { folder: roms.folder },
      tools: process.env.ARMENIABOT_SIMS2_CXX ? () => ({ cxx: process.env.ARMENIABOT_SIMS2_CXX, recomp: process.env.ARMENIABOT_SIMS2_RECOMP }) : undefined,
      runtime: process.env.ARMENIABOT_SIMS2_RUNNER ? exe => ({ exe: process.env.ARMENIABOT_SIMS2_RUNNER, args: [exe] }) : undefined,
      pickDisc: async () => {
        const r = await dialog.showOpenDialog(getWindow() || undefined, {
          title: 'Pick your The Sims 2 (original Xbox, USA) disc image', defaultPath: roms.folder, properties: ['openFile'],
          filters: [{ name: 'Xbox disc image (.iso, .xiso)', extensions: ['iso', 'xiso', 'img'] }, { name: 'All files', extensions: ['*'] }]
        });
        return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
      },
      openFolder: dir => shell.openPath(dir),
      openWindow: hooks => sims2Window(hooks),
      token: () => libraryToken(),
      emit, log
    }),
    nook: createNook({
      server, fetch: (url, o) => net.fetch(url, o),
      dataDir: path.join(dataRoot, 'nook'),
      runtime: () => ({ exe: nookExe(app, eng), args: [] }),
      roms: { folder: roms.folder },
      pickDisc: async () => {
        const r = await dialog.showOpenDialog(getWindow() || undefined, {
          title: 'Pick your Animal Crossing (USA) disc image', defaultPath: roms.folder, properties: ['openFile'],
          filters: [{ name: 'GameCube disc image (.iso, .gcm, .nkit.iso, .rvz, .ciso)', extensions: ['iso', 'gcm', 'nkit', 'img', 'rvz', 'wia', 'ciso', 'gcz', 'wbfs'] }, { name: 'All files', extensions: ['*'] }]
        });
        return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
      },
      toRgba32: buf => { try { return rgba32(nativeImage, buf); } catch { return null; } },
      openPage: (url, o) => pageWindow(url, o, { title: 'Animal Crossing', icon: path.join(__dirname, 'nook-icon.png'), preload: 'nook-preload.js', bg: '#3e9d57', width: 1000, height: 720 }),
      emit, log
    })
  };

  // the library's sign-in (what it hands a game page in its frame)
  async function libraryToken() {
    const w = getWindow();
    if (!w || w.isDestroyed()) return '';
    try { const t = await w.webContents.executeJavaScript('(window.__armeniaLibrary && window.__armeniaLibrary.token && window.__armeniaLibrary.token()) || ""'); return typeof t === 'string' ? t : ''; } catch { return ''; }
  }
  // The Sims 2's window (sims2.html): the app's own small card, as the update window; the game is a window of its own
  function sims2Window({ closed, ask }) {
    const w = new BrowserWindow({
      width: 500, height: 290, frame: false, transparent: true, resizable: false, maximizable: false, fullscreenable: false,
      show: false, title: 'The Sims 2', icon: path.join(__dirname, '..', 'icon.png'), backgroundColor: '#00000000', hasShadow: true,
      webPreferences: { preload: path.join(__dirname, 'sims2-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, disableDialogs: true }
    });
    w.setMenu(null);
    const wc = w.webContents;
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-navigate', e => e.preventDefault());
    let last = null;
    const onAsk = (e, what) => { if (!w.isDestroyed() && e.sender === wc) ask(String(what)); };
    if (ipcMain) ipcMain.on('sims2:ask', onAsk);
    w.on('closed', () => { if (ipcMain) ipcMain.removeListener('sims2:ask', onAsk); closed(); });
    w.loadFile(path.join(__dirname, 'sims2.html')).then(() => { if (w.isDestroyed()) return; if (last) wc.send('sims2:view', last); w.show(); }).catch(() => {});
    return {
      send: view => { last = view; if (!w.isDestroyed() && !wc.isLoading()) wc.send('sims2:view', view); },
      show: () => { if (w.isDestroyed()) return; if (w.isMinimized()) w.restore(); w.show(); w.focus(); },
      hide: () => { if (!w.isDestroyed()) w.hide(); },
      close: () => { if (!w.isDestroyed()) w.destroy(); },
      owns: sender => !w.isDestroyed() && sender === wc
    };
  }
  // the Boundless page's window: the bot's page only, no other site, a normal window the player can move
  function boundlessPage(url, o) {
    return pageWindow(url, o, { title: 'Pokémon Boundless', icon: path.join(nativeRoot(app), 'boundless', 'native', 'icon.png'), preload: 'boundless-preload.js', bg: '#0b1018' });
  }
  // (2026-12-22) a game's page that can't be reached, takes too long or stops: the app's own "can't reach it" page, which
  // tries again by itself (offline.html), as the library's window has. It used to be an empty window, or none at all.
  function keepLoaded(w, url, title) {
    const wc = w.webContents;
    const lost = why => {
      if (w.isDestroyed()) return;
      log.error(`[${title}] page: ${why}`);
      w.loadFile(path.join(__dirname, '..', 'offline.html'), { query: { to: url, why, game: title } }).catch(() => {});
    };
    const watch = createWatch({ loadLimit: 45000, stuck: () => { if (w.isDestroyed()) return; try { wc.stop(); } catch { /* fine */ } lost('It took too long to load.'); } });
    wc.on('did-start-navigation', e => { if (e.isMainFrame && !e.isSameDocument) { if (/^https?:/.test(e.url)) watch.start(); else watch.shown(); } });
    wc.on('dom-ready', () => watch.shown());
    wc.on('did-fail-load', (e, code, desc, to, isMain) => { if (isMain && code !== -3 && /^https?:/.test(to)) { watch.shown(); lost(`${desc} (${code})`); } });
    wc.on('render-process-gone', (e, d) => { watch.clear(); if (d && d.reason !== 'clean-exit') lost(`The page stopped (${d.reason}).`); });
    w.on('closed', () => watch.clear());
    w.loadURL(url).catch(() => { /* did-fail-load has it */ });
  }
  // a game's page in a window of its own (Boundless, Chrono Trigger, Infinite Fusion, Mario Kart 64): closed() when it closes, reloaded() each time
  // it loads (again)
  function pageWindow(url, { closed, reloaded }, look) {
    const w = new BrowserWindow({
      width: look.width || 960, height: look.height || 640, minWidth: 640, minHeight: 440, title: look.title,
      icon: look.icon,
      backgroundColor: look.bg, show: false, autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(__dirname, look.preload),
        contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false,
        backgroundThrottling: false, disableDialogs: true
      }
    });
    const origin = new URL(server).origin;
    const wc = w.webContents;
    wc.on('will-navigate', (e, to) => { try { if (new URL(to).origin === origin) return; } catch { /* not a URL */ } e.preventDefault(); if (/^https?:/.test(to)) shell.openExternal(to).catch(() => {}); });
    // window.open: the page's game links go to the app (boundless:link); real links open in the browser
    wc.setWindowOpenHandler(({ url: to }) => { if (/^https?:/.test(to)) shell.openExternal(to).catch(() => {}); return { action: 'deny' }; });
    w.once('ready-to-show', () => { if (!w.isDestroyed()) w.show(); });
    w.on('closed', () => closed());
    if (reloaded) wc.on('did-navigate', () => reloaded());
    keepLoaded(w, url, look.title);
    return {
      send: (ch, ...a) => { if (!w.isDestroyed()) wc.send(ch, ...a); },
      show: onTop => { if (w.isDestroyed()) return; w.setAlwaysOnTop(!!onTop); if (w.isMinimized()) w.restore(); w.show(); w.focus(); },
      hide: () => { if (!w.isDestroyed()) { w.setAlwaysOnTop(false); w.hide(); } },
      close: () => { if (!w.isDestroyed()) w.destroy(); },
      isDestroyed: () => w.isDestroyed(),
      owns: sender => !w.isDestroyed() && sender === wc
    };
  }
  // Quest 64's window: the bot's page only, no other site. Its preload shares the game's memory with the page, so
  // context isolation is off in it (q64-preload.js puts one object on the page and nothing else)
  function quest64Page(url, { closed, shown, crashed }) {
    const w = new BrowserWindow({
      width: 1280, height: 960, minWidth: 640, minHeight: 480, title: 'Quest 64',
      icon: path.join(nativeRoot(app), 'quest64', 'icon.png'),
      backgroundColor: '#000000', show: false, autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(__dirname, 'q64-preload.js'),
        contextIsolation: false, nodeIntegration: false, sandbox: false, spellcheck: false,
        backgroundThrottling: false, disableDialogs: true, autoplayPolicy: 'no-user-gesture-required'
      }
    });
    const origin = new URL(server).origin;
    const wc = w.webContents;
    wc.on('will-navigate', (e, to) => { try { if (new URL(to).origin === origin && new URL(to).pathname.startsWith('/q64/')) return; } catch { /* not a URL */ } e.preventDefault(); if (/^https?:/.test(to)) shell.openExternal(to).catch(() => {}); });
    wc.setWindowOpenHandler(({ url: to }) => { if (/^https?:/.test(to)) shell.openExternal(to).catch(() => {}); return { action: 'deny' }; });
    // F11 / Alt+Enter: full screen (as in every port)
    wc.on('before-input-event', (e, i) => {
      if (i.type !== 'keyDown') return;
      if (i.key === 'F11' || (i.key === 'Enter' && i.alt)) { e.preventDefault(); w.setFullScreen(!w.isFullScreen()); }
    });
    // (and the page's FULL SCREEN button, q64-preload.js)
    const fsTell = () => { if (!w.isDestroyed()) wc.send('quest64:fullscreen', w.isFullScreen()); };
    w.on('enter-full-screen', fsTell); w.on('leave-full-screen', fsTell);
    const toggleFs = () => { if (!w.isDestroyed()) w.setFullScreen(!w.isFullScreen()); };
    wc.on('render-process-gone', (e, d) => { crashed(d && d.reason ? String(d.reason) : 'gone'); if (!w.isDestroyed()) w.destroy(); });
    w.once('ready-to-show', () => { if (!w.isDestroyed()) { w.show(); shown(); } });
    w.on('closed', () => closed());
    keepLoaded(w, url, 'Quest 64');
    return {
      show: () => { if (w.isDestroyed()) return; if (w.isMinimized()) w.restore(); w.show(); w.focus(); },
      close: () => { if (!w.isDestroyed()) w.close(); },
      owns: sender => !w.isDestroyed() && sender === wc,
      fullscreen: toggleFs
    };
  }
  if (ipcMain) {
    ipcMain.on('quest64:ipc', (e, ch, ...a) => { e.returnValue = games.quest64.owns(e.sender) ? games.quest64.ipc(String(ch), ...a) : null; });
    ipcMain.on('quest64:fullscreen', e => { if (games.quest64.owns(e.sender)) games.quest64.fullscreen(); });
    ipcMain.on('quest64:log', (e, line) => { if (games.quest64.owns(e.sender)) games.quest64.ipc('log', String(line)); });
    // (only the Boundless page's own window is heard on these)
    const from = e => games.boundless.owns(e.sender);
    for (const ch of ['fs', 'rom']) {
      ipcMain.on(`boundless:${ch}`, (e, ...a) => { e.returnValue = from(e) ? games.boundless.ipc(ch, ...a) : (ch === 'fs' ? { error: 'EACCES' } : null); });
    }
    for (const ch of ['start', 'go', 'view', 'buttons', 'close']) {
      ipcMain.on(`boundless:${ch}`, (e, ...a) => { if (from(e)) games.boundless.ipc(ch, ...a); });
    }
    // (only Animal Crossing's page window is heard on these)
    const fromNook = e => games.nook.owns(e.sender);
    const NOOK_ASK = new Set(['disc', 'pickDisc', 'forgetDisc', 'prepare', 'hd', 'start', 'remerge']);
    const NOOK_TELL = new Set(['net', 'state', 'clock', 'volume', 'toast', 'people', 'view', 'line', 'close']);
    ipcMain.on('nook:fs', (e, ...a) => { e.returnValue = fromNook(e) ? games.nook.ipc('fs', ...a) : { error: 'EACCES' }; });
    ipcMain.handle('nook:ask', async (e, ch, ...a) => {
      if (!fromNook(e) || !NOOK_ASK.has(ch)) return null;
      try { return await games.nook.ipc(ch, ...a); } catch (err) { log.error('[nook]', ch, err && err.stack || err); return { error: err.message || String(err) }; }
    });
    ipcMain.on('nook:tell', (e, ch, ...a) => { if (fromNook(e) && NOOK_TELL.has(ch)) games.nook.ipc(ch, ...a); });
    // its sign-in: the library's own (what the library hands a game page in its frame)
    ipcMain.handle('nook:signin', async e => {
      if (!fromNook(e)) return null;
      const w = getWindow();
      if (!w || w.isDestroyed()) return null;
      try { const t = await w.webContents.executeJavaScript('(window.__armeniaLibrary && window.__armeniaLibrary.token && window.__armeniaLibrary.token()) || ""'); return typeof t === 'string' && t ? t : null; } catch { return null; }
    });
    // (only Chrono Trigger's page window is heard on these)
    const fromCt = e => games.belthasar.owns(e.sender);
    for (const ch of ['start', 'push', 'flag', 'view', 'close']) {
      ipcMain.on(`belthasar:${ch}`, (e, ...a) => { if (fromCt(e)) games.belthasar.ipc(ch, ...a); });
    }
    // its sign-in: the library's own (what the library hands a game page in its frame)
    ipcMain.handle('belthasar:signin', async e => {
      if (!fromCt(e)) return null;
      const w = getWindow();
      if (!w || w.isDestroyed()) return null;
      try { const t = await w.webContents.executeJavaScript('(window.__armeniaLibrary && window.__armeniaLibrary.token && window.__armeniaLibrary.token()) || ""'); return typeof t === 'string' ? t : null; } catch { return null; }
    });
    // (only Mario Kart 64's page window is heard on these)
    const fromMk64 = e => games.mk64.owns(e.sender);
    for (const ch of ['info', 'fs', 'rom']) {
      ipcMain.on(`mk64:${ch}`, (e, ...a) => { e.returnValue = fromMk64(e) ? games.mk64.ipc(ch, ...a) : (ch === 'fs' ? { error: 'EACCES' } : null); });
    }
    for (const ch of ['start', 'answer', 'face', 'page-gone', 'close']) {
      ipcMain.on(`mk64:${ch}`, (e, ...a) => { if (fromMk64(e)) games.mk64.ipc(ch, ...a); });
    }
    // its sign-in: the library's own, as for Chrono Trigger
    ipcMain.handle('mk64:signin', async e => {
      if (!fromMk64(e)) return null;
      const w = getWindow();
      if (!w || w.isDestroyed()) return null;
      try { const t = await w.webContents.executeJavaScript('(window.__armeniaLibrary && window.__armeniaLibrary.token && window.__armeniaLibrary.token()) || ""'); return typeof t === 'string' ? t : null; } catch { return null; }
    });
    // (only Mario Kart: Double Dash!!'s page window is heard on these)
    const fromKart = e => games.kart.owns(e.sender);
    const KART_SYNC = new Set(['info', 'status', 'fs', 'build', 'cancel']);
    const KART_ASK = new Set(['pickDisc', 'start']);
    const KART_TELL = new Set(['toGame', 'stop', 'show', 'openLog', 'page-gone', 'close']);
    ipcMain.on('kart:ask-sync', (e, ch, ...a) => { e.returnValue = fromKart(e) && KART_SYNC.has(ch) ? games.kart.ipc(ch, ...a) : (ch === 'fs' ? { error: 'EACCES' } : null); });
    ipcMain.handle('kart:ask', async (e, ch, ...a) => {
      if (!fromKart(e) || !KART_ASK.has(ch)) return null;
      try { return await games.kart.ipc(ch, ...a); } catch (err) { log.error('[kart]', ch, err && err.stack || err); return { error: err.message || String(err) }; }
    });
    ipcMain.on('kart:tell', (e, ch, ...a) => { if (fromKart(e) && KART_TELL.has(ch)) games.kart.ipc(ch, ...a); });
    // (and only PokéRogue's own window on these)
    ipcMain.on('rogue:token', e => { e.returnValue = games.rogue.owns(e.sender) ? games.rogue.ipc('token') : ''; });
    for (const ch of ['ach', 'library', 'fullscreen']) {
      ipcMain.on(`rogue:${ch}`, (e, a) => { if (games.rogue.owns(e.sender)) games.rogue.ipc(ch, a); });
    }
  }
  if (ipcMain) {
    // (only Infinite Fusion's page window is heard on these)
    const from = e => games.fusion.owns(e.sender);
    for (const ch of ['prepare', 'in', 'pile', 'page-status', 'close']) {
      ipcMain.on(`fusion:${ch}`, (e, ...a) => { if (from(e)) games.fusion.ipc(ch, ...a); });
    }
    for (const ch of ['copy-from', 'start']) {
      ipcMain.handle(`fusion:${ch}`, async (e, ...a) => {
        if (!from(e)) return { error: 'Not this window.' };
        try { return await games.fusion.ipc(ch, ...a); } catch (err) { throw new Error(err.message || String(err)); }
      });
    }
  }
  const launching = new Map();       // id -> a start still on its way
  return {
    has,
    note: id => NOTES[id] || '',
    async launch(id, o) {
      if (!has(id)) throw new Error('This game has no native port in this app.');
      // (PLAY pressed again while its engine downloads or the bot is asked: the same start, not a second game)
      if (launching.has(id)) return launching.get(id);
      const start = (async () => {
        await eng.ensureFor(id);     // (the first time: its engine is downloaded now)
        if (id === 'kh') return { ok: true };
        return games[id].launch({ ticket: o && o.ticket, channel: (o && o.channel) || '' });
      })().finally(() => launching.delete(id));
      launching.set(id, start);
      return start;
    },
    running: id => !!(games[id] && games[id].running()),
    front: id => { if (games[id]) games[id].front(); },
    write: (id, name, text) => { if (games[id]) games[id].write(name, text); },
    toast: (id, kind, title, body) => { if (games[id]) games[id].toast(kind, title, body); },
    anyRunning: () => Object.values(games).some(g => g.running()) || kh.running(),
    stopAll: () => { stopping = true; for (const g of Object.values(games)) { try { g.stop(); } catch (err) { log.error('[native] stop:', err); } } kh.stop(); },
    logFile: id => (id === 'kh' ? kh.logFile : games[id] ? games[id].logFile : ''),
    kh,
    // the engines: download a game's ahead of time (INSTALL), and how that's going, for the library
    prepare: id => eng.ensureFor(id),
    engineState: id => eng.stateFor(id),
    needsEngine: id => forGame(id).some(n => !eng.ready(n)),
    engines: eng
  };
}

module.exports = { createNative, rgba24, rgba32, nookExe, decodeImage, encodeFrame, loveExe, ruffleExe, nativeRoot, khExeDir, fusionRuntime, q64Bin, PORTS, NO_LAYER, ON_RUFFLE, OWN_ENGINE, WINDOW_PORTS, NOTES, NOT_LOVE };
