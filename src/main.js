'use strict';
// armeniabot Activities for Windows: the library of the armeniabot Discord Activities as an app.
//
// The window shows the bot's own library page (play.armeniabot.com), the same code as in Discord and on
// the web, so both always match (benpaq 2026-12-05: "all updates would also have to be ported to both").
// Signing in is the website's "Sign in with Discord", inside this window; saves live on the bot, so they
// are the same everywhere. preload.js tells the page it is in the app and which games are ready here
// (ported.json); the page (web/main.js on the bot) shows "Not available yet" on the rest.
const { app, BrowserWindow, Menu, dialog, ipcMain, nativeTheme, net, session, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const { SERVER, RELEASES_REPO, SETUP_FILE, SIGN_IN_HOSTS } = require('./config');
const { createUpdater } = require('./updater');

const BUILD = (() => { try { return Number(require('./build.json').build) || 0; } catch { return 0; } })();
const PORTED = (() => { try { return require('./ported.json').games || {}; } catch { return {}; } })();
const SERVER_ORIGIN = new URL(SERVER).origin;

app.setAppUserModelId('com.armeniabot.activities');
// one app at a time: opening it again brings the open one forward
if (!app.requestSingleInstanceLock()) { app.quit(); return; }

let win = null;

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
      backgroundThrottling: false        // games keep their pace when the window is behind another
    }
  });
  if (st.max) win.maximize();
  if (st.full) win.setFullScreen(true);
  win.once('ready-to-show', () => win.show());
  win.on('close', saveState);
  win.on('closed', () => { win = null; });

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
  // keys of the app's own: F11 full screen, Ctrl+Shift+R reload, Ctrl+Shift+I the page's tools, Ctrl +/-/0 zoom
  wc.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return;
    const k = String(input.key || '').toLowerCase();
    const ctrl = input.control || input.meta;
    if (k === 'f11') { win.setFullScreen(!win.isFullScreen()); e.preventDefault(); }
    else if (ctrl && input.shift && k === 'r') { wc.reloadIgnoringCache(); e.preventDefault(); }
    else if (ctrl && input.shift && k === 'i') { wc.toggleDevTools(); e.preventDefault(); }
    else if (ctrl && !input.shift && (k === '=' || k === '+')) { wc.setZoomLevel(Math.min(4, wc.getZoomLevel() + 0.5)); e.preventDefault(); }
    else if (ctrl && !input.shift && k === '-') { wc.setZoomLevel(Math.max(-4, wc.getZoomLevel() - 0.5)); e.preventDefault(); }
    else if (ctrl && !input.shift && k === '0') { wc.setZoomLevel(0); e.preventDefault(); }
  });

  win.loadURL(SERVER + '/');
  return win;
}

// ---- what the page may ask for: only the library's own page, and only what games use
const ALLOWED = new Set(['fullscreen', 'pointerLock', 'keyboardLock', 'media', 'clipboard-sanitized-write', 'clipboard-read', 'midi', 'idle-detection', 'window-management']);
function permissions() {
  const s = session.defaultSession;
  s.setPermissionRequestHandler((wc, perm, done, details) => done(isServer(details.requestingUrl || wc.getURL()) && ALLOWED.has(perm)));
  s.setPermissionCheckHandler((wc, perm, origin) => isServer(origin) && ALLOWED.has(perm));
}

ipcMain.on('native:info', e => {
  e.returnValue = { app: 'armeniabot Activities', version: app.getVersion(), build: BUILD, server: SERVER_ORIGIN, ported: PORTED };
});
ipcMain.on('native:open', (e, url) => { if (isServer(e.senderFrame && e.senderFrame.url)) openOutside(url); });

nativeTheme.themeSource = 'dark';
Menu.setApplicationMenu(null);

app.on('second-instance', () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
});

app.whenReady().then(() => {
  permissions();
  createWindow();
  const updater = createUpdater({ app, dialog, net, getWindow: () => win, ownBuild: BUILD, repo: RELEASES_REPO, file: SETUP_FILE });
  ipcMain.handle('native:update', e => (isServer(e.senderFrame && e.senderFrame.url) ? updater.check(true) : null));
  updater.start();
});

app.on('window-all-closed', () => app.quit());
