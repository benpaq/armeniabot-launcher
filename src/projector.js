'use strict';
// The PROJECTOR (benpaq 2026-12-16: "there has to be SOMETHING we can do regarding inside Discord"). YouTube and
// Twitch can't play inside Discord's app, so when someone watching from Discord is in Armiinia Home's Theater, a PC
// app player there lends their app: it opens the bot's projector page (games/home/home/projector.html) in a hidden
// window of its own, which plays the video in the site's own player (so the app's ad blocker covers it), records just
// that window, picture and sound (setDisplayMediaRequestHandler hands it its own frame: never the screen, nothing else
// from the PC), and sends it up the Theater's screen-share link for the Discord viewers. The window is muted: the
// player hears the video from their own copy in the Theater as before.
//   start(url)  only the library's own pages (isServer); one projector at a time; a new start replaces it
//   sync(s)     { want: seconds | null (live), paused } from the page that lent the app, passed to the window
//   stop()      also when the page stops keeping it in step for 10 s, or the projector page says it ended
const path = require('path');

const W = 1280, H = 720;
const QUIET_MS = 10000;

function createProjector({ BrowserWindow, ipcMain, isServer, log = () => {} }) {
  let w = null, lastSync = 0, timer = null, url = '';

  function stop(why) {
    if (timer) { clearInterval(timer); timer = null; }
    const x = w; w = null; url = '';
    if (x && !x.isDestroyed()) { log(`[projector] stopped${why ? ': ' + why : ''}`); x.destroy(); }
  }
  function start(u) {
    if (typeof u !== 'string' || !isServer(u)) return { error: 'not the library' };
    if (w && url === u) return { ok: true };
    stop('replaced');
    url = u; lastSync = Date.now();
    w = new BrowserWindow({
      width: W, height: H, useContentSize: true, show: false, frame: false, skipTaskbar: true, focusable: false, resizable: false,
      title: 'Armiinia Home projector', backgroundColor: '#000000',
      webPreferences: { preload: path.join(__dirname, 'projector-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true,
        backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required', disableDialogs: true }
    });
    w.setMenu(null);
    w.webContents.setAudioMuted(true);
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const mine = w;
    w.webContents.on('will-navigate', (e, to) => { if (!isServer(to)) e.preventDefault(); });
    w.webContents.on('render-process-gone', () => { if (w === mine) stop('its page crashed'); });
    w.on('closed', () => { if (w === mine) { w = null; url = ''; } });
    // (hidden, it still paints for its own recording: ~28 fps measured; incrementCapturerCount made it hang)
    w.loadURL(u).catch(err => { if (w === mine) stop('it would not load: ' + (err && err.message)); });
    timer = setInterval(() => { if (Date.now() - lastSync > QUIET_MS) stop('no word from the page'); }, 2000);
    log('[projector] started');
    return { ok: true };
  }
  function sync(s) {
    if (!w || w.isDestroyed() || !s || typeof s !== 'object') return;
    lastSync = Date.now();
    const want = s.want == null ? null : Number(s.want);
    w.webContents.send('projector:sync', { want: Number.isFinite(want) ? want : null, paused: !!s.paused });
  }
  // the projector page: 'live' | 'ended' | 'error'
  ipcMain.on('projector:state', (e, st, msg) => {
    if (!w || e.sender !== w.webContents) return;
    log(`[projector] ${String(st).slice(0, 20)}${msg ? ': ' + String(msg).slice(0, 200) : ''}`);
    if (st === 'ended' || st === 'error') stop('');
  });
  // (screenshare.js) a request from the projector window records that window itself, picture and sound
  const owns = frame => {
    try { const m = w && !w.isDestroyed() && w.webContents.mainFrame, t = frame && frame.top; return !!(m && t && m.processId === t.processId && m.routingId === t.routingId); } catch { return false; }
  };
  return { start, sync, stop, owns, running: () => !!w, W, H };
}

module.exports = { createProjector };
