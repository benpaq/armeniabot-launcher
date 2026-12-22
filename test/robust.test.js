'use strict';
// What goes wrong around the games (2026-12-22): a save that must not go up, a line that went quiet, a start that
// failed, a window closed in the middle, PLAY pressed twice, a folder Windows won't let the app write in.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { sha20 } = require('../src/native/gamefiles');
const { createCrystal } = require('../src/native/crystal');
const { createFusion } = require('../src/native/fusion');
const { ENGINE } = require('../src/native/fusionfiles');
const { createWaddle } = require('../src/native/waddle');
const { createNative } = require('../src/native/host');
const { createRoms } = require('../src/local');

const quiet = { info() {}, warn() {}, error() {} };
const tmp = n => fs.mkdtempSync(path.join(os.tmpdir(), `ab-${n}-`));
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(what, fn, ms = 10000) {
  for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(15)) { const v = fn(); if (v) return v; }
  throw new Error('waited too long: ' + what);
}
const TICKET = '1234567890.99.sig';

// Procedural Crystal against a bot in this process: save(method, body) answers its save requests
function crystal(save, { WebSocket = null } = {}) {
  const blob = Buffer.from('print("hi")\n');
  const gamejs = `var PACKAGES = ${JSON.stringify([{ name: 'game.data', uuid: sha20(blob), size: blob.length, files: [['main.lua', 0, blob.length]] }])};\n`;
  const shim = tmp('shim'), data = tmp('crystal');
  fs.writeFileSync(path.join(shim, 'conf.lua'), '-- native\n');
  const events = [];
  const c = createCrystal({
    server: 'http://bot.test', WebSocket, dataDir: data, shimDir: shim, userAgent: 'test',
    fetch: async (url, o = {}) => {
      const p = new URL(url).pathname;
      if (p.endsWith('/game.js')) return new Response(gamejs);
      if (p.endsWith('/game.data')) return new Response(blob);
      if (p.endsWith('/world')) return new Response('seed t1\n');
      if (p.endsWith('/save')) return save(o.method || 'GET', o.body);
      if (p.endsWith('/coop')) return new Response('#boot b\n#ack 0');
      return new Response('', { status: 404 });
    },
    runtime: () => ({ exe: process.execPath, args: [path.join(__dirname, 'fixtures', 'fake-game-restart.js')] }),
    saveRoot: () => data, roms: { folder: data, list: async () => [], read: async () => Buffer.alloc(0) },
    pickRom: async () => null, openFolder: () => {}, toRgba24: () => null, emit: e => events.push(e), log: quiet
  });
  return { c, events, ended: () => events.filter(e => e.type === 'ended'), said: () => fs.readFileSync(c.logFile, 'utf8') };
}

test('crystal: the game starts itself again: its last save is on the bot before the bot is asked for one', async () => {
  let kept = 'THE BOT SAVE';
  const s = crystal(async (method, body) => {
    if (method === 'POST') { await sleep(300); kept = String(body); return new Response('ok'); }       // (a slow bot)
    return new Response(kept);
  });
  await s.c.launch({ ticket: TICKET });
  await until('the end', () => s.ended().length);
  assert.match(s.said(), /round 1 got "THE BOT SAVE"/);
  assert.match(s.said(), /round 2 got "SAVED IN ROUND 1"/);
  assert.strictEqual(s.ended().length, 1);
});

test('crystal: stopped while it still gets ready: it never starts, and the library hears one end', async () => {
  let answer;
  const s = crystal(() => new Promise(r => { answer = () => r(new Response('SAVE')); }));
  await s.c.launch({ ticket: TICKET });
  await until('the save asked for', () => answer);
  s.c.stop();
  answer();
  await sleep(600);
  assert.strictEqual(s.ended().length, 1);
  assert.ok(!s.c.running());
  assert.ok(!fs.existsSync(s.c.logFile) || !/---- start/.test(s.said()));
});

test('crystal: a co-op line that went quiet without closing is given up on, and a new one is made', async t => {
  const lines = [];
  class Line {
    constructor() { this.readyState = 0; this.sent = []; lines.push(this); setTimeout(() => { this.readyState = 1; if (this.onopen) this.onopen(); }, 5); }
    send(d) { this.sent.push(d); }
    close() { this.readyState = 3; this.closed = true; }
  }
  process.env.FAKE_LINGER = '1';
  t.after(() => { delete process.env.FAKE_LINGER; });
  const s = crystal(async () => new Response('SAVE'), { WebSocket: Line });
  await s.c.launch({ ticket: TICKET });
  await until('the line', () => lines.length === 1 && lines[0].readyState === 1);
  await sleep(100);
  const now = Date.now;
  let ahead = 0;
  Date.now = () => now() + ahead;
  try {
    ahead = 20000; await sleep(100);
    assert.ok(!lines[0].closed, '20 s of quiet is fine');
    ahead = 27000; await sleep(100);
    assert.ok(lines[0].closed);
    ahead = 60000;                               // (past the wait before a new try)
    const t0 = now();
    while (lines.length < 2 && now() - t0 < 5000) await sleep(15);
    assert.ok(lines.length >= 2, 'connected anew');
  } finally { Date.now = now; }
  s.c.stop();
  await until('the end', () => s.ended().length);
});

test('fusion: a game that can\'t start says so, and can be started again', async () => {
  const COMMIT = 'a'.repeat(40);
  const root = tmp('fusion');
  const events = [], sent = [];
  let shown = 0;
  const f = createFusion({
    server: 'http://bot.test', dataDir: path.join(root, 'data'), appData: root,
    fetch: async url => {
      if (url.endsWith('/manifest.json')) return new Response(JSON.stringify({ commit: COMMIT, files: {}, over: {} }));
      const e = ENGINE.find(x => new URL(url).pathname.endsWith(x.path));
      return e ? { ok: true, status: 200, arrayBuffer: async () => Buffer.alloc(e.size) } : new Response('', { status: 404 });
    },
    runtime: () => ({ exe: path.join(root, 'no-such-program'), args: [] }),
    openPage: () => ({ send: (...a) => sent.push(a), show: () => { shown++; }, hide() {}, close() {}, isDestroyed: () => false, owns: () => true }),
    emit: e => events.push(e), log: quiet
  });
  assert.deepStrictEqual(f.launch({ ticket: 'a'.repeat(32) }), { ok: true });
  const go = () => f.ipc('start', { uid: '1', slot: 1, files: {}, boot: '', scripts: [], preload: [] });
  const twice = await Promise.allSettled([go(), go()]);
  assert.deepStrictEqual(twice.map(r => r.status), ['fulfilled', 'rejected'], 'two starts at once: one game');
  const fails = () => sent.filter(a => a[0] === 'fusion:exit').length;
  await until('told the page', () => fails() === 1);
  assert.match(sent.find(a => a[0] === 'fusion:exit')[2], /wouldn't start/);
  assert.ok(shown >= 1);
  await go();
  await until('told the page again', () => fails() === 2);
  f.stop();
});

test('club penguin: one of its ports is taken: the other is let go of again', async t => {
  const free = () => new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  const mine = await free();
  const other = net.createServer();
  await new Promise(r => other.listen(0, '127.0.0.1', r));
  t.after(() => other.close());
  const page = `<script>socketProxy: [ { host: "127.0.0.1", port: ${other.address().port}, proxyUrl: socketUrl('ws/login') }, { host: "127.0.0.1", port: ${mine}, proxyUrl: socketUrl('ws/world') } ]</script><object data="/boots.swf"></object>`;
  const events = [];
  const w = createWaddle({ server: 'http://bot.test', dataDir: tmp('waddle'), WebSocket: null, fetch: async () => new Response(page),
    runtime: () => ({ exe: process.execPath, args: ['-e', '0'] }), emit: e => events.push(e), log: quiet });
  await w.launch({ ticket: 'eyJpZCI6IjEifQ.abcdefghijklmnopqrstuvwxyz' }).catch(() => {});
  await until('it ended', () => events.some(e => e.type === 'ended') || !w.running());
  await sleep(100);
  await new Promise((r, no) => { const s = net.createServer().on('error', no).listen(mine, '127.0.0.1', () => s.close(r)); });
});

test('PLAY pressed again while the engine downloads: one start', async () => {
  const user = tmp('host');
  process.resourcesPath = process.resourcesPath || path.join(user, 'resources');       // (Electron's own)
  let asked = 0, answer;
  const events = [];
  const native = createNative({
    app: { getPath: n => path.join(user, n), isPackaged: true }, log: quiet,
    net: { fetch: () => { asked++; return new Promise(r => { answer = () => r(new Response('', { status: 503 })); }); } },
    roms: { folder: user, list: () => [], read: () => Buffer.alloc(0) }, server: 'http://bot.test', userAgent: 'test',
    getWindow: () => null, send: e => events.push(e),
    engineManifest: { engines: { ruffle: { version: 'a'.repeat(12), url: 'https://example.test/e.zip', size: 5, sha256: 'a'.repeat(64) } } }
  });
  if (!native.has('waddle')) { assert.fail('the test\'s engine list isn\'t read'); }
  const both = [native.launch('waddle', { ticket: 'x' }), native.launch('waddle', { ticket: 'x' })].map(p => p.catch(e => e.message));
  await until('the download', () => answer);
  answer();
  assert.deepStrictEqual(await Promise.all(both), ['Download failed (503)', 'Download failed (503)']);
  assert.strictEqual(asked, 1);
  // and it can be tried again
  answer = null;
  const again = native.launch('waddle', { ticket: 'x' }).catch(e => e.message);
  await until('a new download', () => answer);
  answer();
  assert.match(await again, /503/);
  assert.strictEqual(asked, 2);
});

test('the ROMs folder: in the app\'s own folder when Documents can\'t be written', () => {
  const root = tmp('roms');
  fs.writeFileSync(path.join(root, 'Documents'), 'a file where the folder should be');
  const own = path.join(root, 'app', 'ROMs');
  assert.throws(() => createRoms(path.join(root, 'Documents', 'x', 'ROMs')));
  const r = createRoms(path.join(root, 'Documents', 'x', 'ROMs'), own);
  assert.strictEqual(r.folder, own);
  fs.writeFileSync(path.join(own, 'a.gba'), 'x');
  assert.deepStrictEqual(r.list().map(f => f.name), ['a.gba']);
});
