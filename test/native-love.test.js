'use strict';
// The native layer (native/crystal) on the real LÖVE 11.5: the one the app ships (native/love/love.exe, after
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
const LOVE = process.env.ARMENIABOT_LOVE || path.join(ROOT, 'native', 'love', process.platform === 'win32' ? 'love.exe' : 'love');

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
    shimDir: path.join(ROOT, 'native', 'crystal'), runtime: () => ({ exe: LOVE, args: [] }), saveRoot: () => data,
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
