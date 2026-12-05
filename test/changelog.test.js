'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { whatsNew, changesBetween } = require('../src/changelog');
const log = require('../src/changelog.json');

test('changelog.json: every entry has words', () => {
  for (const [n, items] of Object.entries(log.builds)) {
    assert.ok(/^\d+$/.test(n), n);
    assert.ok(Array.isArray(items) && items.length && items.every(x => typeof x === 'string' && x.length > 5), n);
  }
});

test('what is new: once, only after an update, every build in between', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abchg-'));
  assert.strictEqual(whatsNew({ dir, build: 13, log }), null, 'a brand-new install shows nothing');
  assert.strictEqual(whatsNew({ dir, build: 13, log }), null, 'the same build again: nothing');
  const w = whatsNew({ dir, build: 15, log: { builds: { ...log.builds, 14: ['Fourteen'], 15: ['Fifteen'] } } });
  assert.deepStrictEqual(w.changes.map(c => c.build), [15, 14]);
  assert.strictEqual(w.from, 13);
  assert.strictEqual(whatsNew({ dir, build: 0, log }), null, 'a build made by hand');
});

test('an app from before seen-build.json (build 12 or older) gets build 13\'s news', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abchg-'));
  fs.writeFileSync(path.join(dir, 'window.json'), '{}');
  const w = whatsNew({ dir, build: 13, log });
  assert.deepStrictEqual(w.changes.map(c => c.build), [13]);
  assert.deepStrictEqual(changesBetween(log, 7, 10).map(c => c.build), [10, 8]);
});
