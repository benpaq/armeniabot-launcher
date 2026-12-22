// window.armeniaNative for the bot's library page (play.armeniabot.com) inside the Android app: the same thing the PC
// app's preload.js gives it, so the page knows which games are ready here. Talks to the app through ArmeniaAndroid
// (a web message listener the app only gives pages from the bot). MainActivity fills in the info below.
(function () {
  if (window.top !== window || window.armeniaNative) return;
  var A = window.ArmeniaAndroid;
  if (!A) return;
  var info = __INFO__;
  var games = info.games || {}, settings = info.settings || {};
  var listeners = [], gameListeners = [], waits = {}, n = 0;
  function fire() { for (var i = 0; i < listeners.length; i++) { try { listeners[i](); } catch (e) { /* the page's own */ } } }
  function copy(o) { return JSON.parse(JSON.stringify(o)); }
  A.onmessage = function (ev) {
    var m; try { m = JSON.parse(ev.data); } catch (e) { return; }
    if (m.id && waits[m.id]) { var w = waits[m.id]; delete waits[m.id]; w(m.result === undefined ? null : m.result); return; }
    if (m.event === 'games') { games = m.games || {}; fire(); }
    else if (m.event === 'settings') { settings = m.settings || {}; fire(); }
    else if (m.event === 'game' && m.ev) {
      for (var i = 0; i < gameListeners.length; i++) { try { gameListeners[i](copy(m.ev)); } catch (e) { /* the page's own */ } }
    }
  };
  function call(cmd, args) {
    return new Promise(function (res) { var id = 'c' + (++n); waits[id] = res; A.postMessage(JSON.stringify({ id: id, cmd: cmd, args: args || [] })); });
  }
  A.postMessage(JSON.stringify({ cmd: 'hello' }));
  // (2026-12-09) a game's frame gone from the library (frame.js says so too, from inside it, but a frame that's being
  // taken away may not get to): the app leaves full screen and Back is the app's own again
  var GAME_FRAME = 'iframe[src*="rogue/"], iframe[src*="plat/"]', framed = false;     // (the games in frame.js)
  function watchFrames() {
    new MutationObserver(function () {
      var now = !!document.querySelector(GAME_FRAME);
      if (framed && !now) A.postMessage(JSON.stringify({ cmd: 'game', args: ['', false] }));
      framed = now;
    }).observe(document.documentElement, { childList: true, subtree: true });
  }
  if (document.documentElement) watchFrames(); else document.addEventListener('DOMContentLoaded', watchFrames);
  // The Daily reminder asks the bot whether today's battle is finished before it shows (Reminder.java). For that the
  // app keeps the signed-in player's reminder key, which the bot puts in the library's /api/state answer.
  var lastKey = null;
  // Home screen shortcuts (Shortcuts.java) use each game's cover art from the bot (/covers/, also in /api/state) as
  // their icon, so the app is told which pictures there are.
  var lastCovers = '';
  function sendCovers(c) {
    if (!c || typeof c !== 'object') return;
    var out = {};
    for (var g in c) if (Object.prototype.hasOwnProperty.call(c, g) && typeof c[g] === 'string') out[g] = location.origin + '/covers/' + encodeURIComponent(c[g]);
    var s = JSON.stringify(out);
    if (s === lastCovers) return;
    lastCovers = s;
    A.postMessage(JSON.stringify({ cmd: 'covers', args: [out] }));
  }
  if (window.fetch) {
    var realFetch = window.fetch;
    window.fetch = function (input, init) {
      var p = realFetch.apply(this, arguments);
      try {
        var url = typeof input === 'string' ? input : (input && input.url) || '';
        if (/\/api\/state(\?|$)/.test(url)) {
          p.then(function (r) {
            if (!r || !r.ok) return;
            r.clone().json().then(function (d) {
              var k = d && d.dailyRemindKey;
              if (typeof k === 'string' && k !== lastKey) { lastKey = k; A.postMessage(JSON.stringify({ cmd: 'remindKey', args: [k] })); }
              sendCovers(d && d.covers);
            }, function () { /* not JSON */ });
          }, function () { /* the page sees its own error */ });
        }
      } catch (e) { /* never in the page's way */ }
      return p;
    };
  }
  window.armeniaNative = Object.freeze({
    app: 'armeniabot Activities',
    version: info.version,
    build: info.build,
    platform: 'android',
    has: function (id) { var g = games[String(id)]; return !!(g && g.ported); },
    state: function (id) { return copy(games[String(id)] || { ported: false }); },
    install: function () { return Promise.resolve({ error: 'Games play straight from the bot on Android.' }); },
    uninstall: function () { return Promise.resolve(null); },
    onChange: function (fn) { if (typeof fn === 'function') listeners.push(fn); },
    openExternal: function (url) { A.postMessage(JSON.stringify({ cmd: 'open', args: [String(url || '')] })); },
    checkForUpdates: function () { return call('update'); },
    // Home screen shortcuts: Android's "Add to home screen?" box for a game; a tap on it opens the app straight into
    // that game. image: the picture the library shows for it (a URL on the bot); colours { bg, color } ("#rrggbb", its
    // look.accent) letter its name when there's no picture. -> { ok } or { ok: false, error }
    addShortcut: function (id, title, image, colours) {
      var c = colours && typeof colours === 'object' ? { bg: String(colours.bg || ''), color: String(colours.color || '') } : null;
      return call('shortcut', [String(id), title ? String(title) : '', image ? String(image) : '', c]);
    },
    // the games with a shortcut on the home screen already (Android 8 and newer) -> [id]
    shortcuts: function () { return call('pinned').then(function (l) { return Array.isArray(l) ? l : []; }); },
    // native ports (2026-12-09, NativeGames.java): a game that runs on LÖVE in the app, not in this WebView
    // (state(id).native). The same calls as the PC app's: launch(id, { ticket, channel }) -> { ok } or { error };
    // on(fn) hears { type: state|ach|status|pile|library|close|ended|crash, game, ... }; front(id) brings it forward;
    // write(id, 'coop_pileback', text) after Poképile; toast(id, kind, title, text) pops up in the game
    game: Object.freeze({
      launch: function (id, o) { return call('nativeGame', ['launch', String(id), { ticket: String((o && o.ticket) || ''), channel: String((o && o.channel) || '') }]); },
      running: function (id) { return call('nativeGame', ['running', String(id)]); },
      front: function (id) { return call('nativeGame', ['front', String(id)]); },
      write: function (id, name, text) { return call('nativeGame', ['write', String(id), String(name), String(text)]); },
      toast: function (id, kind, title, text) { return call('nativeGame', ['toast', String(id), String(kind || ''), String(title || ''), String(text || '')]); },
      log: function (id) { return call('nativeGame', ['log', String(id)]); },
      on: function (fn) { if (typeof fn === 'function') gameListeners.push(fn); }
    }),
    // { showUnported, dailyReminder, dailyReminderTime ("18:00") }
    settings: Object.freeze({
      get: function () { return copy(settings); },
      set: function (k, v) { return call('set', [String(k), v]).then(function (all) { if (all) { settings = all; fire(); } return all; }); }
    })
  });
})();
