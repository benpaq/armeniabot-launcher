'use strict';
// The app's icon in the taskbar's corner (the tray by the clock), like Steam's (build 21, benpaq 2026-12-07: "a setting
// to keep the launcher in the taskbar and give it the same options as something like Steam has"). Only while the
// setting trayOnClose is on: closing the library's window then leaves the app running here.
// Right-click: the games played lately (with their covers), friends online (2026-12-15: who has the library open and
// what they're playing, as the library last said), then Library, Downloads, ROMs folder, Settings, Check for updates,
// and Exit. A click on the icon opens the library.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// The menu, as Electron's Menu.buildFromTemplate takes it (kept apart so a test can read it)
const amp = t => String(t).replace(/&/g, '&&');
const FRIENDS_SHOWN = 8;
function menuTemplate({ recent, friends = [], iconOf = () => undefined, running = () => false, act }) {
  const t = [];
  for (const r of recent) {
    t.push({ label: amp(r.title || r.id), icon: iconOf(r), click: () => act('play', r.id),
      sublabel: running(r.id) ? 'Playing' : undefined });
  }
  if (t.length) t.push({ type: 'separator' });
  if (friends.length) {
    const sub = friends.slice(0, FRIENDS_SHOWN).map(f => ({ label: amp(`${f.name}: ${f.game ? `playing ${f.gameTitle || f.game}` : 'in the library'}`), click: () => act('friends') }));
    if (friends.length > FRIENDS_SHOWN) sub.push({ label: `and ${friends.length - FRIENDS_SHOWN} more`, click: () => act('friends') });
    t.push({ label: `Friends online (${friends.length})`, submenu: sub });
    t.push({ type: 'separator' });
  }
  t.push({ label: 'Library', click: () => act('library') });
  t.push({ label: 'Downloads', click: () => act('downloads') });
  t.push({ label: 'ROMs folder', click: () => act('roms') });
  t.push({ type: 'separator' });
  t.push({ label: 'Settings', click: () => act('settings') });
  t.push({ label: 'Check for updates', click: () => act('update') });
  t.push({ type: 'separator' });
  t.push({ label: 'Exit armeniabot Activities', click: () => act('quit') });
  return t;
}

// A game's cover as a small square menu icon: 16 px, with a 32 px copy for screens at 200%. Covers can be any picture
// the browser shows (WebP, GIF...), which Electron's own decoder can't read; those go through a hidden page's canvas.
function createIcons({ nativeImage, net, BrowserWindow, dir, onReady }) {
  const cache = new Map();          // url -> nativeImage | null (no picture) | 'busy'
  const file = url => path.join(dir, crypto.createHash('sha1').update(url).digest('hex').slice(0, 16) + '.png');
  const square = img => {
    const { width: w, height: h } = img.getSize();
    if (!w || !h) return null;
    const s = Math.min(w, h);
    return img.crop({ x: Math.floor((w - s) / 2), y: Math.floor((h - s) / 2), width: s, height: s });
  };
  const sized = png => {
    const big = nativeImage.createFromBuffer(png);
    if (big.isEmpty()) return null;
    const small = big.resize({ width: 16, height: 16, quality: 'best' });
    small.addRepresentation({ scaleFactor: 2, buffer: big.resize({ width: 32, height: 32, quality: 'best' }).toPNG() });
    return small;
  };
  let page = null;
  const viaPage = async (bytes, type) => {
    if (!page || page.isDestroyed()) {
      page = new BrowserWindow({ show: false, width: 64, height: 64, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: true } });
      await page.loadURL('about:blank');
    }
    const src = `data:${/^image\/[a-z0-9.+-]+$/i.test(type) ? type : 'image/png'};base64,${bytes.toString('base64')}`;
    const out = await page.webContents.executeJavaScript(`new Promise(ok => { const i = new Image(); i.onload = () => {
      const s = Math.min(i.naturalWidth, i.naturalHeight), c = document.createElement('canvas'); c.width = c.height = 64;
      c.getContext('2d').drawImage(i, (i.naturalWidth - s) / 2, (i.naturalHeight - s) / 2, s, s, 0, 0, 64, 64);
      ok(c.toDataURL('image/png')); }; i.onerror = () => ok(''); i.src = ${JSON.stringify(src)}; })`);
    return out ? nativeImage.createFromDataURL(out).toPNG() : null;
  };
  async function load(url) {
    try {
      const f = file(url);
      if (fs.existsSync(f)) return sized(fs.readFileSync(f));
      const r = await net.fetch(url);
      if (!r.ok) return null;
      const bytes = Buffer.from(await r.arrayBuffer());
      let png = null;
      const direct = nativeImage.createFromBuffer(bytes);
      if (!direct.isEmpty()) { const sq = square(direct); png = sq ? sq.resize({ width: 64, height: 64, quality: 'best' }).toPNG() : null; }
      else png = await viaPage(bytes, r.headers.get('content-type') || '');
      if (!png) return null;
      try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(f, png); } catch { /* next time again */ }
      return sized(png);
    } catch { return null; }
  }
  return {
    // the icon now (undefined until it's loaded; onReady() once it is)
    get(url) {
      if (!url) return undefined;
      const c = cache.get(url);
      if (c === 'busy') return undefined;
      if (c !== undefined) return c || undefined;
      cache.set(url, 'busy');
      load(url).then(img => {
        cache.set(url, img || null);
        // (no internet yet when the app started: asked again in a while, not never)
        if (!img) { const t = setTimeout(() => { if (cache.get(url) === null) cache.delete(url); }, 10 * 60 * 1000); if (t.unref) t.unref(); }
        if (page && ![...cache.values()].includes('busy')) { try { page.destroy(); } catch { /* gone */ } page = null; }
        if (img) onReady();
      });
      return undefined;
    }
  };
}

// friends: what the library page last said ({ id, name, game, gameTitle }; native:friends), cleaned
function cleanFriends(list) {
  const out = [];
  for (const f of Array.isArray(list) ? list : []) {
    if (!f || typeof f.name !== 'string' || !f.name.trim()) continue;
    out.push({ name: f.name.trim().slice(0, 40), game: typeof f.game === 'string' ? f.game.slice(0, 40) : '',
      gameTitle: typeof f.gameTitle === 'string' ? f.gameTitle.slice(0, 80) : '' });
    if (out.length >= 50) break;
  }
  return out;
}

function createTray({ Tray, Menu, nativeImage, net, BrowserWindow, iconPath, dir, recent, running, act, platform = process.platform }) {
  let tray = null, friends = [], friendsKey = '';
  const icons = createIcons({ nativeImage, net, BrowserWindow, dir: path.join(dir, 'tray-icons'), onReady: () => draw() });
  function draw() {
    if (!tray || tray.isDestroyed()) return;
    tray.setContextMenu(Menu.buildFromTemplate(menuTemplate({ recent: recent.all(), friends, iconOf: r => icons.get(r.image), running, act })));
    tray.setToolTip(friends.length ? `armeniabot Activities: ${friends.length} friend${friends.length === 1 ? '' : 's'} online` : 'armeniabot Activities');
  }
  return {
    on: () => !!(tray && !tray.isDestroyed()),
    set(on) {
      if (on && !(tray && !tray.isDestroyed())) {
        let img = nativeImage.createFromPath(iconPath);
        if (platform !== 'win32') img = img.resize({ width: 22, height: 22, quality: 'best' });   // (the .ico picks its own size on Windows)
        tray = new Tray(img);
        tray.setToolTip('armeniabot Activities');
        tray.on('click', () => act('library'));
        tray.on('double-click', () => act('library'));
        draw();
      } else if (!on && tray) {
        if (!tray.isDestroyed()) tray.destroy();
        tray = null;
      }
    },
    draw,
    // who's online (the library page tells the app on every update); redrawn only when it changed
    friends(list) {
      const next = cleanFriends(list);
      const key = JSON.stringify(next);
      if (key === friendsKey) return;
      friendsKey = key;
      friends = next;
      draw();
    },
    // a note by the tray icon (Windows: a notification), the first time the window closes into it
    tell(title, content) {
      if (!tray || tray.isDestroyed() || typeof tray.displayBalloon !== 'function') return;
      try { tray.displayBalloon({ title, content, iconType: 'none', noSound: true }); } catch { /* not on this system */ }
    },
    destroy() { if (tray && !tray.isDestroyed()) tray.destroy(); tray = null; }
  };
}

module.exports = { createTray, menuTemplate, cleanFriends };
