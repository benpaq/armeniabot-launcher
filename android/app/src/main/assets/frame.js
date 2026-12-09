// A game's page inside the library's frame in the Android app (2026-12-09, PokéRogue's Android port; Platinum's too): tells the app
// when a game is open (the app then goes full screen and keeps the screen on) and takes the phone's Back button
// (the game's B / cancel, like the touch screen's B; a page with its own window.armeniaBack() decides that itself, like
// Platinum: B in the game, the library from its saves). Only the games listed here; ArmeniaAndroid is the app's line,
// given only to pages from the bot.
(function () {
  if (window.top === window) return;
  var A = window.ArmeniaAndroid;
  if (!A) return;
  var m = /^\/(rogue|plat)\//.exec(location.pathname);
  if (!m) return;
  var id = m[1];
  function say(open) { try { A.postMessage(JSON.stringify({ cmd: 'game', args: [id, open] })); } catch (e) { /* gone */ } }
  say(true);
  window.addEventListener('pagehide', function () { say(false); });
  // Back: the game's cancel key (Backspace), the way a keyboard presses it
  function key(type) {
    var e = new KeyboardEvent(type, { key: 'Backspace', code: 'Backspace', bubbles: true, cancelable: true });
    try { Object.defineProperty(e, 'keyCode', { get: function () { return 8; } }); Object.defineProperty(e, 'which', { get: function () { return 8; } }); } catch (x) { /* fine */ }
    window.dispatchEvent(e);
  }
  A.onmessage = function (ev) {
    var d; try { d = JSON.parse(ev.data); } catch (e) { return; }
    if (d && d.event === 'back' && typeof window.armeniaBack === 'function') { try { window.armeniaBack(); } catch (e) { /* page gone */ } return; }
    if (d && d.event === 'back') { key('keydown'); setTimeout(function () { key('keyup'); }, 80); }
  };
})();
