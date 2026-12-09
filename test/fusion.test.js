'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { prepareFusion, wanted, safeGamePath, copyFrom, isGameFolder, gitBlob, ENGINE } = require('../src/native/fusionfiles');

const COMMIT = 'a'.repeat(40);
const BASE = 'https://bot.test/pif/';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'abfus-'));

// a fake GitHub + bot: every file's body is its path repeated to its size (the engine: its real size, zeros)
function fakeFetch(files, calls = [], fail = new Set()) {
  return async url => {
    calls.push(url);
    const u = new URL(url);
    let rel = decodeURIComponent(u.pathname.replace(/^\/[^/]+\/[^/]+\/[0-9a-f]{40}\//, '').replace(/^\/pif\/files\/[0-9a-f]{12}\//, ''));
    if (fail.has(rel)) return { ok: false, status: 500 };
    const e = ENGINE.find(x => x.path === rel);
    const size = e ? e.size : files[rel];
    if (size === undefined) return { ok: false, status: 404 };
    const body = Buffer.alloc(size, u.searchParams.get('s') ? 'o' : 'g');
    return { ok: true, status: 200, arrayBuffer: async () => body };
  };
}

test('fusion: manifest paths that could leave the game folder are dropped', () => {
  assert.strictEqual(safeGamePath('Graphics/Pictures/a b.png'), 'Graphics/Pictures/a b.png');
  for (const bad of ['../x', 'Data/../../x', '/etc/x', 'C:/x', 'a\\b', 'a//b', 'con.', 'a/b:c', '']) assert.strictEqual(safeGamePath(bad), null, bad);
  const w = wanted({ commit: COMMIT, files: { 'Data/x.rxdata': 3, '../evil': 4, 'Graphics/s.png': 5 }, over: { 'Graphics/s.png': 'tok' } }, BASE);
  const paths = w.list.map(f => f.path);
  assert.ok(!paths.includes('../evil'));
  assert.ok(paths.includes('Game.exe'));
  assert.match(w.list.find(f => f.path === 'Graphics/s.png').url, /^https:\/\/bot\.test\/pif\/files\/aaaaaaaaaaaa\/Graphics\/s\.png\?s=tok$/);
  assert.throws(() => wanted({ commit: 'nope', files: {} }, BASE));
});

test('fusion: downloads what is missing, then nothing; a newer bot sprite replaces the old one, and goes back', async () => {
  const dir = tmp();
  const files = { 'Data/a.rxdata': 10, 'Graphics/b.png': 20, 'Audio/c.ogg': 30 };
  const calls = [];
  const seen = [];
  const r = await prepareFusion({ manifest: { commit: COMMIT, files, over: {} }, base: BASE, fetch: fakeFetch(files, calls), dir, progress: p => seen.push(p), log: {} });
  assert.strictEqual(r.fetched, 3 + ENGINE.length);
  assert.strictEqual(fs.statSync(path.join(dir, 'Audio', 'c.ogg')).size, 30);
  assert.ok(seen.length && seen.at(-1).done === seen.at(-1).total);
  calls.length = 0;
  const again = await prepareFusion({ manifest: { commit: COMMIT, files, over: {} }, base: BASE, fetch: fakeFetch(files, calls), dir, log: {} });
  assert.strictEqual(again.fetched, 0);
  assert.strictEqual(calls.length, 0);
  // the bot has a newer sprite of the same size: fetched from the bot
  await prepareFusion({ manifest: { commit: COMMIT, files, over: { 'Graphics/b.png': 't1' } }, base: BASE, fetch: fakeFetch(files, calls), dir, log: {} });
  assert.deepStrictEqual(calls.map(u => new URL(u).host), ['bot.test']);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'Graphics', 'b.png'), 'utf8')[0], 'o');
  // the bot drops it: the game's own one comes back
  calls.length = 0;
  await prepareFusion({ manifest: { commit: COMMIT, files, over: {} }, base: BASE, fetch: fakeFetch(files, calls), dir, log: {} });
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'Graphics', 'b.png'), 'utf8')[0], 'g');
});

test('fusion: copies from the player\'s own game folder, says so when a download fails or the drive is full', async () => {
  const own = tmp();
  fs.mkdirSync(path.join(own, 'Data')); fs.mkdirSync(path.join(own, 'Graphics'));
  fs.writeFileSync(path.join(own, 'Game.ini'), '[Game]');
  fs.writeFileSync(path.join(own, 'Data', 'a.rxdata'), Buffer.alloc(10));
  fs.writeFileSync(path.join(own, 'Graphics', 'b.png'), Buffer.alloc(19));   // (another version: not taken)
  assert.ok(isGameFolder(own));
  assert.ok(!isGameFolder(tmp()));
  const files = { 'Data/a.rxdata': 10, 'Graphics/b.png': 20 };
  const calls = [];
  const dir = tmp();
  const r = await prepareFusion({ manifest: { commit: COMMIT, files }, base: BASE, fetch: fakeFetch(files, calls), dir, copyFolder: own, log: {} });
  assert.ok(r.notes.some(n => /copied 1 files/.test(n)));
  assert.ok(!calls.some(u => u.includes('a.rxdata')));
  assert.ok(calls.some(u => u.includes('b.png')));
  await assert.rejects(prepareFusion({ manifest: { commit: COMMIT, files: { 'x.dat': 5 } }, base: BASE, fetch: fakeFetch({ 'x.dat': 5 }), dir: tmp(), log: {}, freeSpace: async () => 1000 }), /needs .* GB more/);
  assert.strictEqual(typeof copyFrom, 'function');
  assert.strictEqual(gitBlob(Buffer.from('hi\n')), '45b983be36b73c0788dc9cbcb76cbb80fc7bb057');
});

test('fusion: the engine\'s mkxp.json is plain ASCII (the engine crashes on a text encoding it guesses wrong)', () => {
  const { asciiJson } = require('../src/native/fusion');
  const t = asciiJson({ windowTitle: 'Pokémon Infinite Fusion', n: 1 });
  assert.ok(!/[^\x00-\x7f]/.test(t));
  assert.strictEqual(JSON.parse(t).windowTitle, 'Pokémon Infinite Fusion');
});
