'use strict';
// The update window (update.html): the app's own small window in the library's look, in place of Windows' message
// boxes (benpaq 2026-12-05). updater.js asks it: ask(offer) -> true (install) / false (later), progress(0..1 or null)
// while the new build downloads, info(kind, title, text) for "you have the newest version" and errors.
const path = require('path');
const { BrowserWindow, ipcMain } = require('electron');

// the release's text (the commit message) as a few lines: no attribution lines, no bullets' dashes
function noteLines(text) {
  return String(text || '').split(/\r?\n/)
    .map(l => l.replace(/^\s*[-*•]\s*/, '').trim())
    .filter(l => l && !/^(co-authored-by|claude-session|signed-off-by):/i.test(l) && !/^https?:\/\/\S+$/.test(l))
    .slice(0, 8)
    .map(l => (l.length > 220 ? l.slice(0, 219) + '…' : l));
}

function createUpdateWindow({ getParent, icon }) {
  let win = null, loaded = null, waiting = null, last = null;

  function open(height) {
    if (win && !win.isDestroyed()) {
      const w = win;
      return loaded.then(() => { if (!w.isDestroyed()) { const [x, y] = w.getPosition(), [, hh] = w.getSize(); w.setBounds({ x, y: Math.round(y + (hh - height) / 2), width: 460, height }); } return w; });
    }
    const parent = getParent();
    const w = win = new BrowserWindow({
      width: 460, height, parent: parent && !parent.isDestroyed() ? parent : undefined, modal: false,
      frame: false, transparent: true, resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
      skipTaskbar: !!parent, show: false, alwaysOnTop: !parent, title: 'armeniabot Activities', icon,
      backgroundColor: '#00000000', hasShadow: true,
      webPreferences: { preload: path.join(__dirname, 'update-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, disableDialogs: true }
    });
    w.setMenu(null);
    w.on('closed', () => {
      if (win !== w) return;          // (an older one, closed on its way out)
      win = null;
      if (waiting) { const f = waiting; waiting = null; f('no'); }
    });
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    w.webContents.on('will-navigate', e => e.preventDefault());
    return (loaded = w.loadFile(path.join(__dirname, 'update.html')).then(() => {
      if (parent && !parent.isDestroyed()) {   // in the middle of the app's window
        const p = parent.getBounds();
        w.setPosition(Math.round(p.x + (p.width - 460) / 2), Math.round(p.y + (p.height - height) / 2));
      }
      w.show();
      return w;
    }));
  }
  function show(view, height) {
    last = view;
    return open(height).then(w => { if (!w.isDestroyed()) w.webContents.send('upd:show', view); });
  }
  // (forgotten at once, so a window asked for right after is a new one)
  function close() { const w = win; win = null; if (w && !w.isDestroyed()) w.close(); }

  // the page says how tall its card is: the window grows or shrinks to it (and stays in the middle of the app)
  ipcMain.on('upd:fit', (e, h) => {
    if (!win || e.sender !== win.webContents || win.isDestroyed()) return;
    const height = Math.max(160, Math.min(600, Math.round(h)));
    const [x, y] = win.getPosition(), [, hh] = win.getSize();
    if (Math.abs(hh - height) > 2) win.setBounds({ x, y: Math.round(y + (hh - height) / 2), width: 460, height });
  });
  ipcMain.on('upd:answer', (e, a) => {
    if (!win || e.sender !== win.webContents) return;
    if (waiting) { const w = waiting; waiting = null; w(a); return; }
    if (last && last.kind !== 'busy') close();
  });

  return {
    // an update to offer: true = install it now
    ask(offer, own) {
      const notes = noteLines(offer.notes);
      return new Promise(resolve => {
        waiting = a => resolve(a === 'go');
        show({ kind: 'offer', kicker: 'Update ready', title: `Build ${offer.build} is out`,
          sub: `You have build ${own || 'dev'}. It takes a few seconds, and the app opens again by itself. Your sign-in, settings and games stay.`,
          notes, go: 'INSTALL AND RESTART', no: 'LATER' }, notes.length ? 330 : 236).catch(() => resolve(false));
      }).then(yes => { if (!yes) close(); return yes; });
    },
    // the download: 0..1, or null while its size isn't known
    progress(p, build) {
      return show({ kind: 'busy', kicker: 'Updating', title: `Getting build ${build}`,
        sub: typeof p === 'number' ? `Downloading… ${Math.round(p * 100)}%` : 'Starting the installer…', progress: p }, 176);
    },
    // "What's new" after an update (changelog.js): { from, to, changes: [{ build, items }] }
    changes(w) {
      const many = w.changes.length > 1;
      const groups = w.changes.map(c => ({ title: many ? `Build ${c.build}` : "What's new", items: c.items }));
      const lines = w.changes.reduce((n, c) => n + c.items.length + (many ? 1 : 0), 0);
      return show({ kind: 'changes', kicker: 'Updated', title: `You're on build ${w.to}`,
        sub: many ? `Here's everything since build ${w.from}.` : `Here's what changed since build ${w.from}.`, groups, go: 'GOT IT' },
      Math.min(560, 236 + lines * 24));
    },
    info(kind, title, text) {
      return show({ kind: kind === 'warn' ? 'warn' : 'info', kicker: kind === 'warn' ? 'Update' : 'Up to date', title, sub: text || '', no: 'OK' }, 196);
    },
    close
  };
}

module.exports = { createUpdateWindow, noteLines };
