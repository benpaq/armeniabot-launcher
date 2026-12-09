'use strict';
// app.log in %APPDATA%\armeniabot Activities: what the library window did (loads, failures, a stuck or crashed page,
// the graphics process going away, the app being busy), so a blank window can be explained afterwards (build 22;
// benpaq 2026-12-08: "sometimes the launcher loads up with nothing and games don't load at all").
const fs = require('fs');
const path = require('path');

function createAppLog(dir, { max = 512 * 1024, now = () => new Date() } = {}) {
  const file = path.join(dir, 'app.log');
  function write(...a) {
    try {
      if (fs.existsSync(file) && fs.statSync(file).size > max) fs.renameSync(file, file + '.old');
      fs.appendFileSync(file, `${now().toISOString()} ${a.map(x => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')}\n`);
    } catch { /* fine */ }
  }
  return { write, file };
}

// The library window's own guard. Calls back:
//   stuck(why)   the page didn't get as far as showing anything in time, or stopped answering
// Events in: start (a navigation of the window's page began), shown (the page's document is up: dom-ready),
// hung / answered (Electron's unresponsive / responsive). Times in ms.
function createWatch({ loadLimit = 30000, hangLimit = 12000, stuck, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let load = null, hang = null;
  const stop = t => { if (t) clearTimer(t); return null; };
  return {
    start() { load = stop(load); load = setTimer(() => { load = null; stuck('The library took too long to load.'); }, loadLimit); },
    shown() { load = stop(load); },
    hung() { if (!hang) hang = setTimer(() => { hang = null; stuck('The library stopped answering.'); }, hangLimit); },
    answered() { hang = stop(hang); },
    clear() { load = stop(load); hang = stop(hang); },
    pending: () => ({ load: !!load, hang: !!hang })
  };
}

module.exports = { createAppLog, createWatch };
