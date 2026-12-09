// window.armeniaNative for the bot's library page (play.armeniabot.com) inside the Android app: the same thing the PC
// app's preload.js gives it, so the page knows which games are ready here. Talks to the app through ArmeniaAndroid
// (a web message listener the app only gives pages from the bot). MainActivity fills in the info below.
(function () {
  if (window.top !== window || window.armeniaNative) return;
  var A = window.ArmeniaAndroid;
  if (!A) return;
  var info = __INFO__;
  var games = info.games || {}, settings = info.settings || {};
  var listeners = [], waits = {}, n = 0;
  function fire() { for (var i = 0; i < listeners.length; i++) { try { listeners[i](); } catch (e) { /* the page's own */ } } }
  function copy(o) { return JSON.parse(JSON.stringify(o)); }
  A.onmessage = function (ev) {
    var m; try { m = JSON.parse(ev.data); } catch (e) { return; }
    if (m.id && waits[m.id]) { var w = waits[m.id]; delete waits[m.id]; w(m.result === undefined ? null : m.result); return; }
    if (m.event === 'games') { games = m.games || {}; fire(); }
    else if (m.event === 'settings') { settings = m.settings || {}; fire(); }
  };
  function call(cmd, args) {
    return new Promise(function (res) { var id = 'c' + (++n); waits[id] = res; A.postMessage(JSON.stringify({ id: id, cmd: cmd, args: args || [] })); });
  }
  A.postMessage(JSON.stringify({ cmd: 'hello' }));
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
    // { showUnported, dailyReminder, dailyReminderTime ("18:00") }
    settings: Object.freeze({
      get: function () { return copy(settings); },
      set: function (k, v) { return call('set', [String(k), v]).then(function (all) { if (all) { settings = all; fire(); } return all; }); }
    })
  });
})();
