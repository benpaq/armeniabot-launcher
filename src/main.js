'use strict';
// armeniabot Activities for Windows: the library of the armeniabot Discord Activities as an app.
//
// The window shows the bot's own library page (play.armeniabot.com), the same code as in Discord and on
// the web, so both always match (benpaq 2026-12-05: "all updates would also have to be ported to both").
// Signing in is the website's "Sign in with Discord", inside this window; saves live on the bot, so they
// are the same everywhere. preload.js tells the page it is in the app and which games are ready here
// (packs.json, packs.js); the page (web/main.js on the bot) shows "Not available yet" on the rest, and INSTALL /
// UNINSTALL on the ones that are (a game's own files then come from this PC: serve()). The player's ROMs go in
// Documents\armeniabot Activities\ROMs (local.js), where the games can read them.
const { app, BrowserWindow, Menu, Tray, dialog, ipcMain, nativeImage, nativeTheme, net, powerMonitor, protocol, screen, session, shell, webContents } = require('electron');
const fs = require('fs');
const path = require('path');
const { SERVER, RELEASES_REPO, SETUP_FILE, LINUX_FILE, SIGN_IN_HOSTS, CATALOG_URL, ROM_FOLDER_NAME } = require('./config');
const { createUpdater } = require('./updater');
const { createPacks } = require('./packs');
const { fileResponse, createRoms } = require('./local');
const { createSettings } = require('./settings');
const { createPresence } = require('./presence');
const { createUpdateWindow } = require('./updatewin');
const { setupScreenShare } = require('./screenshare');
const { createAdblock } = require('./adblock');
const { createProjector } = require('./projector');
const { whatsNew } = require('./changelog');
const { tidyDesktop } = require('./shortcut');
const { createNative } = require('./native/host');
const { createRecent } = require('./recent');
const { createTray } = require('./tray');
const { createAppLog, createWatch } = require('./applog');
const { startupPlan, loginItem } = require('./startup');
const { fitBounds, readState } = require('./winstate');
const { guardFetch } = require('./netguard');
const deck = require('./deck');
const steam = require('./steam');

const BUILD = (() => { try { return Number(require('./build.json').build) || 0; } catch { return 0; } })();
const PORTED = (() => { try { return require('./ported.json'); } catch { return { games: {} }; } })();
const SERVER_ORIGIN = new URL(SERVER).origin;
// (2026-12-16) the Linux build is an AppImage, made for the Steam Deck (deck.js): its own path (for updates and Add to
// Steam), taken out of the environment the games start with; and whether this is a Deck / Steam's Gaming Mode
const APPIMAGE = process.platform === 'linux' ? deck.cleanEnv() : '';
const DECK = deck.detect();
const DPLAN = deck.plan(DECK);
// (gamescope, Gaming Mode's screen, takes X11 windows; its own Wayland isn't for apps)
if (DPLAN.x11) app.commandLine.appendSwitch('ozone-platform', 'x11');

app.setAppUserModelId('com.armeniabot.activities');
// one app at a time: opening it again brings the open one forward
if (!app.requestSingleInstanceLock()) { app.quit(); return; }

let win = null;
let packs = null, roms = null, settings = null, presence = null, native = null, recent = null, tray = null, updater = null, adblock = null, projector = null;
// (2026-12-11) the small window that shows a game's engine downloading on its first start (updatewin.js)
let engineWin = null;
const engineFor = [];                // the games waiting for their engine, the newest last (its download is the one shown)
// (netguard.js) every download and request of the app and its games: given up on when nothing comes any more
const web = { fetch: guardFetch((url, o) => net.fetch(url, o)) };
function engineShow(id) {
  if (!engineWin || !native) return;
  const st = native.engineState(id);
  const g = (packs && packs.catalog()[id]) || {};
  engineWin.engine(g.title || 'the game', st.busy ? st.progress : 0).catch(() => {});
}
// a game's engine, downloaded first if this PC doesn't have it yet (only the first start of each)
async function withEngine(id) {
  if (!native || !native.needsEngine(id)) return;
  engineFor.push(id);
  engineShow(id);
  try { await native.prepare(id); } finally {
    engineFor.splice(engineFor.indexOf(id), 1);
    if (engineFor.length) engineShow(engineFor[engineFor.length - 1]);
    else if (engineWin) engineWin.close('engine');
  }
}
// (build 21) a tray menu's ask for the library page, given to it once it's loaded (native:info / native:command)
let pendingCmd = null;
let quitting = false, hiddenForGame = false;
// (2026-12-15) how this start shows the window: 'normal', 'minimized' or 'tray' (startup.js)
let startShow = 'normal';
// (build 22) app.log: what the library window did, for when it shows nothing (applog.js)
let alog = { write() {} };

// The browser's name, as a plain Chrome's (Discord's sign-in page treats unknown browsers worse)
app.userAgentFallback = app.userAgentFallback.replace(/ Electron\/\S+/, '').replace(/ armeniabot\S*\/\S+/gi, '');

function isServer(url) {
  try { return new URL(url).origin === SERVER_ORIGIN; } catch { return false; }
}
function isSignIn(url) {
  try { const u = new URL(url); return u.protocol === 'https:' && SIGN_IN_HOSTS.some(re => re.test(u.hostname)); } catch { return false; }
}
function openOutside(url) {
  try { const u = new URL(url); if (u.protocol === 'https:' || u.protocol === 'http:') shell.openExternal(u.toString()); } catch { /* not a link */ }
}

// ---- the window's size and place, kept between runs
const STATE = () => path.join(app.getPath('userData'), 'window.json');
function loadState() {
  let text = '';
  try { text = fs.readFileSync(STATE(), 'utf8'); } catch { /* the first start */ }
  return readState(text);
}
function saveState() {
  if (!win || win.isDestroyed()) return;
  try { fs.writeFileSync(STATE(), JSON.stringify({ bounds: win.getNormalBounds(), max: win.isMaximized(), full: win.isFullScreen() })); } catch { /* fine */ }
}

function offline(why) {
  if (!win || win.isDestroyed()) return;
  win.loadFile(path.join(__dirname, 'offline.html'), { query: { to: SERVER + '/', why: why || '' } }).catch(() => { /* another page came first */ });
}

function createWindow() {
  const st = loadState();
  // (where it was, if that is still on a screen)
  const b = fitBounds(st.bounds, screen.getAllDisplays().map(d => d.workArea));
  // (Linux / Steam Deck: a first window that fits the screen; the Deck's is 1280 x 800)
  let w0 = 1360, h0 = 860;
  if (DECK.linux) { try { const wa = screen.getPrimaryDisplay().workAreaSize; w0 = Math.min(w0, wa.width); h0 = Math.min(h0, wa.height); } catch { /* fine */ } }
  win = new BrowserWindow({
    width: b.width || w0, height: b.height || h0, x: b.x, y: b.y,
    minWidth: 900, minHeight: 600,
    title: 'armeniabot Activities',
    icon: path.join(__dirname, 'icon.png'),
    backgroundColor: '#0b1018',          // the loading screen's color, so nothing flashes white
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      backgroundThrottling: false,       // games keep their pace when the window is behind another
      // no alert()/confirm() boxes, the same as inside Discord (its frame doesn't allow them either), so the games
      // behave as they do there (Procedural Crystal's engine warned "made for version 11.5 of LOVE" in one)
      disableDialogs: true
    }
  });
  if (st.max) win.maximize();
  // (Steam Deck: full screen in Gaming Mode always, and the first time on a Deck's own screen; deck.js)
  if (st.full || DECK.gamingMode || (DPLAN.fullScreen && st.full === undefined)) win.setFullScreen(true);
  win.once('ready-to-show', () => {
    // (2026-12-15) started with Windows and "start minimized" on: minimized on the taskbar, or only the tray icon
    const how = startShow;
    startShow = 'normal';
    if (how === 'tray' && trayOn()) return;
    if (how === 'minimized' || how === 'tray') { win.showInactive(); win.minimize(); return; }
    win.show();
  });
  win.on('close', e => {
    saveState();
    // a native game still running (its own window): the library steps out of sight instead, so the game keeps its
    // achievements, Poképile and Discord status; the app closes when the game does
    if (!quitting && native && native.anyRunning()) { e.preventDefault(); hiddenForGame = true; win.hide(); return; }
    // (build 21) kept in the tray: the window goes (its page closes as if the app had), the app stays
    if (!quitting && trayOn()) { hiddenForGame = false; toTray(); }
  });
  win.on('closed', () => { win = null; if (!quitting && trayOn() && presence) presence.clear(); });
  // the library's FULL SCREEN button shows which it is
  const told = () => { if (win && !win.isDestroyed()) win.webContents.send('native:fullscreen', win.isFullScreen()); };
  win.on('enter-full-screen', told);
  win.on('leave-full-screen', told);

  const wc = win.webContents;
  // the window only goes to the library and to Discord's sign-in; any other page opens in the browser
  wc.on('will-navigate', (e, url) => {
    if (isServer(url) || isSignIn(url) || url.startsWith('file:')) return;
    e.preventDefault();
    openOutside(url);
  });
  wc.on('will-redirect', (e, url) => {
    if (isServer(url) || isSignIn(url)) return;
    e.preventDefault();
    openOutside(url);
  });
  // new windows (links with target=_blank, window.open): the browser
  wc.setWindowOpenHandler(({ url }) => { openOutside(url); return { action: 'deny' }; });
  // the bot (or Discord's sign-in) can't be reached: a page that says so and tries again
  wc.on('did-fail-load', (e, code, desc, url, isMain) => {
    if (!isMain || code === -3) return;                 // -3: a page that went somewhere else first
    if (isServer(url) || isSignIn(url)) offline(`${desc} (${code})`);
  });
  wc.on('render-process-gone', (e, d) => {
    watch.clear();
    alog.write('[window] page gone:', d.reason, String(d.exitCode));
    if (d.reason !== 'clean-exit') offline(`The page stopped (${d.reason}).`);
  });
  // (build 22) benpaq 2026-12-08: "sometimes the launcher loads up with nothing and games don't load at all". A window
  // whose page never got as far as showing anything, or stopped answering, used to stay blank for good: now the app
  // notices (30 s to load, 12 s not answering), says so and tries again by itself (offline.html), and writes app.log.
  const watch = createWatch({ stuck: why => {
    if (wc.isDestroyed()) return;
    alog.write('[window] stuck:', why, wc.getURL());
    if (/answering/.test(why)) { try { wc.forcefullyCrashRenderer(); } catch { offline(why); } return; }   // (gone -> offline())
    try { wc.stop(); } catch { /* fine */ }
    offline(why);
  } });
  let navAt = 0;
  wc.on('did-start-navigation', (e, url0, inPlace0, isMain0) => {
    const url = e.url || url0, main = e.isMainFrame !== undefined ? e.isMainFrame : isMain0;
    const same = e.isSameDocument !== undefined ? e.isSameDocument : inPlace0;
    if (!main || same) return;
    navAt = Date.now();
    if (isServer(url) || isSignIn(url)) { alog.write('[window] loading', String(url).split('?')[0]); watch.start(); }
    else watch.shown();
  });
  wc.on('dom-ready', () => { watch.shown(); alog.write('[window] shown after', `${Date.now() - navAt} ms`); });
  wc.on('did-fail-load', (e, code, desc, url, isMain) => { if (isMain && code !== -3) alog.write('[window] failed:', desc, String(code), String(url).split('?')[0]); });
  win.on('unresponsive', () => { alog.write('[window] not answering'); watch.hung(); });
  win.on('responsive', () => { alog.write('[window] answering again'); watch.answered(); });
  // keys of the app's own: F11 or Alt+Enter full screen, Ctrl+Shift+R reload, Ctrl+Shift+I the page's tools, Ctrl +/-/0 zoom
  // (they work in a game too: the window sees them before the page does)
  wc.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return;
    const k = String(input.key || '').toLowerCase();
    const ctrl = input.control || input.meta;
    if (k === 'f11' || (input.alt && !ctrl && !input.shift && k === 'enter')) { if (!input.isAutoRepeat) win.setFullScreen(!win.isFullScreen()); e.preventDefault(); }
    else if (ctrl && input.shift && k === 'r') { wc.reloadIgnoringCache(); e.preventDefault(); }
    else if (ctrl && input.shift && k === 'i') { wc.toggleDevTools(); e.preventDefault(); }
    else if (ctrl && !input.shift && (k === '=' || k === '+')) { wc.setZoomLevel(Math.min(4, wc.getZoomLevel() + 0.5)); e.preventDefault(); }
    else if (ctrl && !input.shift && k === '-') { wc.setZoomLevel(Math.max(-4, wc.getZoomLevel() - 0.5)); e.preventDefault(); }
    else if (ctrl && !input.shift && k === '0') { wc.setZoomLevel(0); e.preventDefault(); }
  });

  // (build 21) a tray menu's ask, for a page that loaded before it could take it from native:info
  wc.on('did-finish-load', () => { if (pendingCmd && isServer(wc.getURL())) { wc.send('native:command', pendingCmd); pendingCmd = null; } });
  win.loadURL(SERVER + (DECK.deck || DECK.gamingMode ? '/?platform=desktop' : '/')).catch(() => { /* did-fail-load has it */ });
  return win;
}

// ---- an installed game's files come from this PC; everything else (the library, the bot's API, .html pages) from the bot
// (build 22) Only while a downloaded game pack is on this PC: then the app steps in between the window and the bot for
// every request. With none (every game today plays from the bot or is a native port) the window talks to the bot
// itself, as a browser does, so nothing of the app's can hold up a page.
let serving = false;
function serve() {
  const scheme = new URL(SERVER).protocol.slice(0, -1);
  const want = !!(packs && packs.serving());
  if (want === serving) return;
  serving = want;
  alog.write('[serve]', want ? 'game packs come from this PC' : 'everything comes from the bot');
  if (!want) { try { protocol.unhandle(scheme); } catch { /* wasn't */ } return; }
  protocol.handle(scheme, req => {
    try {
      const u = new URL(req.url);
      if (u.origin === SERVER_ORIGIN && req.method === 'GET') {
        const file = packs.fileFor(u.pathname);
        if (file) return fileResponse(file, req.headers.get('range'));
      }
    } catch (err) { console.error('[serve]', err.message); }
    return net.fetch(req, { bypassCustomProtocolHandlers: true });
  });
}
function sendGames() {
  if (win && !win.isDestroyed()) win.webContents.send('native:games', packs.all());
}
const fromLibrary = e => isServer(e.senderFrame && e.senderFrame.url);

// ---- what the page may ask for: only the library's own page, and only what games use
const ALLOWED = new Set(['fullscreen', 'pointerLock', 'keyboardLock', 'media', 'clipboard-sanitized-write', 'clipboard-read', 'midi', 'idle-detection', 'window-management', 'display-capture']);
function permissions() {
  const s = session.defaultSession;
  s.setPermissionRequestHandler((wc, perm, done, details) => done(isServer(details.requestingUrl || wc.getURL()) && ALLOWED.has(perm)));
  s.setPermissionCheckHandler((wc, perm, origin) => isServer(origin) && ALLOWED.has(perm));
}

// (2026-12-16) the settings the library's SETTINGS box shows: on Linux not the Windows-only ones (start with Windows,
// the desktop shortcut), not the tray in Gaming Mode, and no "play the WEB version" switch for a game that has no
// Linux port (it plays its web version there anyway)
const WINDOWS_ONLY = ['openAtLogin', 'startMinimized', 'desktopShortcut'];
function pageSettings(all) {
  if (!DECK.linux || !all) return all;
  const out = { ...all };
  for (const k of WINDOWS_ONLY) delete out[k];
  if (DECK.gamingMode) delete out.trayOnClose;
  for (const k of Object.keys(out)) {
    const m = /^(.+)Browser$/.exec(k);
    if (m && native && !native.has(m[1])) delete out[k];
  }
  return out;
}

ipcMain.on('native:info', e => {
  const command = fromLibrary(e) && pendingCmd ? pendingCmd : null;
  if (command) pendingCmd = null;
  e.returnValue = { app: 'armeniabot Activities', version: app.getVersion(), build: BUILD, server: SERVER_ORIGIN, command,
    games: packs ? packs.all() : {}, romFolder: roms ? roms.folder : '',
    settings: settings ? pageSettings(settings.all()) : {}, fullscreen: !!(win && !win.isDestroyed() && win.isFullScreen()),
    // (2026-12-16) the Steam Deck build (deck.js): the page starts in Big Picture there, and a text box picked with
    // the controller opens Steam's keyboard in Gaming Mode
    steamDeck: DECK.linux ? { deck: DECK.deck, gamingMode: DECK.gamingMode, model: DECK.model, bigPicture: DPLAN.bigPicture, always: DECK.gamingMode } : null };
});
// (2026-12-16) Steam's Gaming Mode: a text box was picked (by the controller or the touch screen) and there's no
// keyboard, so Steam's own on-screen keyboard comes up (at most once a second)
let keyboardAt = 0;
ipcMain.on('native:keyboard', () => {
  if (!DPLAN.keyboard || Date.now() - keyboardAt < 1000) return;
  keyboardAt = Date.now();
  shell.openExternal('steam://open/keyboard').catch(err => alog.write('[deck] keyboard:', err.message));
});
ipcMain.on('native:open', (e, url) => { if (fromLibrary(e)) openOutside(url); });
// the app's settings (settings.js) and full screen, from the library's buttons
ipcMain.handle('native:settings', (e, key, value) => {
  if (!fromLibrary(e)) return null;
  return pageSettings(key === undefined ? settings.all() : settings.set(String(key), value));
});
// what the library has open, for Discord's rich presence (presence.js): { id, title, details, state, image, icon }
const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
ipcMain.on('native:presence', (e, g) => {
  if (!fromLibrary(e) || !presence) return;
  if (!g || typeof g !== 'object') return presence.setGame(null);
  if (recent && g.id) recent.played(str(g.id, 40), str(g.title, 128), str(g.image, 300));
  presence.setGame({ id: str(g.id, 40), title: str(g.title, 128), details: str(g.details, 200), state: str(g.state, 200), image: str(g.image, 300), icon: str(g.icon, 300) });
});
// how rich presence is doing, for the library's SETTINGS (connected, or why not)
ipcMain.handle('native:presence-status', e => (fromLibrary(e) && presence ? presence.state() : null));
// (2026-12-15) who's online, from the library's friends panel: the tray menu lists them
ipcMain.on('native:friends', (e, list) => { if (fromLibrary(e) && tray) tray.friends(list); });
// (build 52) the Theater's "on the wall": the library's page records itself (its own window, nothing else), once, soon
let selfCap = null;
ipcMain.on('native:selfcap', e => { if (fromLibrary(e)) selfCap = { wc: e.sender, until: Date.now() + 8000 }; });
function takeSelfCap(frame) {
  const s = selfCap; if (!s || Date.now() > s.until || s.wc.isDestroyed()) return false;
  let wc = null; try { wc = webContents.fromFrame(frame); } catch { return false; }
  if (wc !== s.wc) return false;
  selfCap = null; return true;
}
ipcMain.on('native:projector', (e, what, arg) => {
  if (!fromLibrary(e) || !projector) return;
  if (what === 'start') projector.start(String(arg || ''));
  else if (what === 'sync') projector.sync(arg);
  else if (what === 'stop') projector.stop('the page let go');
});
// the bot's Discord application id (its /config.json, the same one the library signs in with)
let clientIdAsk = null;
function clientId() {
  if (!clientIdAsk) {
    clientIdAsk = web.fetch(SERVER + '/config.json').then(r => (r.ok ? r.json() : {})).then(c => String((c && c.clientId) || ''))
      .catch(() => '').then(id => { if (!id) clientIdAsk = null; return id; });
  }
  return clientIdAsk;
}
ipcMain.handle('native:fullscreen', (e, on) => {
  if (!fromLibrary(e) || !win || win.isDestroyed()) return false;
  win.setFullScreen(typeof on === 'boolean' ? on : !win.isFullScreen());
  return win.isFullScreen();
});
ipcMain.handle('native:install', (e, id) => (fromLibrary(e) ? packs.install(String(id)) : null));
// a native port (native/host.js): start it with the bot's pass, bring it forward, hand it a file (Poképile closed) or a
// pop-up (an achievement)
ipcMain.handle('native:game', async (e, op, id, a, b, c) => {
  if (!fromLibrary(e) || !native) return null;
  id = String(id || '');
  if (op === 'launch') {
    try { await withEngine(id); } catch (err) { return { error: `Couldn't download what ${((packs && packs.catalog()[id]) || {}).title || 'the game'} runs on: ${err.message || err}` }; }
    try {
      const r = await native.launch(id, { ticket: String((a && a.ticket) || ''), channel: String((a && a.channel) || '') });
      if (recent && r && r.ok) recent.played(id);          // (only a game that did start)
      return r;
    } catch (err) { return { error: err.message || String(err) }; }
  }
  if (op === 'running') return native.running(id);
  if (op === 'front') { native.front(id); return true; }
  if (op === 'write') { native.write(id, String(a || ''), String(b || '').slice(0, 4096)); return true; }
  if (op === 'toast') { native.toast(id, String(a || ''), String(b || ''), String(c || '')); return true; }
  if (op === 'log') { const f = native.logFile(id); if (f) shell.showItemInFolder(f); return !!f; }
  return null;
});
// Kingdom Hearts 358/2 Days's PC version (app build 34, native/kh.js): its page, in the library's frame, starts it
// and is its network (the room's datagrams both ways); the cartridge comes from the page once, in parts
ipcMain.handle('native:kh', (e, op, a, b) => {
  if (!fromLibrary(e) || !native) return null;
  const kh = native.kh;
  // (packs.json "native": false on kh switches the PC version off, as for the other ports)
  // (2026-12-11) its program may not be downloaded yet: it is when the game starts (native.prepare)
  if (op === 'available') return native.has('kh') && !((packs && packs.catalog()) || {}).kh?.nativeOff;
  if (op === 'has') return kh.hasData(String(a || ''));
  if (op === 'rom-begin') return kh.romBegin(String(a || ''), Number(b) || 0);
  if (op === 'rom-part') return kh.romPart(Number(a), b instanceof Uint8Array ? b : null);
  if (op === 'rom-end') return kh.romEnd();
  if (op === 'start') {
    if (recent) recent.played('kh');
    return withEngine('kh').then(() => kh.start(a && typeof a === 'object' ? a : {}, b && typeof b === 'object' ? b : {}), err => ({ error: err.message || String(err) }));
  }
  if (op === 'stop') { kh.stop(); return true; }
  if (op === 'log') { shell.showItemInFolder(kh.logFile); return true; }
  return null;
});
// (the room's datagrams and the next mission: many a second, no answer wanted)
ipcMain.on('native:kh-net', (e, bytes) => { if (native && bytes instanceof Uint8Array && fromLibrary(e)) native.kh.net(bytes); });
ipcMain.on('native:kh-mission', (e, n) => { if (native && fromLibrary(e)) native.kh.mission(Number(n) | 0); });
ipcMain.handle('native:uninstall', (e, id) => (fromLibrary(e) ? packs.uninstall(String(id)) : null));
// a file the player picked in the PC's own picker (any folder: they chose it), for the game that asked
function readPicked(full) {
  const st = fs.statSync(full);
  if (!st.isFile() || st.size > 2 * 1024 * 1024 * 1024) throw new Error('That file is too big.');
  const buf = fs.readFileSync(full);
  return { name: path.basename(full), data: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) };
}
ipcMain.handle('native:roms', async (e, op, name) => {
  if (!fromLibrary(e)) return null;
  if (op === 'list') return roms.list();
  if (op === 'read') return roms.read(name);
  if (op === 'open') { await shell.openPath(roms.folder); return true; }
  if (op === 'pick') {   // the PC's own file picker for a game's ROM (name = the game's accept="" list), starting in the ROMs folder
    const exts = String(name || '').split(',').map(x => x.trim().replace(/^\./, '').toLowerCase()).filter(x => /^[a-z0-9]{1,8}$/.test(x));
    const r = await dialog.showOpenDialog(win, { title: 'Pick your ROM', defaultPath: roms.folder, properties: ['openFile'],
      filters: exts.length ? [{ name: 'Game files', extensions: exts }, { name: 'All files', extensions: ['*'] }] : [] });
    if (r.canceled || !r.filePaths[0]) return null;
    return readPicked(r.filePaths[0]);
  }
  return null;
});

// (2026-12-15) the "start with Windows" setting: Windows' own list of programs that start at sign-in (only the installed
// app: a copy run from its folder for testing doesn't add itself)
let loginLast = '';
function loginSet(all) {
  if (process.platform !== 'win32' || !app.isPackaged) return;
  const want = loginItem(all);
  const key = JSON.stringify(want);
  if (key === loginLast) return;
  loginLast = key;
  try { app.setLoginItemSettings({ ...want, path: process.execPath }); } catch (err) { alog.write('[app] start with Windows:', err.message); }
}

nativeTheme.themeSource = 'dark';
Menu.setApplicationMenu(null);

app.on('second-instance', () => showLibrary());

// ---- (build 21) the tray: closing the window keeps the app running there, like Steam (setting trayOnClose)
// (Gaming Mode has no tray: an app hidden there would look to Steam like a game still running)
const trayOn = () => !!(!DECK.gamingMode && settings && settings.get('trayOnClose') && tray && tray.on());
function showLibrary(cmd) {
  if (cmd) pendingCmd = cmd;
  if (!win || win.isDestroyed()) { createWindow(); return; }      // (the new page asks for pendingCmd itself)
  hiddenForGame = false;
  if (win.isMinimized()) win.restore();
  const wasHidden = !win.isVisible();
  if (wasHidden) win.show();
  win.focus();
  if (wasHidden) probe('shown again');
  if (pendingCmd && !win.webContents.isLoading()) { win.webContents.send('native:command', pendingCmd); pendingCmd = null; }
}
// (build 22) the page of a window that comes back (from the tray, after the PC slept) gets asked something small; no
// answer in 8 s and it's started again. And it's redrawn, for a graphics process that went away meanwhile.
function probe(why) {
  if (!win || win.isDestroyed()) return;
  const wc = win.webContents;
  try { wc.invalidate(); } catch { /* fine */ }
  if (wc.isLoading() || wc.isCrashed()) return;          // (the load watch or render-process-gone has it)
  let answered = false;
  wc.executeJavaScript('document.readyState', true).then(() => { answered = true; }, () => { answered = true; });
  setTimeout(() => {
    if (answered || wc.isDestroyed()) return;
    alog.write('[window] no answer when', why, '- starting the page again');
    try { wc.forcefullyCrashRenderer(); } catch { /* fine */ }
  }, 8000);
}
// (build 22) things around the window: the graphics process going away (a blank window, the page itself fine), the PC
// sleeping, and the app itself being too busy to draw (each written to app.log)
function watchApp() {
  app.on('child-process-gone', (e, d) => {
    alog.write('[app] process gone:', d.type, d.reason, String(d.exitCode), d.name || '');
    if (d.type === 'GPU' && d.reason !== 'clean-exit' && win && !win.isDestroyed()) {
      setTimeout(() => { if (win && !win.isDestroyed() && win.isVisible()) { alog.write('[window] redrawn after the graphics process went'); win.webContents.reload(); } }, 1500);
    }
  });
  powerMonitor.on('suspend', () => alog.write('[app] PC going to sleep'));
  powerMonitor.on('resume', () => { alog.write('[app] PC awake'); setTimeout(() => { if (win && !win.isDestroyed() && win.isVisible()) probe('the PC woke up'); }, 3000); });
  let tick = Date.now();
  const t = setInterval(() => {
    const late = Date.now() - tick - 1000;
    tick = Date.now();
    if (late > 3000) alog.write('[app] was busy (or asleep) for', `${Math.round(late / 1000)} s`);
  }, 1000);
  if (t.unref) t.unref();
}
let trayTold = false;
function toTray() {
  const f = path.join(app.getPath('userData'), 'tray-told');
  if (trayTold || fs.existsSync(f)) return;
  trayTold = true;
  try { fs.writeFileSync(f, new Date().toISOString()); } catch { /* fine */ }
  tray.tell('Still running', 'armeniabot Activities is in the tray. Right-click its icon for your games, or Exit.');
}
function trayAct(what, id) {
  if (what === 'play') {
    if (native && native.running(id)) { native.front(id); return; }
    showLibrary({ cmd: 'play', id });
  } else if (what === 'library') showLibrary();
  else if (what === 'settings') showLibrary({ cmd: 'settings' });
  else if (what === 'friends') showLibrary({ cmd: 'friends' });
  else if (what === 'downloads') showLibrary({ cmd: 'downloads' });
  else if (what === 'roms') { if (roms) shell.openPath(roms.folder); }
  else if (what === 'update') { if (updater) updater.check(true); }
  else if (what === 'quit') app.quit();
}

// ---- (2026-12-16) Add to Steam (steam.js): asked in the app's own small window (updatewin.js)
const STEAM_ASKED = () => path.join(app.getPath('userData'), 'steam-asked.json');
async function offerSteam(ui, now = false) {
  if (!DECK.linux) return { state: 'not-linux' };
  if (!APPIMAGE) return { state: 'no-appimage' };
  if (!steam.hasSteam()) return { state: 'no-steam' };
  const target = path.join(app.getPath('home'), 'Applications', steam.FILE);
  if (!now && steam.added({ exe: target })) return { state: 'added' };
  let asked = {};
  try { asked = JSON.parse(fs.readFileSync(STEAM_ASKED(), 'utf8')); } catch { /* never */ }
  if (!now && asked.at && Date.now() - asked.at < 7 * 24 * 3600 * 1000) return { state: 'later' };
  const yes = await ui.choose({ kicker: DECK.deck ? 'Steam Deck' : 'Steam', title: 'Add armeniabot Activities to Steam?',
    sub: 'It goes in your Steam library as a game, with its own pictures, so you can open it from Gaming Mode with the controller. '
      + `The app is kept in your Applications folder (${target.replace(app.getPath('home'), '~')}).`,
    go: 'ADD TO STEAM', no: 'LATER' });
  try { fs.writeFileSync(STEAM_ASKED(), JSON.stringify({ at: Date.now(), yes })); } catch { /* fine */ }
  if (!yes) return { state: 'later' };
  let r;
  try { r = steam.addToSteam({ appImage: APPIMAGE, art: path.join(__dirname, 'steam'), log: (...a) => alog.write(...a) }); } catch (err) {
    alog.write('[steam] add:', err.message);
    await ui.info('warn', 'Couldn\'t add it to Steam', err.message, 'app', 'Steam');
    return { state: 'error', error: err.message };
  }
  if (r.running) {
    const restart = await ui.choose({ kicker: 'Added to Steam', title: 'Restart Steam to see it',
      sub: 'Steam shows new games after it starts again. Restart it now? (Or switch to Gaming Mode later: it restarts then.)', go: 'RESTART STEAM', no: 'LATER' });
    if (restart) steam.restartSteam({ log: (...a) => alog.write(...a) });
  } else await ui.info('info', 'Added to Steam', 'It\'s in your Steam library as armeniabot Activities. Open it from Gaming Mode like any game.', 'app', 'Steam');
  return { state: 'added', ...r };
}

app.whenReady().then(() => {
  alog = createAppLog(app.getPath('userData'));
  // (a fault nobody caught goes in app.log; it used to be a box of code over the game, and nothing on file)
  process.on('uncaughtException', err => alog.write('[app] error:', (err && err.stack) || String(err)));
  process.on('unhandledRejection', err => alog.write('[app] error (promise):', (err && err.stack) || String(err)));
  const gpu = app.getGPUFeatureStatus() || {};
  alog.write('[app] start, build', String(BUILD), 'Electron', process.versions.electron, 'graphics', gpu.gpu_compositing || '?', 'webgl', gpu.webgl || '?');
  watchApp();
  settings = createSettings(app.getPath('userData'), all => {
    if (win && !win.isDestroyed()) win.webContents.send('native:settings', pageSettings(all));
    if (presence) presence.refresh();
    if (packs) sendGames();          // (a game's "browser version" setting changes how it runs)
    if (tray) tray.set(!!all.trayOnClose);
    loginSet(all);
    if (adblock) adblock.set(all.blockAds);
  });
  loginSet(settings.all());
  recent = createRecent(app.getPath('userData'), () => { if (tray) tray.draw(); });
  tray = createTray({ Tray, Menu, nativeImage, net: web, BrowserWindow, dir: app.getPath('userData'), recent,
    iconPath: path.join(__dirname, process.platform === 'win32' ? 'tray.ico' : 'icon.png'),
    running: id => !!(native && native.running(id)), act: trayAct });
  tray.set(!!settings.get('trayOnClose'));
  // (what it did goes to %APPDATA%\armeniabot Activities\presence.log, kept small)
  const plog = path.join(app.getPath('userData'), 'presence.log');
  const pwrite = (...a) => {
    try {
      if (fs.existsSync(plog) && fs.statSync(plog).size > 256 * 1024) fs.renameSync(plog, plog + '.old');
      fs.appendFileSync(plog, `${new Date().toISOString()} ${a.join(' ')}\n`);
    } catch { /* fine */ }
  };
  let plast = '';
  const plogger = { info: (...a) => pwrite(...a), warn: (...a) => { const t = a.join(' '); if (t !== plast) { plast = t; pwrite(...a); } } };
  presence = createPresence({ getClientId: clientId, enabled: () => !!settings.get('richPresence'), server: SERVER_ORIGIN, log: plogger });
  presence.start();
  packs = createPacks({ dir: app.getPath('userData'), net: web, bundled: PORTED, catalogUrl: CATALOG_URL, onChange: () => { serve(); sendGames(); },
    // a native port runs instead of the browser version, unless packs.json switches it off ("native": false) or the
    // player picked the browser version in SETTINGS (crystalBrowser)
    native: (id, g) => native.has(id) && !(g && g.nativeOff) && !settings.get(`${id}Browser`),
    nativeNote: id => native.note(id),
    // (2026-12-11) the PC ports' engines download when the game is installed (native/engines.js)
    prepare: id => native.prepare(id),
    engine: id => (native.needsEngine(id) ? native.engineState(id) : null) });
  const romsHere = path.join(app.getPath('userData'), ROM_FOLDER_NAME);
  let documents = '';
  try { documents = app.getPath('documents'); } catch { /* this PC has none */ }
  roms = createRoms(documents ? path.join(documents, 'armeniabot Activities', ROM_FOLDER_NAME) : romsHere, romsHere);
  if (roms.folder === romsHere) alog.write('[app] Documents can\'t be written: the ROMs folder is', romsHere);
  native = createNative({ app, net: web, nativeImage, dialog, shell, roms, server: SERVER, userAgent: app.userAgentFallback, BrowserWindow, ipcMain, session,
    getWindow: () => win,
    sendKh: ev => { if (win && !win.isDestroyed()) win.webContents.send('native:kh', ev); },
    send: ev => {
      if (ev.type === 'library' || ev.type === 'pile' || ev.type === 'crash') hiddenForGame = false;   // (the library is back on screen)
      if (win && !win.isDestroyed()) win.webContents.send('native:game-event', ev);
      if (ev.type === 'ended' && tray) tray.draw();
      // the window was closed while the game ran: the app goes with the game, or to the tray (build 21)
      // (unless another game is still being played: the library, which came forward, stays)
      if (ev.type === 'ended' && hiddenForGame && native.anyRunning()) hiddenForGame = false;
      if (ev.type === 'ended' && hiddenForGame) { if (trayOn()) { hiddenForGame = false; if (win && !win.isDestroyed()) win.close(); } else app.quit(); }
    },
    // an engine download moved on: the library shows it on the game (packs.state)
    onEngines: () => { sendGames(); if (engineFor.length) engineShow(engineFor[engineFor.length - 1]); } });
  // (2026-12-11) --engines-selftest=<game>: download that game's engines, write engines\selftest.json, quit
  // (installer-test.yml checks the real installed app this way)
  const selftest = (process.argv.find(a => a.startsWith('--engines-selftest=')) || '').split('=')[1];
  if (selftest) {
    native.prepare(selftest).then(() => ({ ok: true }), err => ({ error: err.message || String(err) })).then(r => {
      const names = require('./native/engines').forGame(selftest);
      const out = { game: selftest, ...r, where: Object.fromEntries(names.map(n => [n, native.engines.where(n)])) };
      try { fs.mkdirSync(path.join(app.getPath('userData'), 'engines'), { recursive: true }); fs.writeFileSync(path.join(app.getPath('userData'), 'engines', 'selftest.json'), JSON.stringify(out, null, 1)); } catch { /* the test sees no file */ }
      app.exit(0);
    });
  }
  // (2026-12-11) games installed before the engines left the installer: theirs download in the background, one at a time
  if (!selftest) setTimeout(async () => {
    for (const id of Object.keys(packs.all())) {
      const st = packs.state(id);
      if (!st.installed || !st.native || !native.needsEngine(id)) continue;
      try { await native.prepare(id); } catch { /* shown on the game; tried again when it starts */ }
    }
  }, 15000);
  serve();
  permissions();
  // (2026-12-16) a page's "share your screen" (Armiinia Home's theater): the app's own picker (screenshare.js)
  // (2026-12-16) the Theater's projector for players inside Discord (projector.js): its window records itself
  projector = createProjector({ BrowserWindow, ipcMain, isServer, log: (...a) => alog.write(...a) });
  setupScreenShare({ isServer, getParent: () => win, icon: path.join(__dirname, 'icon.png'), log: m => alog.write(m), projector, selfCap: takeSelfCap });
  // ONE onBeforeRequest listener (Electron keeps only the last one a session is given):
  // (2026-12-16) on a Steam Deck the library is told it's a computer, not a phone (its touch screen can look like
  // one), also after the sign-in comes back to the plain address; and ads in videos are blocked (adblock.js)
  adblock = createAdblock({ dir: app.getPath('userData'), fetchImpl: (u, o) => web.fetch(u, o), enabled: settings.get('blockAds'), log: (...a) => alog.write(...a) });
  setTimeout(() => adblock.start(), 8000);
  const deckFix = DECK.deck || DECK.gamingMode;
  session.defaultSession.webRequest.onBeforeRequest({ urls: [...(deckFix ? [SERVER_ORIGIN + '/*'] : []), ...adblock.URLS] }, (d, done) => {
    try {
      if (deckFix && d.url.startsWith(SERVER_ORIGIN + '/')) {
        const u = new URL(d.url);
        if (d.resourceType === 'mainFrame' && u.pathname === '/' && !u.searchParams.has('platform')) { u.searchParams.set('platform', 'desktop'); return done({ redirectURL: u.toString() }); }
        return done({});
      }
      const r = adblock.check(d);
      if (r) return done(r);
    } catch { /* fine */ }
    done({});
  });
  // (2026-12-15) started with Windows / the last game straight away (startup.js)
  const plan = startupPlan({ argv: process.argv, settings: settings.all(), recent: recent.all() });
  alog.write('[app] start plan:', plan.show, plan.play || '-');
  startShow = plan.show;
  if (plan.play && !pendingCmd) pendingCmd = { cmd: 'play', id: plan.play };
  createWindow();
  // the newest list of games ready in the app (packs.json); the page is told when it changes
  packs.refresh();
  // (and again now and then: an app kept in the tray for days didn't hear about new games until it was opened anew)
  setInterval(() => packs.refresh(), 2 * 3600 * 1000);
  const updWin = createUpdateWindow({ getParent: () => win, icon: path.join(__dirname, 'icon.png') });
  engineWin = updWin;
  // after an update: what's new since the build this PC had (changelog.js), once the library is on screen
  // update.log: what the updater did (with the installer's switches), for when something looks wrong after an update
  const ulogFile = path.join(app.getPath('userData'), 'update.log');
  const ulog = (...a) => {
    try {
      if (fs.existsSync(ulogFile) && fs.statSync(ulogFile).size > 128 * 1024) fs.renameSync(ulogFile, ulogFile + '.old');
      fs.appendFileSync(ulogFile, `${new Date().toISOString()} build ${BUILD} ${a.join(' ')}\n`);
    } catch { /* fine */ }
  };
  // (build 15) the desktop shortcut setting off: the app's own shortcut goes after an update, whatever made it (shortcut.js)
  if (process.platform === 'win32') {
    const t = tidyDesktop({ dir: app.getPath('userData'), desktop: app.getPath('desktop'), exe: process.execPath, build: BUILD,
      keep: !!settings.get('desktopShortcut'), readLink: f => shell.readShortcutLink(f), log: ulog });
    if (t.why !== 'no update since the last start') ulog('desktop shortcut:', t.removed ? 'removed' : 'kept', `(${t.why})`);
  }
  const fresh = whatsNew({ dir: app.getPath('userData'), build: BUILD, log: require('./changelog.json') });
  if (fresh && win) win.webContents.once('did-finish-load', () => setTimeout(() => updWin.changes(fresh).catch(() => {}), 1200));
  updater = createUpdater({ app, dialog, net: web, getWindow: () => win, ownBuild: BUILD, repo: RELEASES_REPO, file: SETUP_FILE,
    // (2026-12-16) the Linux build replaces its own AppImage (updater.js)
    appImage: APPIMAGE, linuxFile: LINUX_FILE,
    // (2026-12-11) this app's runtime key (scripts/runtime-key.js): a release with a small update for it sends only that
    runtimeKey: (() => { try { return app.isPackaged ? fs.readFileSync(path.join(process.resourcesPath, 'runtime.txt'), 'utf8').trim() : ''; } catch { return ''; } })(),
    // benpaq 2026-12-05: "an option to disable a desktop shortcut upon each update"
    // (build 15) both ways: on puts it back too, since Inno Setup otherwise repeats the last install's choice
    setupArgs: () => [settings.get('desktopShortcut') ? '/MERGETASKS=desktopicon' : '/MERGETASKS=!desktopicon'],
    log: { error: (...a) => ulog('error', ...a), info: (...a) => ulog(...a) },
    // benpaq 2026-12-05: "make the update pop-up a little bit less ugly and Windows-y" (updatewin.js)
    ui: updWin });
  ipcMain.handle('native:update', e => (isServer(e.senderFrame && e.senderFrame.url) ? updater.check(true) : null));
  updater.start();
  // (2026-12-16) Linux with Steam: "Add to Steam" (steam.js), offered once the library is up, and again a week after
  // "Later"; --add-to-steam asks now, whatever was said before
  if (DECK.linux) ipcMain.handle('native:steam', async e => (fromLibrary(e) ? offerSteam(updWin, true) : null));
  if (DECK.linux) alog.write('[deck]', JSON.stringify(DECK), APPIMAGE ? 'AppImage' : 'not an AppImage');
  if (DPLAN.offerSteam && win) {
    // (dom-ready: did-finish-load waits for every picture, and one slow cover can hold it back for minutes)
    win.webContents.once('dom-ready', () => setTimeout(() => offerSteam(updWin, process.argv.includes('--add-to-steam'))
      .then(r => alog.write('[steam] offer:', r.state), err => alog.write('[steam]', err.message)), fresh ? 9000 : 2500));
  }
}).catch(err => {
  // (a start that fails says why; it used to leave the app running with no window, which also kept it from opening again)
  alog.write('[app] could not start:', (err && err.stack) || String(err));
  dialog.showErrorBox('armeniabot Activities couldn\'t start', `${(err && err.message) || err}\n\nThe details are in ${path.join(app.getPath('userData'), 'app.log')}`);
  app.exit(1);
});

// (in the tray, the app stays without a window: build 21)
app.on('window-all-closed', () => { if (!quitting && trayOn()) return; app.quit(); });
app.on('before-quit', e => {
  // a native game still running: it saves to the bot and closes first (a few seconds at most)
  if (!quitting && native && native.anyRunning()) {
    e.preventDefault();
    quitting = true;
    native.stopAll();
    const t0 = Date.now();
    const wait = setInterval(() => { if (!native.anyRunning() || Date.now() - t0 > 9000) { clearInterval(wait); app.quit(); } }, 200);
    return;
  }
  quitting = true;
  if (native) native.stopAll();              // (a game's copy being compiled with its window closed stops too)
  if (presence) presence.stop();
  if (tray) tray.destroy();
});
