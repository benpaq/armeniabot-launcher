'use strict';
// The native ports (src/native): the local line's framing, the bot's game files, and a whole Procedural Crystal
// session against a stand-in bot with a stand-in game (test/fixtures/fake-game.js) instead of LÖVE.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { frame, reader, createCrystal } = require('../src/native/crystal');
const { parsePackages, prepareGame, sha20 } = require('../src/native/gamefiles');

test('native line: frames survive being cut anywhere', () => {
  const all = Buffer.concat([frame('W', 'coop_out', 'a\nb'), frame('U', '', 'pcgweb:close'), frame('W', 'web_pick/first.gbc', Buffer.from([0, 1, 2, 10, 255]))]);
  for (let cut = 1; cut < all.length; cut += 3) {
    const got = [];
    const rd = reader((op, name, data) => got.push([op, name, Buffer.from(data).toString('hex')]));
    for (let i = 0; i < all.length; i += cut) rd(all.subarray(i, i + cut));
    assert.deepStrictEqual(got, [['W', 'coop_out', Buffer.from('a\nb').toString('hex')], ['U', '', Buffer.from('pcgweb:close').toString('hex')], ['W', 'web_pick/first.gbc', '0001020aff']]);
  }
  assert.throws(() => reader(() => {})(Buffer.from('nonsense\n')));
});

// a tiny "game" in the web build's package format: game.js lists the packages, each a blob of files
function makeBuild() {
  const files = { 'conf.lua': '-- the web conf\n', 'main.lua': 'print("hi")\n', 'mods/x/a.lua': 'return 1\n' };
  let blob = Buffer.alloc(0);
  const list = [];
  for (const [name, text] of Object.entries(files)) { const b = Buffer.from(text); list.push([name, blob.length, blob.length + b.length]); blob = Buffer.concat([blob, b]); }
  const pkg = { name: 'game.data', uuid: sha20(blob), size: blob.length, files: list };
  return { blob, gamejs: `// loader\nvar PACKAGES = ${JSON.stringify([pkg])};\nstart();\n`, pkg };
}

test('game files: the package list is checked; files are unpacked with the native layer on top', async () => {
  assert.throws(() => parsePackages('var PACKAGES = [{"name":"../x.data","uuid":"0123456789abcdef0123","size":1,"files":[]}];\n'));
  assert.throws(() => parsePackages('var PACKAGES = [{"name":"g.data","uuid":"0123456789abcdef0123","size":4,"files":[["../../evil",0,4]]}];\n'));
  const b = makeBuild();
  const shim = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-'));
  fs.writeFileSync(path.join(shim, 'conf.lua'), '-- native\n');
  fs.mkdirSync(path.join(shim, 'native'));
  fs.writeFileSync(path.join(shim, 'native', 'init.lua'), 'return {}\n');
  let fetched = 0;
  const fetch = async url => {
    fetched++;
    if (url.endsWith('game.js')) return new Response(b.gamejs);
    if (url.includes(`game.data?v=${b.pkg.uuid}`)) return new Response(b.blob);
    return new Response('', { status: 404 });
  };
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'gf-'));
  const one = await prepareGame({ base: 'http://bot/crystal/', fetch, cacheDir: cache, shimDir: shim, log: {} });
  assert.strictEqual(fs.readFileSync(path.join(one.dir, 'conf_web.lua'), 'utf8'), '-- the web conf\n');
  assert.strictEqual(fs.readFileSync(path.join(one.dir, 'conf.lua'), 'utf8'), '-- native\n');
  assert.ok(fs.existsSync(path.join(one.dir, 'mods', 'x', 'a.lua')));
  assert.ok(fs.existsSync(path.join(one.dir, 'native', 'init.lua')));
  fetched = 0;
  const two = await prepareGame({ base: 'http://bot/crystal/', fetch, cacheDir: cache, shimDir: shim, log: {} });
  assert.strictEqual(two.dir, one.dir);
  assert.strictEqual(fetched, 1, 'only game.js again: the package is kept');
  const bad = async url => (url.endsWith('game.js') ? new Response(b.gamejs) : new Response('tampered'));
  await assert.rejects(prepareGame({ base: 'http://bot/crystal/', fetch: bad, cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), 'gf-')), shimDir: shim, log: {} }));
});

test('a whole session: start files in, the save up to the bot, achievements and START > QUIT out', async () => {
  const b = makeBuild();
  const bot = { saves: [], coop: 0 };
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const p = u.pathname.replace(/^\/crystal\//, '');
    if (['world', 'save', 'coop'].includes(p) && u.searchParams.get('t') !== '1234567890.99.sig') { res.writeHead(401); return res.end(); }
    if (p === 'game.js') return res.end(b.gamejs);
    if (p === 'game.data') return res.end(b.blob);
    if (p === 'world') return res.end('seed t1\n');
    if (p === 'config.json') return res.end('{"x":1}');
    if (p === 'save' && req.method === 'GET') return res.end('THE BOT SAVE');
    if (p === 'save' && req.method === 'POST') { let s = ''; req.on('data', c => (s += c)); req.on('end', () => { bot.saves.push(s); res.end('ok'); }); return; }
    if (p === 'coop') { bot.coop++; req.resume(); return res.end('#boot b\n#ack 0'); }
    res.writeHead(404); res.end();
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const server = `http://127.0.0.1:${srv.address().port}`;
  const shim = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-'));
  fs.writeFileSync(path.join(shim, 'conf.lua'), '-- native\n');
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'cr-'));
  const events = [];
  let ended;
  const done = new Promise(r => (ended = r));
  const c = createCrystal({
    server, fetch: globalThis.fetch, WebSocket: null, dataDir: data, shimDir: shim,
    runtime: () => ({ exe: process.execPath, args: [path.join(__dirname, 'fixtures', 'fake-game.js')] }),
    saveRoot: () => data, roms: { folder: data, list: async () => [], read: async () => Buffer.alloc(0) },
    pickRom: async () => null, openFolder: () => {}, toRgba24: () => null,
    emit: e => { events.push(e); if (e.type === 'ended') ended(); }, log: { info() {}, warn() {}, error() {} }
  });
  await assert.rejects(c.launch({ ticket: 'nope' }));
  assert.deepStrictEqual(await c.launch({ ticket: '1234567890.99.sig' }), { ok: true });
  await Promise.race([done, new Promise((r, j) => setTimeout(() => j(new Error('the session never ended')), 20000))]);
  srv.close();
  const log = fs.readFileSync(c.logFile, 'utf8');
  const seen = JSON.parse(/seen (\{.*\})/.exec(log)[1]);
  assert.deepStrictEqual({ world: seen.world, cloud: seen.cloud, config: seen.config, chat: seen.chat, conf: seen.conf, shim: seen.shim },
    { world: 'seed t1\n', cloud: 'THE BOT SAVE', config: '{"x":1}', chat: '1', conf: true, shim: '-- native\n' });
  assert.strictEqual(seen.identity, 'armeniabot-crystal-1234567890');
  assert.deepStrictEqual(bot.saves, ['SAVE ONE'], 'the save went up once');
  const types = events.map(e => e.type);
  assert.deepStrictEqual(events.find(e => e.type === 'ach').ids, ['CR1', 'CR2']);
  assert.strictEqual(events.find(e => e.type === 'status').status.where, 'NEW BARK');
  assert.ok(types.indexOf('close') < types.indexOf('ended'));
  assert.strictEqual(events.find(e => e.type === 'ended').code, 0);
  assert.ok(bot.coop >= 1, 'the co-op link ran (POSTs: no WebSocket here)');
  assert.ok(!c.running());
});
