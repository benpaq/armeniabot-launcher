'use strict';
// The native layer (native/common + native/crystal) on the real LÖVE 11.5: the one the app ships (native/love/love.exe, after
// scripts/fetch-love.js) or ARMENIABOT_LOVE. A tiny windowless game (test/fixtures/love-game) in place of Crystal's
// files: its /tmp files reach the app, its save goes up to a stand-in bot, START > QUIT closes it. Skipped with no LÖVE.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { createCrystal } = require('../src/native/crystal');

const ROOT = path.join(__dirname, '..');
const LOVE = process.env.ARMENIABOT_LOVE || path.join(ROOT, 'native', 'love', process.platform === 'win32' ? 'love.exe' : 'AppRun');

test('native layer on the real LÖVE: start files in, save up, achievement out, START > QUIT', { skip: !fs.existsSync(LOVE) && 'no LÖVE here' }, async () => {
  const files = ['conf.lua', 'main.lua'].map(n => [n, fs.readFileSync(path.join(__dirname, 'fixtures', 'love-game', n))]);
  let blob = Buffer.alloc(0);
  const list = files.map(([n, b]) => { const e = [n, blob.length, blob.length + b.length]; blob = Buffer.concat([blob, b]); return e; });
  const uuid = crypto.createHash('sha256').update(blob).digest('hex').slice(0, 20);
  const gamejs = `var PACKAGES = ${JSON.stringify([{ name: 'game.data', uuid, size: blob.length, files: list }])};\n`;
  const saves = [];
  const srv = http.createServer((req, res) => {
    const p = new URL(req.url, 'http://x').pathname.replace(/^\/crystal\//, '');
    if (p === 'game.js') return res.end(gamejs);
    if (p === 'game.data') return res.end(blob);
    if (p === 'world') return res.end('seed love\n');
    if (p === 'save' && req.method === 'GET') { res.writeHead(204); return res.end(); }
    if (p === 'save') { let s = ''; req.on('data', c => (s += c)); req.on('end', () => { saves.push(s); res.end('ok'); }); return; }
    if (p === 'coop') { req.resume(); return res.end('#boot b\n#ack 0'); }
    res.writeHead(404); res.end();
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'crl-'));
  const events = [];
  let ended;
  const done = new Promise(r => (ended = r));
  const c = createCrystal({
    server: `http://127.0.0.1:${srv.address().port}`, fetch: globalThis.fetch, WebSocket: null, dataDir: data,
    shimDir: [path.join(ROOT, 'native', 'common'), path.join(ROOT, 'native', 'crystal')], runtime: () => ({ exe: LOVE, args: [] }), saveRoot: () => data,
    roms: { folder: data, list: async () => [], read: async () => Buffer.alloc(0) }, pickRom: async () => null,
    openFolder: () => {}, toRgba24: () => null, emit: e => { events.push(e); if (e.type === 'ended') ended(); },
    log: { info() {}, warn() {}, error() {} }
  });
  await c.launch({ ticket: '1234567890.99.sig' });
  await Promise.race([done, new Promise((r, j) => setTimeout(() => j(new Error('the game never ended: ' + fs.readFileSync(c.logFile, 'utf8').slice(-2000))), 45000))]);
  srv.close();
  const log = fs.readFileSync(c.logFile, 'utf8');
  assert.match(log, /seen world=seed love\n? cloud= disk=true/, log.slice(-2000));
  assert.ok(saves.length >= 1 && /^SAVE FROM LuaJIT/.test(saves[saves.length - 1]), `saves: ${JSON.stringify(saves)}\n${log.slice(-2000)}`);
  assert.deepStrictEqual((events.find(e => e.type === 'ach') || {}).ids, ['CR3']);
  assert.ok(events.some(e => e.type === 'close'));
  const end = events.find(e => e.type === 'ended');
  assert.ok(!end.error && !end.crashed, JSON.stringify(end) + '\n' + log.slice(-2000));
});

// Custom Emerald (app build 18): the creations from the bot reach the game as its /tmp/creator files
test('Custom Emerald on the real LÖVE: creations in, a note out, START > QUIT', { skip: !fs.existsSync(LOVE) && 'no LÖVE here' }, async () => {
  const files = ['conf.lua', 'main.lua'].map(n => [n, fs.readFileSync(path.join(__dirname, 'fixtures', 'love-emerald', n))]);
  let blob = Buffer.alloc(0);
  const list = files.map(([n, b]) => { const e = { filename: '/' + n, start: blob.length, end: blob.length + b.length }; blob = Buffer.concat([blob, b]); return e; });
  // (a plain love.js loader, like the bot's creator/game.js)
  const gamejs = `Module.expectedDataFileDownloads++;\n loadPackage({"package_uuid":"16d2a977-08b7-4479-bfb9-1c5898604d32","remote_package_size":${blob.length},"files":${JSON.stringify(list)}});\n\n})();\n`;
  const mon = id => ({ id, name: 'mon ' + id, files: { front: 'pic:front' }, evos: [] });
  const mons = [mon(1), mon(2), mon(3), mon(4), mon(5), mon(6), mon(7), mon(8), mon(9), mon(10)];
  for (const s of [0, 3, 6]) { mons[s].evos = [{ to: mons[s + 1].id }]; mons[s + 1].evos = [{ to: mons[s + 2].id }]; }
  const bundle = { owner: 'x', wipe: 2, mons, assign: { starters: [1, 4, 7], story: { birch: 10 } }, art: {} };
  const srv = http.createServer((req, res) => {
    const p = new URL(req.url, 'http://x').pathname.replace(/^\/creator\//, '');
    if (p === 'game.js') return res.end(gamejs);
    if (p === 'game.data') return res.end(blob);
    if (p === 'bundle') return res.end(JSON.stringify(bundle));
    if (p === 'config.json') return res.end('{}');
    if (p === 'save' && req.method === 'GET') return res.end('return { meta = { savedAt = 1 } }');
    if (p === 'save' && req.method === 'POST') { let s = ''; req.on('data', d => (s += d)); req.on('end', () => { saves.push(s); res.end('ok'); }); return; }
    res.writeHead(404); res.end();
  });
  const saves = [];
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'eml-'));
  const events = [];
  let ended;
  const done = new Promise(r => (ended = r));
  const { createCreator } = require('../src/native/creator');
  const red = { width: 2, height: 2, rgba: Buffer.from([255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255]) };
  const c = createCreator({
    server: `http://127.0.0.1:${srv.address().port}`, fetch: globalThis.fetch, WebSocket: null, dataDir: data,
    shimDir: [path.join(ROOT, 'native', 'common'), path.join(ROOT, 'native', 'creator')], runtime: () => ({ exe: LOVE, args: [] }), saveRoot: () => data,
    roms: { folder: data, list: async () => [], read: async () => Buffer.alloc(0) }, pickRom: async () => null,
    openFolder: () => {}, decodeImage: url => (url === 'pic:front' ? red : null), encodeFrame: () => null,
    emit: e => { events.push(e); if (e.type === 'ended') ended(); },
    log: { info() {}, warn() {}, error() {} }
  });
  const r = await c.launch({ ticket: '1234567890.99.sig' });
  assert.deepStrictEqual(r, { ok: true });
  await Promise.race([done, new Promise((r2, j) => setTimeout(() => j(new Error('the game never ended: ' + fs.readFileSync(c.logFile, 'utf8').slice(-2000))), 45000))]);
  srv.close();
  const log = fs.readFileSync(c.logFile, 'utf8');
  assert.match(log, /seen mons=10 starters=3 front=16384 icon=8192 wipe=2/, log.slice(-2000));
  assert.match(log, /seen cloud=return \{ meta = \{ savedAt = 1 \} \}/, 'the bot\'s save went in before the start');
  assert.deepStrictEqual(saves, ['return { meta = { savedAt = 2 } }'], 'the game\'s save went up before the window closed');
  assert.ok(events.some(e => e.type === 'close'));
  const end = events.find(e => e.type === 'ended');
  assert.ok(!end.error && !end.crashed, JSON.stringify(end) + '\n' + log.slice(-2000));
});
