'use strict';
// The page is the bot's own library (play.armeniabot.com). This tells it that it is inside the PC app, which
// games are ready here and installed, and gives it the few things only the app can do (install, uninstall,
// the ROMs folder). Nothing else of the computer is reachable from the page.
const { contextBridge, ipcRenderer } = require('electron');

const info = ipcRenderer.sendSync('native:info');   // { app, version, build, server, games, romFolder }

// (2026-12-16, the Steam Deck build) Big Picture, the library's controller view (web/bigpic.js on the bot), is where
// the app starts on a Steam Deck: the first time on a Deck, and always in Steam's Gaming Mode. The library opens it
// by itself when this is '1' (main.js bigSetup), the same as when it was left on.
if (info && info.steamDeck && info.steamDeck.bigPicture && location.origin === info.server) {
  try {
    const k = 'armeniamon:bigPicture';
    if (info.steamDeck.always || localStorage.getItem(k) === null) localStorage.setItem(k, '1');
  } catch { /* no storage */ }
}
// (Gaming Mode) a text box picked by the controller or the touch screen: Steam's on-screen keyboard, also on
// Discord's sign-in page (main.js native:keyboard)
if (info && info.steamDeck && info.steamDeck.gamingMode) {
  const TYPING = /^(text|search|email|password|url|tel|number)$/i;
  addEventListener('focusin', e => {
    const t = e.target;
    if (!e.isTrusted || !t) return;
    if ((t.tagName === 'INPUT' && TYPING.test(t.type || 'text')) || t.tagName === 'TEXTAREA' || t.isContentEditable) ipcRenderer.send('native:keyboard');
  }, true);
}

if (info && location.origin === info.server) {
  let games = info.games || {};                       // id -> { ported, builtin, online, installed, update, busy, progress, size, error, rom }
  const listeners = new Set();
  ipcRenderer.on('native:games', (e, next) => {
    games = next || {};
    for (const fn of listeners) { try { fn(); } catch { /* the page's own */ } }
  });
  const copy = o => JSON.parse(JSON.stringify(o || { ported: false }));
  // the app's settings (settings.js) and whether the window is full screen; the page hears when either changes
  let settings = info.settings || {}, full = !!info.fullscreen;
  ipcRenderer.on('native:settings', (e, next) => { settings = next || {}; for (const fn of listeners) { try { fn(); } catch { /* the page's own */ } } });
  ipcRenderer.on('native:fullscreen', (e, on) => { full = !!on; for (const fn of listeners) { try { fn(); } catch { /* the page's own */ } } });
  const gameListeners = new Set();
  ipcRenderer.on('native:game-event', (e, ev) => {
    const copy = JSON.parse(JSON.stringify(ev || {}));
    for (const fn of gameListeners) { try { fn(copy); } catch { /* the page's own */ } }
  });
  // (build 34) Kingdom Hearts's PC version: what it says, for its page
  const khListeners = new Set();
  ipcRenderer.on('native:kh', (e, ev) => {
    for (const fn of khListeners) { try { fn(ev); } catch { /* the page's own */ } }
  });
  // (build 21) the tray menu's asks: { cmd: 'play', id } | { cmd: 'settings' }; kept until the page listens
  const cmdQueue = info.command ? [info.command] : [];
  let cmdListener = null;
  const cmdGive = () => { while (cmdListener && cmdQueue.length) { const c = cmdQueue.shift(); try { cmdListener(JSON.parse(JSON.stringify(c))); } catch { /* the page's own */ } } };
  ipcRenderer.on('native:command', (e, c) => { if (c && typeof c === 'object') { cmdQueue.push(c); cmdGive(); } });
  contextBridge.exposeInMainWorld('armeniaNative', {
    app: 'armeniabot Activities',
    version: info.version,
    build: info.build,
    platform: process.platform,
    // (2026-12-16) the Steam Deck build: { deck, gamingMode, model, bigPicture, always } on Linux, else null (deck.js)
    steamDeck: info.steamDeck ? JSON.parse(JSON.stringify(info.steamDeck)) : null,
    // (2026-12-16) Linux with Steam: Add to Steam now (steam.js; the app asks first in its own small window)
    addToSteam: () => ipcRenderer.invoke('native:steam'),
    // a game is ready in the app (ported); every other game says "Not available yet"
    has: id => !!(games[String(id)] && games[String(id)].ported),
    // { ported, builtin, online, installed, update, busy, progress (0..1), size (bytes), error, rom, native }
    state: id => copy(games[String(id)]),
    install: id => ipcRenderer.invoke('native:install', String(id)),
    uninstall: id => ipcRenderer.invoke('native:uninstall', String(id)),
    // called when any game's state changes (an install's progress, a new list of ready games)
    onChange: fn => { if (typeof fn === 'function') listeners.add(fn); },
    // the player's own ROMs, in Documents\armeniabot Activities\ROMs (never uploaded)
    roms: {
      folder: info.romFolder,
      list: () => ipcRenderer.invoke('native:roms', 'list'),
      read: name => ipcRenderer.invoke('native:roms', 'read', String(name)),
      open: () => ipcRenderer.invoke('native:roms', 'open'),
      // the PC's own file picker, starting in the ROMs folder: { name, data } or null (accept: the game's ".nds,.zip" list)
      pick: accept => ipcRenderer.invoke('native:roms', 'pick', String(accept || ''))
    },
    openExternal: url => ipcRenderer.send('native:open', String(url || '')),
    // (2026-12-16) Armiinia Home's Theater: this app shows YouTube / Twitch to the players inside Discord (projector.js).
    // start(url of the bot's projector.html#...), sync({ want, paused }) every half second, stop()
    projector: {
      start: url => ipcRenderer.send('native:projector', 'start', String(url || '')),
      sync: s => ipcRenderer.send('native:projector', 'sync', { want: s && s.want != null ? Number(s.want) : null, paused: !!(s && s.paused) }),
      stop: () => ipcRenderer.send('native:projector', 'stop')
    },
    // (build 52) Armiinia Home's Theater puts YouTube / Twitch ON THE WALL: the page records its own player box (Element
    // Capture) for the 3D screen. This says "the next screen recording I ask for is of this page itself": the app answers
    // it with this window, no picker (screenshare.js). The recording stays in the page.
    selfCapture: () => ipcRenderer.send('native:selfcap'),
    checkForUpdates: () => ipcRenderer.invoke('native:update'),
    // { showUnported, desktopShortcut } (build 8), richPresence (build 9)
    settings: {
      get: () => JSON.parse(JSON.stringify(settings)),
      set: (key, value) => ipcRenderer.invoke('native:settings', String(key), value).then(all => { if (all) settings = all; return all; })
    },
    // Discord rich presence (build 9): what's open now, { id, title, details, state, image, icon } or null; the app
    // shows it only while the richPresence setting is on
    presence: g => ipcRenderer.send('native:presence', g && typeof g === 'object' ? JSON.parse(JSON.stringify(g)) : null),
    // { on, ready, connected, user, error, tries } (build 11)
    presenceStatus: () => ipcRenderer.invoke('native:presence-status'),
    // native ports (build 17, native/host.js): a game that runs as a Windows program of its own (state(id).native).
    // launch(id, { ticket, channel }) -> { ok } | { error }; on(fn) hears { type: state|ach|status|pile|library|close|
    // ended|crash, game, ... }; front(id) brings its window forward; write(id, 'coop_pileback', text) after Poképile;
    // toast(id, kind, title, text) a pop-up in its window; log(id) shows its log file in Explorer
    game: {
      launch: (id, o) => ipcRenderer.invoke('native:game', 'launch', String(id), { ticket: String((o && o.ticket) || ''), channel: String((o && o.channel) || '') }),
      running: id => ipcRenderer.invoke('native:game', 'running', String(id)),
      front: id => ipcRenderer.invoke('native:game', 'front', String(id)),
      write: (id, name, text) => ipcRenderer.invoke('native:game', 'write', String(id), String(name), String(text)),
      toast: (id, kind, title, text) => ipcRenderer.invoke('native:game', 'toast', String(id), String(kind || ''), String(title || ''), String(text || '')),
      log: id => ipcRenderer.invoke('native:game', 'log', String(id)),
      on: fn => { if (typeof fn === 'function') gameListeners.add(fn); }
    },
    // Kingdom Hearts 358/2 Days's PC version (build 34, native/kh.js), for its page in the library's frame
    // (parent.armeniaNative.kh): available() whether it plays here; has(sha) its cartridge laid out already;
    // rom(sha, size, part(at, len) -> Uint8Array) lays it out; start(env, { settings }) starts the game (settings: the
    // port's settings.ini from the bot); net(bytes) a datagram from
    // the room; mission(n) the room's next one; stop(); log() shows its log file; on(fn) hears { t: 'out', data } (a
    // datagram for the room), log, line, game-pilot { state }, game-mend { r, n }, ended { why, code }
    kh: {
      available: () => ipcRenderer.invoke('native:kh', 'available'),
      has: sha => ipcRenderer.invoke('native:kh', 'has', String(sha)),
      rom: async (sha, size, part) => {
        const PART = 8 * 1024 * 1024;
        const r = await ipcRenderer.invoke('native:kh', 'rom-begin', String(sha), Number(size));
        if (!r || r.error) return r;
        for (let at = 0; at < size; at += PART) {
          const bytes = await part(at, Math.min(PART, size - at));
          const p = await ipcRenderer.invoke('native:kh', 'rom-part', at, new Uint8Array(bytes));
          if (!p || p.error) return p;
        }
        return ipcRenderer.invoke('native:kh', 'rom-end');
      },
      start: (env, extra) => ipcRenderer.invoke('native:kh', 'start', JSON.parse(JSON.stringify(env || {})), JSON.parse(JSON.stringify(extra || {}))),
      net: bytes => ipcRenderer.send('native:kh-net', new Uint8Array(bytes)),
      mission: n => ipcRenderer.send('native:kh-mission', Number(n) | 0),
      stop: () => ipcRenderer.invoke('native:kh', 'stop'),
      log: () => ipcRenderer.invoke('native:kh', 'log'),
      on: fn => { if (typeof fn === 'function') { khListeners.clear(); khListeners.add(fn); } },   // (one KH page at a time: a reloaded page's takes over)
      off: fn => khListeners.delete(fn)
    },
    // (2026-12-15) who's online, for the tray menu: [{ id, name, game, gameTitle }]
    friends: list => ipcRenderer.send('native:friends', Array.isArray(list) ? JSON.parse(JSON.stringify(list.slice(0, 50))) : []),
    // the tray menu (build 21, setting trayOnClose): fn({ cmd: 'play', id }) opens that game, fn({ cmd: 'settings' })
    // the SETTINGS box, fn({ cmd: 'friends' }) the friends panel, fn({ cmd: 'downloads' }) DOWNLOADS (2026-12-15);
    // asks made before the page was ready come once it listens
    onCommand: fn => { if (typeof fn === 'function') { cmdListener = fn; cmdGive(); } },
    // the window's full screen (F11 / Alt+Enter do the same): isOn(), toggle(on?) (build 8)
    fullscreen: {
      isOn: () => full,
      toggle: on => ipcRenderer.invoke('native:fullscreen', typeof on === 'boolean' ? on : undefined)
    }
  });
}
