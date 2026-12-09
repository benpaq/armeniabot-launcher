'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { createAppLog, createWatch } = require('../src/applog');

function fakeTimers() {
  let n = 0; const on = new Map();
  return { setTimer: (fn, ms) => { const id = ++n; on.set(id, { fn, ms }); return id; }, clearTimer: id => on.delete(id),
    fire() { const all = [...on.entries()]; on.clear(); for (const [, t] of all) t.fn(); }, count: () => on.size };
}

test('a page that never shows anything is reported once; one that does is not', () => {
  const t = fakeTimers(), got = [];
  const w = createWatch({ stuck: why => got.push(why), ...t });
  w.start(); w.shown(); t.fire();
  assert.deepStrictEqual(got, []);
  w.start(); t.fire();
  assert.deepStrictEqual(got, ['The library took too long to load.']);
});

test('not answering for too long is reported; answering again in time is not', () => {
  const t = fakeTimers(), got = [];
  const w = createWatch({ stuck: why => got.push(why), ...t });
  w.hung(); w.hung(); assert.strictEqual(t.count(), 1);
  w.answered(); t.fire(); assert.deepStrictEqual(got, []);
  w.hung(); t.fire(); assert.deepStrictEqual(got, ['The library stopped answering.']);
});

test('app.log is written and kept small', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alog-'));
  const log = createAppLog(dir, { max: 200 });
  for (let i = 0; i < 20; i++) log.write('[window] loading', { i });
  assert.ok(fs.existsSync(path.join(dir, 'app.log')));
  assert.ok(fs.existsSync(path.join(dir, 'app.log.old')));
  assert.ok(fs.statSync(path.join(dir, 'app.log')).size < 400);
});
