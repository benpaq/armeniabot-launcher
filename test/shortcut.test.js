'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { tidyDesktop, NAME } = require('../src/shortcut');

function rig() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lnk-'));
  const dir = path.join(root, 'data'), desktop = path.join(root, 'Desktop'), exe = path.join(root, 'app', 'armeniabot Activities.exe');
  fs.mkdirSync(desktop, { recursive: true });
  const lnk = path.join(desktop, NAME);
  const put = () => fs.writeFileSync(lnk, 'x');
  return { dir, desktop, exe, lnk, put, other: path.join(desktop, 'Other.lnk') };
}
const readLink = r => () => ({ target: r.exe });

test('after an update with the setting off, only the app\'s own shortcut goes', () => {
  const r = rig(); r.put(); fs.writeFileSync(r.other, 'y');
  const out = tidyDesktop({ dir: r.dir, desktop: r.desktop, exe: r.exe, build: 15, keep: false, readLink: readLink(r) });
  assert.strictEqual(out.removed, true);
  assert.ok(!fs.existsSync(r.lnk)); assert.ok(fs.existsSync(r.other));
});

test('a start without an update never deletes (a shortcut made by hand stays)', () => {
  const r = rig();
  tidyDesktop({ dir: r.dir, desktop: r.desktop, exe: r.exe, build: 15, keep: false, readLink: readLink(r) });
  r.put();
  const out = tidyDesktop({ dir: r.dir, desktop: r.desktop, exe: r.exe, build: 15, keep: false, readLink: readLink(r) });
  assert.strictEqual(out.removed, false); assert.ok(fs.existsSync(r.lnk));
  const next = tidyDesktop({ dir: r.dir, desktop: r.desktop, exe: r.exe, build: 16, keep: false, readLink: readLink(r) });
  assert.strictEqual(next.removed, true);
});

test('setting on, another target, or a dev build: kept', () => {
  const r = rig(); r.put();
  assert.strictEqual(tidyDesktop({ dir: r.dir, desktop: r.desktop, exe: r.exe, build: 15, keep: true, readLink: readLink(r) }).removed, false);
  assert.strictEqual(tidyDesktop({ dir: r.dir, desktop: r.desktop, exe: r.exe, build: 16, keep: false, readLink: () => ({ target: 'C:\\elsewhere.exe' }) }).removed, false);
  assert.strictEqual(tidyDesktop({ dir: r.dir, desktop: r.desktop, exe: r.exe, build: 0, keep: false, readLink: readLink(r) }).removed, false);
  assert.ok(fs.existsSync(r.lnk));
});
