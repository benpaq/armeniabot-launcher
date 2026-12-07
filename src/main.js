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
const { app, BrowserWindow, Menu, Tray, dialog, ipcMain, nativeImage, nativeTheme, net, protocol, session, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const { SERVER, RELEASES_REPO, SETUP_FILE, SIGN_IN_HOSTS, CATALOG_URL, ROM_FOLDER_NAME } = require('./config');
const { createUpdater } = require('./updater');
const { createPacks } = require('./packs');
const { fileResponse, createRoms } = require('./local');
const { createSettings } = require('./settings');
const { createPresence } = require('./presence');
const { createUpdateWindow } = require('./updatewin');
const { whatsNew } = require('./changelog');
const { tidyDesktop } = require('./shortcut');
const { createNative } = require('./native/host');
const { createRecent } = require('./recent');
const { createTray } = require('./tray');

const BUILD = (() => { try { return Number(require('./build.json').build) || 0; } catch { return 0; } })();
const PORTED = (() => { try { return require('./ported.json'); } catch { return { games: {} }; } })();
const SERVER_ORIGIN = new URL(SERVER).origin;

app.setAppUserModelId('com.armeniabot.activities');
// one app at a time: opening it again brings the open one forward
if (!app.requestSingleInstanceLock()) { app.quit(); return; }

let win = null;
let packs = null, roms = null, settings = null, presence = null, native = null, recent = null, tray = null, updater = null;
// (build 21) a tray menu's ask for the library page, given to it once it's loaded (native:info / native:command)
let pendingCmd = null;
let quitting = false, hiddenForGame = false;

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
  try { return JSON.parse(fs.readFileSync(STATE(), 'utf8')); } catch { return {}; }
}
function saveState() {
  if (!win || win.isDestroyed()) return;
  try { fs.writeFileSync(STATE(), JSON.stringify({ bounds: win.getNormalBounds(), max: win.isMaximized(), full: win.isFullScreen() })); } catch { /* fine */ }
}

function offline(why) {
  if (!win || win.isDestroyed()) return;
  win.loadFile(path.join(__dirname, 'offline.html'), { query: { to: SERVER + '/', why: why || '' } });
}

function createWindow() {
  const st = loadState();
  const b = st.bounds || {};
  win = new BrowserWindow({
    width: b.width || 1360, height: b.height || 860, x: b.x, y: b.y,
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
  if (st.full) win.setFullScreen(true);
  win.once('ready-to-show', () => win.show());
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
  wc.on('render-process-gone', (e, d) => { if (d.reason !== 'clean-exit') offline(`The page stopped (${d.reason}).`); });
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
  win.loadURL(SERVER + '/');
  return win;
}

// ---- an installed game's files come from this PC; everything else (the library, the bot's API, .html pages) from the bot
function serve() {
  const scheme = new URL(SERVER).protocol.slice(0, -1);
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
const ALLOWED = new Set(['fullscreen', 'pointerLock', 'keyboardLock', 'media', 'clipboard-sanitized-write', 'clipboard-read', 'midi', 'idle-detection', 'window-management']);
function permissions() {
  const s = session.defaultSession;
  s.setPermissionRequestHandler((wc, perm, done, details) => done(isServer(details.requestingUrl || wc.getURL()) && ALLOWED.has(perm)));
  s.setPermissionCheckHandler((wc, perm, origin) => isServer(origin) && ALLOWED.has(perm));
}

ipcMain.on('native:info', e => {
  const command = fromLibrary(e) && pendingCmd ? pendingCmd : null;
  if (command) pendingCmd = null;
  e.returnValue = { app: 'armeniabot Activities', version: app.getVersion(), build: BUILD, server: SERVER_ORIGIN, command,
    games: packs ? packs.all() : {}, romFolder: roms ? roms.folder : '',
    settings: settings ? settings.all() : {}, fullscreen: !!(win && !win.isDestroyed() && win.isFullScreen()) };
});
ipcMain.on('native:open', (e, url) => { if (fromLibrary(e)) openOutside(url); });
// the app's settings (settings.js) and full screen, from the library's buttons
ipcMain.handle('native:settings', (e, key, value) => {
  if (!fromLibrary(e)) return null;
  return key === undefined ? settings.all() : settings.set(String(key), value);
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
// the bot's Discord application id (its /config.json, the same one the library signs in with)
let clientIdAsk = null;
function clientId() {
  if (!clientIdAsk) {
    clientIdAsk = net.fetch(SERVER + '/config.json').then(r => (r.ok ? r.json() : {})).then(c => String((c && c.clientId) || ''))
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
    if (recent) recent.played(id);
    try { return await native.launch(id, { ticket: String((a && a.ticket) || ''), channel: String((a && a.channel) || '') }); } catch (err) { return { error: err.message || String(err) }; }
  }
  if (op === 'running') return native.running(id);
  if (op === 'front') { native.front(id); return true; }
  if (op === 'write') { native.write(id, String(a || ''), String(b || '').slice(0, 4096)); return true; }
  if (op === 'toast') { native.toast(id, String(a || ''), String(b || ''), String(c || '')); return true; }
  if (op === 'log') { const f = native.logFile(id); if (f) shell.showItemInFolder(f); return !!f; }
  return null;
});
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

nativeTheme.themeSource = 'dark';
Menu.setApplicationMenu(null);

app.on('second-instance', () => showLibrary());

// ---- (build 21) the tray: closing the window keeps the app running there, like Steam (setting trayOnClose)
const trayOn = () => !!(settings && settings.get('trayOnClose') && tray && tray.on());
function showLibrary(cmd) {
  if (cmd) pendingCmd = cmd;
  if (!win || win.isDestroyed()) { createWindow(); return; }      // (the new page asks for pendingCmd itself)
  hiddenForGame = false;
  if (win.isMinimized()) win.restore();
  if (!win.isVisible()) win.show();
  win.focus();
  if (pendingCmd && !win.webContents.isLoading()) { win.webContents.send('native:command', pendingCmd); pendingCmd = null; }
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
  else if (what === 'roms') { if (roms) shell.openPath(roms.folder); }
  else if (what === 'update') { if (updater) updater.check(true); }
  else if (what === 'quit') app.quit();
}

app.whenReady().then(() => {
  settings = createSettings(app.getPath('userData'), all => {
    if (win && !win.isDestroyed()) win.webContents.send('native:settings', all);
    if (presence) presence.refresh();
    if (packs) sendGames();          // (a game's "browser version" setting changes how it runs)
    if (tray) tray.set(!!all.trayOnClose);
  });
  recent = createRecent(app.getPath('userData'), () => { if (tray) tray.draw(); });
  tray = createTray({ Tray, Menu, nativeImage, net, BrowserWindow, dir: app.getPath('userData'), recent,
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
  packs = createPacks({ dir: app.getPath('userData'), net, bundled: PORTED, catalogUrl: CATALOG_URL, onChange: sendGames,
    // a native port runs instead of the browser version, unless packs.json switches it off ("native": false) or the
    // player picked the browser version in SETTINGS (crystalBrowser)
    native: (id, g) => native.has(id) && !(g && g.nativeOff) && !settings.get(`${id}Browser`) });
  roms = createRoms(path.join(app.getPath('documents'), 'armeniabot Activities', ROM_FOLDER_NAME));
  native = createNative({ app, net, nativeImage, dialog, shell, roms, server: SERVER, userAgent: app.userAgentFallback, BrowserWindow, ipcMain,
    getWindow: () => win,
    send: ev => {
      if (ev.type === 'library' || ev.type === 'pile' || ev.type === 'crash') hiddenForGame = false;   // (the library is back on screen)
      if (win && !win.isDestroyed()) win.webContents.send('native:game-event', ev);
      if (ev.type === 'ended' && tray) tray.draw();
      // the window was closed while the game ran: the app goes with the game, or to the tray (build 21)
      if (ev.type === 'ended' && hiddenForGame) { if (trayOn()) { hiddenForGame = false; if (win && !win.isDestroyed()) win.close(); } else app.quit(); }
    } });
  serve();
  permissions();
  createWindow();
  // the newest list of games ready in the app (packs.json); the page is told when it changes
  packs.refresh();
  const updWin = createUpdateWindow({ getParent: () => win, icon: path.join(__dirname, 'icon.png') });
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
  updater = createUpdater({ app, dialog, net, getWindow: () => win, ownBuild: BUILD, repo: RELEASES_REPO, file: SETUP_FILE,
    // benpaq 2026-12-05: "an option to disable a desktop shortcut upon each update"
    // (build 15) both ways: on puts it back too, since Inno Setup otherwise repeats the last install's choice
    setupArgs: () => [settings.get('desktopShortcut') ? '/MERGETASKS=desktopicon' : '/MERGETASKS=!desktopicon'],
    log: { error: (...a) => ulog('error', ...a), info: (...a) => ulog(...a) },
    // benpaq 2026-12-05: "make the update pop-up a little bit less ugly and Windows-y" (updatewin.js)
    ui: updWin });
  ipcMain.handle('native:update', e => (isServer(e.senderFrame && e.senderFrame.url) ? updater.check(true) : null));
  updater.start();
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
  if (presence) presence.stop();
  if (tray) tray.destroy();
});
