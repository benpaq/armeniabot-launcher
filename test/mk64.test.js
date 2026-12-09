'use strict';
// Mario Kart 64's app side (src/native/mk64.js): the line's messages, the ROMs folder, the page's files, a whole start
// with a stand-in page window and a stand-in Spaghettify.exe (test/fixtures/fake-mk64.js), and the engine from the bot
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { createMk64, findRom, msg, lineReader } = require('../src/native/mk64');

const FAKE = path.join(__dirname, 'fixtures', 'fake-mk64.js');
const quiet = { info() {}, warn() {}, error() {} };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 8000) { const end = Date.now() + ms; while (Date.now() < end) { const v = fn(); if (v) return v; await sleep(25); } return fn(); }
// the page window: answers the game's questions the way play.js does (1 frame now, its pads with racer 2's B held)
function fakePage(get) {
  const P = { url: '', said: [], shown: true, closed: false, hooks: null };
  P.open = (url, hooks) => { P.url = url; P.hooks = hooks; return {
    send: (ch, ...a) => {
      if (ch === 'mk64:pace') setImmediate(() => get().ipc('answer', a[0], 'p', 1, 0));
      else if (ch === 'mk64:pads') { const pads = new Uint8Array(a[1]); pads[20 + 1] = 0x40; setImmediate(() => get().ipc('answer', a[0], 'd', pads)); }
      else if (ch === 'mk64:said') P.said.push(a);
    },
    show: () => { P.shown = true; }, hide: () => { P.shown = false; },
    close: () => { if (!P.closed) { P.closed = true; hooks.closed(); } }, isDestroyed: () => P.closed, owns: s => s === P
  }; };
  P.lines = () => P.said.filter(a => a[0] === 'print').map(a => a[1]);
  return P;
}

test('the line: messages in and out, in any pieces', () => {
  const got = [];
  const rd = lineReader((t, b) => got.push([t, b.toString()]));
  const both = Buffer.concat([msg('h', Buffer.from('key')), msg('P')]);
  rd(both.subarray(0, 3)); rd(both.subarray(3, 9)); rd(both.subarray(9));
  assert.deepStrictEqual(got, [['h', 'key'], ['P', '']]);
});

test('the ROMs folder: a 12 MB N64 ROM, Mario Kart\'s first', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mk64roms-'));
  assert.strictEqual(findRom(dir), null);
  fs.writeFileSync(path.join(dir, 'small.z64'), Buffer.alloc(1024));
  fs.writeFileSync(path.join(dir, 'Other Game.n64'), Buffer.alloc(12 * 1024 * 1024, 1));
  fs.writeFileSync(path.join(dir, 'Mario Kart 64 (USA).z64'), Buffer.alloc(12 * 1024 * 1024, 2));
  const r = findRom(dir);
  assert.strictEqual(r.name, 'Mario Kart 64 (USA).z64');
  assert.strictEqual(r.data[0], 2);
  assert.strictEqual(findRom(path.join(dir, 'nope')), null);
});

test('a start: the page\'s files, the settings, frames asked and answered, what the game says, the end', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mk64-'));
  let mk = null;
  const P = fakePage(() => mk), emitted = [];
  mk = createMk64({ server: 'http://bot.test', fetch: async () => { throw new Error('no fetch here'); }, dataDir, roms: { folder: dataDir },
    runtime: () => ({ exe: process.execPath, args: [FAKE], build: 'mk64-native-9' }), openPage: P.open, emit: e => emitted.push(e), log: quiet });
  assert.deepStrictEqual(mk.launch({ ticket: 'tok' }), { ok: true });
  assert.strictEqual(P.url, 'http://bot.test/mk64/?native=1');
  assert.ok(mk.owns(P) && mk.running());
  await until(() => P.said.some(a => a[0] === 'ready'));
  assert.deepStrictEqual(P.said.find(a => a[0] === 'ready'), ['ready', 'mk64-native-9']);
  assert.deepStrictEqual(mk.ipc('info'), { token: 'tok', build: 'mk64-native-9', fail: '' });
  // the page's files: only /mk64/<name>, inside the game's folder
  assert.deepStrictEqual(mk.ipc('fs', 'write', '/mk64/mk64.o2r', new Uint8Array([1, 2, 3])), { value: true });
  assert.deepStrictEqual(mk.ipc('fs', 'write', '/mk64/default.sav', new Uint8Array(512)), { value: true });
  assert.deepStrictEqual(Array.from(mk.ipc('fs', 'read', '/mk64/mk64.o2r').value), [1, 2, 3]);
  assert.deepStrictEqual(mk.ipc('fs', 'read', '/etc/passwd'), { error: 'EACCES' });
  assert.deepStrictEqual(mk.ipc('fs', 'write', '/mk64/../../evil', new Uint8Array(1)), { error: 'EACCES' });
  assert.deepStrictEqual(mk.ipc('fs', 'read', '/mk64/none'), { error: 'ENOENT' });
  mk.ipc('start', { controllers: 2, net8: { racers: 2, local: 0 }, locked: true });
  await until(() => P.said.some(a => a[0] === 'back'));
  const lines = P.lines();
  assert.ok(lines.includes('home files default.sav,mk64.o2r'), lines.join('\n'));
  assert.ok(lines.includes('settings {"controllers":2,"net8":{"racers":2,"local":0},"locked":true}'), lines.join('\n'));
  assert.ok(lines.includes('pace 1 nodraw 0'), lines.join('\n'));
  assert.ok(lines.includes('pads 160 racer2 40'), lines.join('\n'));
  assert.ok(P.said.some(a => a[0] === 'racing'));
  assert.deepStrictEqual(P.said.find(a => a[0] === 'ach'), ['ach', 1, [5, 0, 0, 0, 0, 0]]);
  assert.strictEqual(P.shown, false);                         // (the game's window is the one to look at)
  mk.ipc('face', 3, new Uint8Array(4096));
  await until(() => P.lines().includes('face 3 4096'));
  assert.ok(P.lines().includes('face 3 4096'));
  // a page load (back to the room) without writing the save: the next start has none (no other player's save)
  mk.ipc('info');
  mk.ipc('start', {});
  await until(() => P.lines().filter(l => l.startsWith('home files')).length === 2);
  assert.ok(P.lines().includes('home files mk64.o2r'), P.lines().join('\n'));
  // Back to library: the game and the window close, the library hears it
  mk.ipc('close');
  assert.ok(P.closed && !mk.running());
  assert.ok(emitted.some(e => e.type === 'close') && emitted.some(e => e.type === 'ended'));
  await until(() => fs.readFileSync(mk.logFile, 'utf8').includes('the game ended'));
  assert.ok(fs.readFileSync(mk.logFile, 'utf8').includes('[line] the game is in'));
});

test('the engine comes from the bot: checked by sha256, kept per version, damaged files refused', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mk64-'));
  const exe = Buffer.from('not really a program');
  const h = b => crypto.createHash('sha256').update(b).digest('hex');
  let bad = false, build = 'mk64-native-9';
  const asked = [];
  const fetch = async url => {
    asked.push(url.replace(/\?.*/, ''));
    if (url.includes('manifest.json')) return { ok: true, status: 200, json: async () => ({ version: 'w1', build, files: [{ name: 'Spaghettify.exe', size: exe.length, sha256: h(exe) }] }) };
    const b = bad ? Buffer.from('xxxxxxxxxxxxxxxxxxxx') : exe;
    return { ok: true, status: 200, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) };
  };
  const run = async () => {
    let mk = null;
    const P = fakePage(() => mk);
    mk = createMk64({ server: 'http://bot.test', fetch, dataDir, roms: { folder: dataDir }, openPage: P.open, emit: () => {}, log: quiet });
    mk.launch({ ticket: '' });
    await until(() => P.said.some(a => a[0] === 'ready' || a[0] === 'fail'));
    mk.stop();
    return P.said.find(a => a[0] === 'ready' || a[0] === 'fail');
  };
  assert.deepStrictEqual(await run(), ['ready', 'mk64-native-9']);
  assert.ok(fs.readFileSync(path.join(dataDir, 'engine', 'w1', 'Spaghettify.exe')).equals(exe));
  asked.length = 0;
  await run();                                                // kept: only the list is asked again
  assert.deepStrictEqual(asked, ['http://bot.test/mk64/native/manifest.json']);
  fs.rmSync(path.join(dataDir, 'engine'), { recursive: true });
  bad = true;
  assert.match((await run())[1], /damaged/);
  assert.ok(!fs.existsSync(path.join(dataDir, 'engine', 'w1', 'Spaghettify.exe')));
  bad = false; build = 'mk64-web-9';                          // (a list that isn't a native build)
  assert.match((await run())[1], /understand/);
});

test('the app\'s own copy comes first: no download, and the bot is not asked', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mk64-'));
  const inApp = path.join(dataDir, 'resources-native-mk64');
  fs.mkdirSync(inApp);
  fs.writeFileSync(path.join(inApp, 'Spaghettify.exe'), 'a program');
  fs.writeFileSync(path.join(inApp, 'manifest.json'), JSON.stringify({ version: '2026-12-09.1', build: 'mk64-native-9', files: [{ name: 'Spaghettify.exe', size: 9, sha256: '0'.repeat(64) }] }));
  const asked = [];
  let mk = null;
  const P = fakePage(() => mk);
  mk = createMk64({ server: 'http://bot.test', fetch: async url => { asked.push(url); throw new Error('no fetch here'); }, dataDir, bundled: () => inApp,
    roms: { folder: dataDir }, openPage: P.open, emit: () => {}, log: quiet });
  mk.launch({ ticket: '' });
  await until(() => P.said.some(a => a[0] === 'ready' || a[0] === 'fail'));
  mk.stop();
  assert.deepStrictEqual(P.said.find(a => a[0] === 'ready' || a[0] === 'fail'), ['ready', 'mk64-native-9']);
  assert.deepStrictEqual(asked, []);
});
