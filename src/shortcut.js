'use strict';
// The desktop shortcut after an update (build 15; benpaq 2026-12-05: "even with the setting disabled it's still making a
// desktop shortcut every update"). The installer is told /MERGETASKS=!desktopicon and, from build 15, deletes the shortcut
// itself when that task is off; this is the app's own check as well, for any shortcut that still turns up: the first time a
// new build starts with "Desktop shortcut on updates" off, the app's OWN shortcut (the one the installer makes: this name,
// pointing at this exe) goes. Nothing else on the desktop is touched, and a start without an update never deletes anything.
const fs = require('fs');
const path = require('path');

const NAME = 'armeniabot Activities.lnk';

// { removed, why } ; readLink(file) -> { target } (Electron's shell.readShortcutLink, Windows only)
function tidyDesktop({ dir, desktop, exe, build, keep, readLink, log = () => {} }) {
  const stamp = path.join(dir, 'shortcut-build.json');
  let last = null;
  try { last = Number(JSON.parse(fs.readFileSync(stamp, 'utf8')).build) || 0; } catch { /* first start of build 15+ */ }
  const write = () => { try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(stamp, JSON.stringify({ build })); } catch { /* next time */ } };
  if (!build) return { removed: false, why: 'dev build' };
  if (last === build) return { removed: false, why: 'no update since the last start' };
  write();
  if (keep) return { removed: false, why: 'setting on' };
  const file = path.join(desktop, NAME);
  if (!fs.existsSync(file)) return { removed: false, why: 'no shortcut' };
  let target = '';
  try { target = String((readLink(file) || {}).target || ''); } catch (err) { return { removed: false, why: `could not read it: ${err.message}` }; }
  if (path.resolve(target).toLowerCase() !== path.resolve(exe).toLowerCase()) return { removed: false, why: `points elsewhere (${target})` };
  try { fs.unlinkSync(file); } catch (err) { return { removed: false, why: `could not delete it: ${err.message}` }; }
  log(`removed ${file} after the update to build ${build} (desktop shortcut setting off)`);
  return { removed: true, why: 'setting off' };
}

module.exports = { tidyDesktop, NAME };
