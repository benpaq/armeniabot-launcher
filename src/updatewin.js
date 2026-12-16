'use strict';
// The update window (update.html): the app's own small window in the library's look, in place of Windows' message
// boxes (benpaq 2026-12-05). updater.js asks it: ask(offer) -> true (install) / false (later), progress(0..1 or null)
// while the new build downloads, info(kind, title, text) for "you have the newest version" and errors.
const path = require('path');
const { BrowserWindow, ipcMain } = require('electron');
const LINUX = process.platform === 'linux';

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
  // (2026-12-16) who the window is showing something for: 'update' (updater.js), 'engine', 'changes' or 'app' (Add to
  // Steam). A close(who) from someone else leaves it open: the updater's quiet "couldn't check" closed Add to Steam's
  // question while it waited for an answer.
  let owner = '';

  // Where the window's middle stays while it grows or shrinks. Kept here, not worked out again from the window's
  // position each time: that rounded by a pixel on every download tick, and the window crept down the screen
  // (benpaq 2026-12-07: "the update bar moves vertically with the install percentage").
  let mid = null, ownMove = 0;
  function place(w, height) {
    if (!w || w.isDestroyed()) return;
    const [, hh] = w.getSize();
    if (Math.abs(hh - height) <= 2) return;
    if (!mid) { const b = w.getBounds(); mid = { x: b.x + b.width / 2, y: b.y + b.height / 2 }; }
    ownMove = Date.now();
    w.setBounds({ x: Math.round(mid.x - 230), y: Math.round(mid.y - height / 2), width: 460, height });
  }

  function open(height) {
    // already open: it keeps its size, and the page's fit (upd:fit) sizes it to what it shows
    if (win && !win.isDestroyed()) return loaded;
    const parent = getParent();
    const w = win = new BrowserWindow({
      width: 460, height, parent: parent && !parent.isDestroyed() ? parent : undefined, modal: false,
      // (Linux: not see-through. Without a compositor, as in some X11 sessions, a see-through window isn't drawn at all)
      frame: false, transparent: !LINUX, resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
      skipTaskbar: !!parent, show: false, alwaysOnTop: !parent, title: 'armeniabot Activities', icon,
      backgroundColor: LINUX ? '#121926' : '#00000000', hasShadow: true,
      webPreferences: { preload: path.join(__dirname, 'update-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, disableDialogs: true }
    });
    w.setMenu(null);
    mid = null;
    // dragged by the person: its middle is where they put it (not our own setBounds)
    w.on('moved', () => { if (win === w && Date.now() - ownMove > 500) { const b = w.getBounds(); mid = { x: b.x + b.width / 2, y: b.y + b.height / 2 }; } });
    w.on('closed', () => {
      // (a question still waiting is answered "no", whichever window it was in)
      if (waiting) { const f = waiting; waiting = null; f('no'); }
      if (win !== w) return;          // (an older one, closed on its way out)
      win = null;
    });
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    w.webContents.on('will-navigate', e => e.preventDefault());
    return (loaded = w.loadFile(path.join(__dirname, 'update.html')).then(() => {
      if (parent && !parent.isDestroyed()) {   // in the middle of the app's window
        const p = parent.getBounds();
        mid = { x: p.x + p.width / 2, y: p.y + p.height / 2 };
        ownMove = Date.now();
        w.setPosition(Math.round(mid.x - 230), Math.round(mid.y - height / 2));
      }
      w.show();
      return w;
    }));
  }
  function show(view, height, who = 'update') {
    last = view;
    owner = who;
    return open(height).then(w => { if (!w.isDestroyed()) w.webContents.send('upd:show', view); });
  }
  // (forgotten at once, so a window asked for right after is a new one)
  function close(who) {
    if (who && owner && who !== owner) return;
    const w = win; win = null; owner = '';
    if (waiting) { const f = waiting; waiting = null; f('no'); }
    if (w && !w.isDestroyed()) w.close();
  }

  // the page says how tall its card is: the window grows or shrinks to it (and stays in the middle of the app)
  ipcMain.on('upd:fit', (e, h) => {
    if (!win || e.sender !== win.webContents || win.isDestroyed()) return;
    place(win, Math.max(160, Math.min(600, Math.round(h))));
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
        if (waiting) { const f = waiting; waiting = null; f('no'); }   // (one question at a time: an older one is a no)
        waiting = a => resolve(a === 'go');
        show({ kind: 'offer', kicker: 'Update ready', title: `Build ${offer.build} is out`,
          sub: `You have build ${own || 'dev'}. It takes a few seconds, and the app opens again by itself. Your sign-in, settings and games stay.`,
          notes, go: 'INSTALL AND RESTART', no: 'LATER' }, notes.length ? 330 : 236).catch(() => resolve(false));
      }).then(yes => { if (!yes) close(); return yes; });
    },
    // the download: 0..1, or null while its size isn't known
    progress(p, build) {
      return show({ kind: 'busy', kicker: 'Updating', title: `Getting build ${build}`,
        sub: typeof p === 'number' ? `Downloading… ${Math.round(p * 100)}%` : (process.platform === 'linux' ? 'Opening the new version…' : 'Starting the installer…'), progress: p }, 176);
    },
    // (2026-12-11) a game's engine downloading on its first start: 0..1
    engine(title, p) {
      return show({ kind: 'busy', kicker: 'First start', title: `Getting ${title} ready`,
        sub: `Downloading what it runs on (only this once)… ${Math.round((Number(p) || 0) * 100)}%`, progress: Number(p) || 0 }, 176, 'engine');
    },
    // "What's new" after an update (changelog.js): { from, to, changes: [{ build, items }] }
    changes(w) {
      const many = w.changes.length > 1;
      const groups = w.changes.map(c => ({ title: many ? `Build ${c.build}` : "What's new", items: c.items }));
      const lines = w.changes.reduce((n, c) => n + c.items.length + (many ? 1 : 0), 0);
      return show({ kind: 'changes', kicker: 'Updated', title: `You're on build ${w.to}`,
        sub: many ? `Here's everything since build ${w.from}.` : `Here's what changed since build ${w.from}.`, groups, go: 'GOT IT' },
      Math.min(560, 236 + lines * 24), 'changes');
    },
    // (2026-12-16) any yes / no question in the same look (Add to Steam): { kicker, title, sub, notes[], go, no } -> true / false
    choose(v) {
      const notes = Array.isArray(v.notes) ? v.notes : [];
      return new Promise(resolve => {
        if (waiting) { const f = waiting; waiting = null; f('no'); }   // (one question at a time: an older one is a no)
        waiting = a => resolve(a === 'go');
        show({ kind: 'offer', kicker: v.kicker || '', title: v.title || '', sub: v.sub || '', notes, go: v.go || 'YES', no: v.no || 'NO' },
          notes.length ? 330 : 236, 'app').catch(() => resolve(false));
      }).then(yes => { close('app'); return yes; });
    },
    // (who: 'app' for the app's own messages, e.g. Add to Steam's, with their own kicker)
    info(kind, title, text, who = 'update', kicker = '') {
      return show({ kind: kind === 'warn' ? 'warn' : 'info', kicker: kicker || (kind === 'warn' ? 'Update' : 'Up to date'), title, sub: text || '', no: 'OK' }, 196, who);
    },
    close
  };
}

module.exports = { createUpdateWindow, noteLines };
