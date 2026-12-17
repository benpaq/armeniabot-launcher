'use strict';
// Sharing your screen from the app (benpaq 2026-12-16: "for launcher players to be able to share their screen", for
// Armiinia Home's theater). A page's navigator.mediaDevices.getDisplayMedia() does nothing in Electron until the app
// answers it, so: only the library's own pages may ask (isServer), and the app shows its own picker (sharepick.html):
// your screens and windows with a picture of each, and "Share sound too" (Windows: what the PC plays). Cancel = the
// page is told no (NotAllowedError), as in a browser. On Linux under Wayland the system's own picker has already
// asked by the time we get the list (it holds just the one you chose), so that one is shared straight away.
const path = require('path');
const { BrowserWindow, desktopCapturer, ipcMain, session } = require('electron');
const WIN = process.platform === 'win32';

function pickWindow({ getParent, icon, sources, audioOk }) {
  return new Promise(resolve => {
    const parent = getParent && getParent();
    const w = new BrowserWindow({
      width: 760, height: 560, parent: parent && !parent.isDestroyed() ? parent : undefined, modal: !!(parent && !parent.isDestroyed()),
      frame: false, resizable: false, minimizable: false, maximizable: false, fullscreenable: false, show: false,
      title: 'Share your screen', icon, backgroundColor: '#121926',
      webPreferences: { preload: path.join(__dirname, 'sharepick-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, disableDialogs: true }
    });
    w.setMenu(null);
    let done = false;
    const finish = v => { if (done) return; done = true; ipcMain.removeListener('share:answer', onAnswer); if (!w.isDestroyed()) w.close(); resolve(v); };
    const onAnswer = (e, a) => { if (e.sender !== w.webContents) return; finish(a && typeof a.id === 'string' ? { id: a.id, audio: !!a.audio } : null); };
    ipcMain.on('share:answer', onAnswer);
    w.on('closed', () => finish(null));
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    w.webContents.on('will-navigate', e => e.preventDefault());
    w.webContents.once('did-finish-load', () => {
      w.webContents.send('share:list', {
        audioOk,
        sources: sources.map(s => ({ id: s.id, name: s.name, screen: s.id.startsWith('screen:'), thumb: s.thumbnail && !s.thumbnail.isEmpty() ? s.thumbnail.toDataURL() : '', icon: s.appIcon && !s.appIcon.isEmpty() ? s.appIcon.toDataURL() : '' }))
      });
      w.show(); w.focus();
    });
    w.loadFile(path.join(__dirname, 'sharepick.html')).catch(() => finish(null));
  });
}

// projector: (projector.js) its hidden window records itself, with no picker
// selfCap(frame): (build 52) the library's page asked to record itself (the Theater's "on the wall"): its own window
// only, picture only, no picker; the page then cuts it down to its player box (Element Capture)
function setupScreenShare({ isServer, getParent, icon, log = () => {}, projector = null, selfCap = null }) {
  let busy = false;
  session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
    const from = (request.frame && request.frame.url) || request.securityOrigin || '';
    if (projector && isServer(from) && projector.owns(request.frame)) { callback({ video: request.frame, audio: request.frame }); return; }
    if (selfCap && isServer(from) && selfCap(request.frame)) { log('on the wall: the page records itself'); callback({ video: request.frame }); return; }
    if (!isServer(from) || busy) { callback(null); return; }   // (not the library's own page, or a picker already open)
    busy = true;
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 320, height: 180 }, fetchWindowIcons: true });
      if (!sources.length) { callback(null); return; }
      const audioOk = WIN;   // (Windows can share what the PC plays; elsewhere just the picture)
      const pick = !WIN && sources.length === 1 ? { id: sources[0].id, audio: false } : await pickWindow({ getParent, icon, sources, audioOk });
      const src = pick && sources.find(s => s.id === pick.id);
      if (!src) { log('screen share: cancelled'); callback(null); return; }
      log(`screen share: ${src.id.split(':')[0]}${pick.audio && audioOk ? ' + sound' : ''}`);
      callback(pick.audio && audioOk && request.audioRequested !== false ? { video: src, audio: 'loopback' } : { video: src });
    } catch (err) {
      log('screen share failed: ' + (err && err.message));
      try { callback(null); } catch { /* answered already */ }
    } finally { busy = false; }
  });
}

module.exports = { setupScreenShare };
