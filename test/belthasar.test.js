'use strict';
// Chrono Trigger's app side (src/native/belthasar.js): the line's messages, the engine from the bot, and a whole start
// with a stand-in page window and a stand-in Belthasar.exe (test/fixtures/fake-belthasar.js)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { createBelthasar, msg, lineReader, decode, cleanArgs } = require('../src/native/belthasar');

const FAKE = path.join(__dirname, 'fixtures', 'fake-belthasar.js');
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 8000) { const end = Date.now() + ms; while (Date.now() < end) { const v = fn(); if (v) return v; await sleep(25); } return fn(); }
function fakePage() {
  const P = { url: '', events: [], shown: true, closed: false, hooks: null };
  P.open = (url, hooks) => { P.url = url; P.hooks = hooks; hooks.reloaded && hooks.reloaded(); return {
    send: (ch, ev) => { assert.strictEqual(ch, 'belthasar:ev'); P.events.push(ev); },
    show: () => { P.shown = true; }, hide: () => { P.shown = false; },
    close: () => { if (!P.closed) { P.closed = true; hooks.closed(); } }, isDestroyed: () => P.closed, owns: s => s === P
  }; };
  P.lines = () => P.events.filter(e => e.t === 'line').map(e => e.text);
  return P;
}

test('the line: messages in and out, the page\'s arguments made safe', () => {
  const got = [];
  const rd = lineReader((t, b) => got.push([t, b.toString()]));
  const both = Buffer.concat([msg('K', Buffer.from('abc')), msg('G')]);
  rd(both.subarray(0, 4)); rd(both.subarray(4, 9)); rd(both.subarray(9));
  assert.deepStrictEqual(got, [['K', 'abc'], ['G', '']]);
  const s = Buffer.alloc(26); s.writeDoubleLE(10, 0); s.writeUInt16LE(0x8001, 8); s.writeDoubleLE(12, 10); s.writeDoubleLE(4, 18);
  assert.deepStrictEqual(decode('S', s), { t: 'S', frame: 10, pad: 0x8001, have: 12, next: 4 });
  assert.strictEqual(decode('S', Buffer.alloc(3)), null);
  assert.deepStrictEqual(cleanArgs(['--assets', '/ct_assets.dat', '--boot']), ['--assets', 'ct_assets.dat', '--boot']);
  assert.deepStrictEqual(cleanArgs(['--assets', '../../x', 'a b', '--scene', '2']), ['--assets', '--scene', '2']);
  assert.deepStrictEqual(cleanArgs(null), ['--assets', 'ct_assets.dat', '--boot']);
});

test('a start: the page\'s files, the options, the party\'s frames, what the game says, a new start, the end', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-'));
  const P = fakePage(), emitted = [];
  const ct = createBelthasar({ server: 'http://bot.test', fetch: async () => { throw new Error('no fetch here'); }, dataDir,
    runtime: () => ({ exe: process.execPath, args: [FAKE] }), openPage: P.open, emit: e => emitted.push(e), log: { info() {}, warn() {}, error() {} } });
  assert.deepStrictEqual(ct.launch(), { ok: true });
  assert.strictEqual(P.url, 'http://bot.test/ct/?native=1');
  assert.ok(ct.owns(P) && ct.running());
  const assets = new Uint8Array(4096).fill(7), sram = new Uint8Array(0x2000).fill(9);
  const sha = crypto.createHash('sha256').update(assets).digest('hex');
  ct.ipc('start', { files: { 'ct_assets.dat': assets, 'ct_settings.ini': new TextEncoder().encode('[video]\n'), 'ct_sram.srm': sram, 'evil.txt': new Uint8Array(3) },
    assetsSha: sha, flags: [[25, 50], [1, 1], [3, 1]], args: ['--assets', '/ct_assets.dat', '--boot'], net: true });
  const recs = new Uint8Array(27); recs[0] = 3; recs[1] = 0x80;
  ct.ipc('push', 0, recs);                                    // (before the game is in: they wait behind the options)
  await until(() => P.events.some(e => e.t === 'V') && P.lines().some(l => l.startsWith('frames')));
  const lines = P.lines();
  assert.ok(lines.includes('args --assets ct_assets.dat --boot'), lines.join('\n'));
  assert.ok(lines.includes('files ct_assets.dat,ct_settings.ini,ct_sram.srm'), lines.join('\n'));
  assert.ok(lines.includes('settings yes'));
  assert.ok(lines.includes('flags 25=50 1=1 3=1'), lines.join('\n'));
  assert.ok(lines.includes('frames 0+3 (3)'), lines.join('\n'));
  assert.ok(!fs.existsSync(path.join(dataDir, 'run', 'evil.txt')));
  const ev = t => P.events.find(e => e.t === t);
  assert.deepStrictEqual(ev('S'), { t: 'S', frame: 7, pad: 0x80, have: 3, next: 1 });
  assert.deepStrictEqual(ev('H'), { t: 'H', frame: 120, hash: 12345 });
  assert.deepStrictEqual(ev('R').v, [0, 1, -1, 0, 1, 2, 3]);
  assert.deepStrictEqual(ev('A'), { t: 'A', id: 13, who: -1, quiet: 0 });
  assert.strictEqual(ev('I').v[15], 15);
  assert.strictEqual(ev('V').frame, 99);
  assert.ok(Buffer.from(ev('V').sram).equals(Buffer.from(sram)));
  assert.deepStrictEqual(Array.from(ev('V').bags), [1, 2, 3]);
  // the volume while it runs
  ct.ipc('flag', 25, 80);
  await until(() => P.lines().includes('live flag 25=80'));
  assert.ok(P.lines().includes('live flag 25=80'));
  // the game is on: this window hides; the state says running
  ct.ipc('view', 'game');
  assert.strictEqual(P.shown, false);
  assert.ok(emitted.some(e => e.type === 'state' && e.state === 'running'));
  // the page loads again (a new adventure): the old game closes, the next one starts without the old save
  P.hooks.reloaded();
  assert.strictEqual(P.shown, true);
  P.events.length = 0;
  ct.ipc('start', { files: { 'ct_assets.dat': assets, 'ct_settings.ini': new TextEncoder().encode('[video]\n') }, assetsSha: sha, flags: [], args: [] });
  await until(() => P.lines().some(l => l.startsWith('files')));
  assert.ok(P.lines().includes('files ct_assets.dat,ct_settings.ini'), P.lines().join('\n'));
  // Back to library: the game and the window close, the library hears it
  ct.ipc('close');
  assert.ok(P.closed && !ct.running());
  assert.ok(emitted.some(e => e.type === 'close') && emitted.some(e => e.type === 'ended'));
});

test('the engine comes from the bot: checked by sha256, kept per version, damaged files refused', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-'));
  const exe = Buffer.from('not really a program'), dll = Buffer.from('nor a dll');
  const h = b => crypto.createHash('sha256').update(b).digest('hex');
  let bad = false;
  const asked = [];
  const fetch = async url => {
    asked.push(url.replace(/\?.*/, ''));
    if (url.includes('manifest.json')) return { ok: true, status: 200, json: async () => ({ version: 'w1', files: [{ name: 'Belthasar.exe', size: exe.length, sha256: h(exe) }, { name: 'SDL2.dll', size: dll.length, sha256: h(dll) }] }) };
    const b = url.includes('SDL2.dll') ? dll : bad ? Buffer.from('xxxxxxxxxxxxxxxxxxxx') : exe;
    return { ok: true, status: 200, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) };
  };
  const run = async () => {
    const P = fakePage();
    const ct = createBelthasar({ server: 'http://bot.test', fetch, dataDir, openPage: P.open, emit: () => {}, log: { info() {}, warn() {}, error() {} } });
    ct.launch();
    ct.ipc('start', { files: { 'ct_assets.dat': new Uint8Array(16) }, flags: [], args: [] });
    await until(() => P.events.some(e => e.t === 'fail'));
    ct.stop();
    return P.events.find(e => e.t === 'fail').text;
  };
  await run();                                                // (the fake "program" doesn't run: only the download counts)
  assert.ok(fs.readFileSync(path.join(dataDir, 'engine', 'w1', 'Belthasar.exe')).equals(exe));
  assert.ok(fs.readFileSync(path.join(dataDir, 'engine', 'w1', 'SDL2.dll')).equals(dll));
  asked.length = 0;
  await run();                                                // kept: only the list is asked again
  assert.deepStrictEqual(asked, ['http://bot.test/ct/native/manifest.json']);
  fs.rmSync(path.join(dataDir, 'engine'), { recursive: true });
  bad = true;
  assert.match(await run(), /damaged/);
  assert.ok(!fs.existsSync(path.join(dataDir, 'engine', 'w1', 'Belthasar.exe')));
});

// The real Belthasar engine, when there is one here: ARMENIABOT_CT_ENGINE, or (Windows) test/fixtures/ct-engine/Belthasar.exe.
// No game data is used (there is none in the repository): the engine joins the line with its key, takes G, says on
// its output why it can't start without the game's tables, and ends. That's the app's whole path to a real program.
const REAL = process.env.ARMENIABOT_CT_ENGINE ||
  (process.platform === 'win32' && fs.existsSync(path.join(__dirname, 'fixtures', 'ct-engine', 'Belthasar.exe')) ? path.join(__dirname, 'fixtures', 'ct-engine', 'Belthasar.exe') : '');
test('the real engine: it joins the line, starts, and its output reaches the page', { skip: !REAL && 'no Belthasar engine here' }, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-'));
  const P = fakePage(), emitted = [];
  const ct = createBelthasar({ server: 'http://bot.test', fetch: async () => { throw new Error('no fetch here'); }, dataDir,
    runtime: () => ({ exe: REAL, args: [] }), openPage: P.open, emit: e => emitted.push(e), log: { info() {}, warn() {}, error() {} } });
  ct.launch();
  ct.ipc('start', { files: { 'ct_assets.dat': new Uint8Array(64) }, flags: [[25, 0]], args: ['--assets', 'ct_assets.dat', '--boot'] });
  await until(() => P.events.some(e => e.t === 'end'), 30000);
  const lines = P.lines();
  assert.ok(lines.some(l => /^FAIL: /.test(l)), lines.join('\n'));
  assert.ok(fs.readFileSync(ct.logFile, 'utf8').includes('the game is in'), fs.readFileSync(ct.logFile, 'utf8'));
  ct.stop();
});
