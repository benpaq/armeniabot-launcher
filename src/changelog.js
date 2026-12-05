'use strict';
// "What's new" after an update (benpaq 2026-12-05: "add a changelog after update"). The app keeps the last build it
// opened as in %APPDATA%\armeniabot Activities\seen-build.json; when it opens as a newer build, it shows what every
// build in between brought (changelog.json), once. A first install shows nothing (there's no "before" yet).
const fs = require('fs');
const path = require('path');

// the entries newer than `from`, up to `to`, newest first: [{ build, items }]
function changesBetween(log, from, to, max = 6) {
  const builds = (log && log.builds) || {};
  return Object.keys(builds).map(Number).filter(n => n > from && n <= to).sort((a, b) => b - a).slice(0, max)
    .map(n => ({ build: n, items: (builds[n] || []).filter(x => typeof x === 'string' && x.trim()) }))
    .filter(e => e.items.length);
}

// what to show now, or null; remembers this build either way. build 0 (a build made by hand) never shows.
function whatsNew({ dir, build, log }) {
  if (!build) return null;
  const file = path.join(dir, 'seen-build.json');
  let seen = 0;
  try { seen = Number(JSON.parse(fs.readFileSync(file, 'utf8')).build) || 0; } catch { seen = 0; }
  if (seen === build) return null;
  try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file, JSON.stringify({ build, at: new Date().toISOString() })); } catch { /* shown again next time */ }
  // nothing seen yet: an app from before this file (build 12 or older) is an update; a brand-new install isn't
  if (!seen) {
    const older = fs.existsSync(path.join(dir, 'window.json')) || fs.existsSync(path.join(dir, 'settings.json'));
    if (!older) return null;
    seen = Math.min(build - 1, 12);
  }
  if (seen > build) return null;          // (went back to an older build)
  const changes = changesBetween(log, seen, build);
  return changes.length ? { from: seen, to: build, changes } : null;
}

module.exports = { whatsNew, changesBetween };
