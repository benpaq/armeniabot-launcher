'use strict';
// Mario Kart: Double Dash!!'s app side (src/native/kart.js): the disc, the game's environment, the source kept in step
// for a build, the build's progress, and a whole start with a stand-in page window and a stand-in game
// (test/fixtures/fake-kart.js): the line, the key, what the game sends to the page and back, starting over, a crash
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createKart, readDiscHead, findDisc, gameEnv, syncSource, ninjaProgress, jobsFor, workDir, msg, lineReader, safeRel, TOOLS } = require('../src/native/kart');

const FAKE = path.join(__dirname, 'fixtures', 'fake-kart.js');
const quiet = { info() {}, warn() {}, error() {} };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 8000) { const end = Date.now() + ms; while (Date.now() < end) { const v = fn(); if (v) return v; await sleep(25); } return fn(); }
const tmp = name => fs.mkdtempSync(path.join(os.tmpdir(), name));

// a GameCube disc image's header (the rest left empty: a sparse file)
function disc(file, id = 'GM4E01', { ciso = false, size = 16 * 1024 * 1024 } = {}) {
  const head = Buffer.alloc(0x60);
  head.write(id, 0, 'latin1'); head.writeUInt32BE(0xc2339f3d, 0x1c); head.write('MARIO KART Double Dash!!', 0x20, 'latin1');
  const fd = fs.openSync(file, 'w');
  if (ciso) { const c = Buffer.alloc(8); c.write('CISO', 0, 'latin1'); c.writeUInt32LE(0x200000, 4); fs.writeSync(fd, c, 0, 8, 0); fs.writeSync(fd, head, 0, head.length, 0x8000); }
  else fs.writeSync(fd, head, 0, head.length, 0);
  fs.ftruncateSync(fd, size);
  fs.closeSync(fd);
  return file;
}

test('the disc: Double Dash (USA) only, plain or .ciso, the ROMs folder\'s likeliest first', () => {
  const dir = tmp('kartroms-');
  assert.strictEqual(findDisc(dir), null);
  assert.match(readDiscHead(disc(path.join(dir, 'other.iso'), 'GALE01')).why, /GALE01/);
  assert.match(readDiscHead(disc(path.join(dir, 'Double Dash PAL.iso'), 'GM4P01')).why, /needs Mario Kart/);
  fs.writeFileSync(path.join(dir, 'notes.iso'), 'hello');
  assert.strictEqual(readDiscHead(path.join(dir, 'notes.iso')).ok, false);
  const c = readDiscHead(disc(path.join(dir, 'mkdd.ciso'), 'GM4E01', { ciso: true }));
  assert.strictEqual(c.ok, true); assert.strictEqual(c.compressed, true);
  disc(path.join(dir, 'zzz.gcm'));
  const d = findDisc(dir);
  assert.strictEqual(d.name, 'mkdd.ciso');   // (named like the game: before zzz.gcm)
  assert.strictEqual(d.title, 'MARIO KART Double Dash!!');
});

test('the game\'s environment: the page\'s game settings only, the app\'s own paths, rollback\'s stacks', () => {
  const env = gameEnv({ PATH: 'C:\\Windows', MKDD_NET_SLOT: '5', SystemRoot: 'C:\\Windows' },
    { MKDD_NET_SLOT: '1', MKDD_WEB_ROLLBACK: '1', MKDD_BRIDGE: 'evil', GCN_GAME_IMAGE: 'evil', PATH: 'evil', HOME: 'x', MKDD_X: 'a\nb', GCN_DISC_OVERLAY: 'custom-track.pack', MKDD_NET_NAMES: 'A|B' },
    { bridge: '123:k', runDir: '/run', disc: '/roms/mkdd.iso', gameDir: '/game/v1' });
  assert.strictEqual(env.PATH, 'C:\\Windows');
  assert.strictEqual(env.HOME, undefined);
  assert.strictEqual(env.MKDD_NET_SLOT, '1');
  assert.strictEqual(env.MKDD_BRIDGE, '123:k');
  assert.strictEqual(env.GCN_GAME_IMAGE, '/roms/mkdd.iso');
  assert.strictEqual(env.MKDD_X, undefined);
  assert.strictEqual(env.MKDD_NET_NAMES, 'A|B');
  assert.strictEqual(env.GCN_DISC_OVERLAY, path.join('/run', 'custom-track.pack'));
  assert.strictEqual(env.MKDD_MENU_ART, path.join('/game/v1', 'assets', 'classic'));
  assert.strictEqual(env.GCN_OWNED_STACKS, '1'); assert.strictEqual(env.GCN_WRITE_WATCH, '1');
  const plain = gameEnv({}, { GCN_DISC_OVERLAY: '../../x' }, { bridge: 'b', runDir: '/run', disc: 'd', gameDir: '/g' });
  assert.strictEqual(plain.GCN_DISC_OVERLAY, undefined);
  assert.strictEqual(plain.GCN_OWNED_STACKS, undefined);
});

test('the source into the build folder: only changed files written, old ones gone', async () => {
  const a = tmp('kartsrc-'), b = tmp('kartbuild-');
  fs.mkdirSync(path.join(a, 'src'));
  fs.writeFileSync(path.join(a, 'CMakeLists.txt'), 'x');
  fs.writeFileSync(path.join(a, 'src', 'one.cpp'), '1');
  assert.deepStrictEqual(syncSource(a, b), { copied: 2, removed: 0, total: 2 });
  const t = fs.statSync(path.join(b, 'CMakeLists.txt')).mtimeMs;
  await sleep(30);
  fs.writeFileSync(path.join(a, 'src', 'one.cpp'), '2');
  fs.writeFileSync(path.join(b, 'stale.h'), 'old');
  assert.deepStrictEqual(syncSource(a, b), { copied: 1, removed: 1, total: 2 });
  assert.strictEqual(fs.statSync(path.join(b, 'CMakeLists.txt')).mtimeMs, t);
  assert.strictEqual(fs.readFileSync(path.join(b, 'src', 'one.cpp'), 'utf8'), '2');
  assert.ok(!fs.existsSync(path.join(b, 'stale.h')));
});

test('little things: Ninja\'s progress, jobs, the work folder, safe names, the tools list', () => {
  assert.deepStrictEqual(ninjaProgress('[12/361] Building CXX object x'), { done: 12, total: 361 });
  assert.strictEqual(ninjaProgress('-- Configuring done'), null);
  assert.strictEqual(jobsFor(16, 8 * 1024 ** 3), 5);
  assert.strictEqual(jobsFor(2, 64 * 1024 ** 3), 2);
  assert.strictEqual(jobsFor(8, 1024 ** 3), 1);
  assert.strictEqual(workDir({ LOCALAPPDATA: 'C:\\Users\\ben\\AppData\\Local' }), path.join('C:\\Users\\ben\\AppData\\Local', 'armeniabot-kart'));
  if (process.platform === 'win32') assert.strictEqual(workDir({ LOCALAPPDATA: 'C:\\Users\\Ben Paq\\AppData\\Local' }), 'C:\\armeniabot-kart');
  assert.strictEqual(safeRel('avatars/1.rgba'), 'avatars/1.rgba');
  assert.strictEqual(safeRel('../x'), null);
  assert.strictEqual(safeRel('C:/x'), null);
  for (const t of Object.values(TOOLS)) { assert.match(t.url, /^https:\/\//); assert.match(t.sha256, /^[0-9a-f]{64}$/); assert.ok(t.size > 100000); }
  const got = [];
  const rd = lineReader((t, b) => got.push([t, b.toString()]));
  const both = Buffer.concat([msg('h', 'key'), msg('L', 'A=1')]);
  rd(both.subarray(0, 2)); rd(both.subarray(2));
  assert.deepStrictEqual(got, [['h', 'key'], ['L', 'A=1']]);
});

// a page window that does what the Mario Kart page does (native.js answers the game)
function fakePage(get) {
  const P = { url: '', said: [], game: [], shown: true, closed: false };
  P.open = (url, hooks) => { P.url = url; P.hooks = hooks; return {
    send: (ch, ...a) => {
      if (ch === 'kart:said') P.said.push(a);
      if (ch === 'kart:game') {
        P.game.push([a[0], Buffer.from(a[1]).toString('latin1')]);
        const k = get();
        if (a[0] === 'S') { const b = Buffer.alloc(8); b.writeUInt32LE(Buffer.from(a[1]).readUInt32LE(0), 0); b.writeInt32LE(200, 4); setImmediate(() => k.ipc('toGame', 's', Buffer.concat([b, Buffer.from('{"room":1}')]))); }
        if (a[0] === 'W') { const b = Buffer.alloc(4); b.writeUInt32LE(1, 0); setImmediate(() => k.ipc('toGame', 'm', Buffer.concat([b, Buffer.from([9, 8])]))); }
      }
    },
    show: () => { P.shown = true; }, hide: () => { P.shown = false; },
    close: () => { if (!P.closed) { P.closed = true; hooks.closed(); } }, isDestroyed: () => P.closed, owns: s => s === P
  }; };
  P.lines = () => P.said.filter(a => a[0] === 'print').map(a => a[1]);
  P.ended = () => P.said.filter(a => a[0] === 'ended');
  return P;
}
function setup() {
  const dataDir = tmp('kart-'), roms = tmp('kartroms-'), src = tmp('kartsource-');
  disc(path.join(roms, 'Mario Kart Double Dash (USA).iso'));
  fs.writeFileSync(path.join(src, 'CMakeLists.txt'), 'x');
  fs.writeFileSync(path.join(src, 'armeniabot-port.json'), JSON.stringify({ compat: '378a6f02982bb302' }));
  // a copy that was built already (kart.js build(): game/<version>/mkdd + built.json)
  fs.mkdirSync(path.join(dataDir, 'game', 'v1', 'assets'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'game', 'v1', 'mkdd.exe'), 'stand-in');
  return { dataDir, roms, src };
}
function markBuilt(dataDir, version, discName = 'Mario Kart Double Dash (USA).iso') {
  fs.writeFileSync(path.join(dataDir, 'game', 'built.json'), JSON.stringify({ version, compat: '378a6f02982bb302', exe: 'v1/mkdd.exe', disc: `${16 * 1024 * 1024}:${discName}`, at: 1 }));
}

test('the copy: what needs building (new, an update, another disc), and the online id', () => {
  const { dataDir, roms, src } = setup();
  let version = 'v1';
  const k = createKart({ dataDir, roms: { folder: roms }, sourceDir: () => src, sourceVersion: () => version, log: quiet, workDir: tmp('kartwork-') });
  let st = k.status();
  assert.strictEqual(st.needs, 'new'); assert.strictEqual(st.compat, '378a6f02982bb302'); assert.strictEqual(st.disc.id, 'GM4E01');
  markBuilt(dataDir, 'v1');
  assert.strictEqual(k.status().needs, '');
  version = 'v2';
  assert.strictEqual(k.status().needs, 'update');
  markBuilt(dataDir, 'v2', 'another.iso');
  assert.strictEqual(k.status().needs, 'disc-changed');
  const none = createKart({ dataDir: tmp('kart-'), roms: { folder: tmp('empty-') }, sourceDir: () => src, log: quiet });
  assert.strictEqual(none.status().needs, 'disc');
  assert.match(createKart({ dataDir, roms: { folder: roms }, sourceDir: () => tmp('nosrc-'), log: quiet }).status().needs, /no Mario Kart source/);
});

test('a start: the line and its key, the page\'s service and relay answers, a hook, starting over', async () => {
  const { dataDir, roms, src } = setup();
  markBuilt(dataDir, 'v1');
  let k = null;
  const P = fakePage(() => k), emitted = [];
  k = createKart({ server: 'http://bot.test', dataDir, roms: { folder: roms }, sourceDir: () => src, sourceVersion: () => 'v1', log: quiet, workDir: tmp('kartwork-'),
    runner: () => ({ exe: process.execPath, args: [FAKE] }), openPage: P.open, emit: e => emitted.push(e) });
  assert.deepStrictEqual(k.launch({ ticket: 'tok' }), { ok: true });
  assert.strictEqual(P.url, 'http://bot.test/kart/?native=1');
  assert.ok(k.owns(P) && k.running());
  const info = k.ipc('info');
  assert.strictEqual(info.token, 'tok'); assert.strictEqual(info.needs, '');
  // the page's files: in the game's folder, nothing outside it
  assert.deepStrictEqual(k.ipc('fs', 'write', 'avatars/1.rgba', new Uint8Array([1, 2])), { value: true });
  assert.deepStrictEqual([...k.ipc('fs', 'read', 'avatars/1.rgba').value], [1, 2]);
  assert.strictEqual(k.ipc('fs', 'stat', 'avatars/1.rgba').value.size, 2);
  assert.deepStrictEqual(k.ipc('fs', 'write', '../evil', new Uint8Array([1])), { error: 'EACCES' });
  assert.deepStrictEqual(k.ipc('fs', 'read', 'nope'), { error: 'ENOENT' });
  process.env.FAKE_HOME_LEAK = 'should-pass';
  const r = await k.ipc('start', { MKDD_WEB_ROLLBACK: '1', MKDD_NET_ROOM_ID: 'r1', GCN_DISC_OVERLAY: 'custom-track.pack', PATH: 'evil' });
  delete process.env.FAKE_HOME_LEAK;
  assert.deepStrictEqual(r, { ok: true });
  await until(() => P.ended().length);
  const run = path.join(dataDir, 'run');
  const first = P.lines().find(l => l.startsWith('[fake-kart] cwd'));
  assert.ok(first.includes(`cwd ${run}`), first);
  assert.ok(first.includes('rollback 1 stacks 1'), first);
  assert.ok(first.includes(`overlay ${path.join(run, 'custom-track.pack')}`), first);
  assert.ok(first.includes('home should-pass'), first);   // (the PC's own environment goes through)
  assert.ok(P.said.some(a => a[0] === 'connected'));
  assert.deepStrictEqual(P.game.map(g => g[0]), ['S', 'O', 'W', 'G', 'L']);
  assert.ok(P.game[0][1].endsWith('room\0{"op":"state"}'));
  assert.ok(P.lines().includes('[fake-kart] service 1 200 {"room":1}'));
  assert.ok(P.lines().includes('[fake-kart] relay 1 9,8'));
  // starting over: the page's window stays hidden, the page starts the next one
  assert.deepStrictEqual(P.ended()[0], ['ended', 'relaunch']);
  assert.strictEqual(P.shown, false);
  // a crash: the page comes back and the library hears it
  process.env.FAKE_KART = 'crash';
  await k.ipc('start', {});
  delete process.env.FAKE_KART;
  await until(() => P.ended().length > 1);
  assert.strictEqual(P.ended()[1][1], 'crash');
  assert.strictEqual(P.shown, true);
  assert.ok(emitted.some(e => e.type === 'crash' && e.game === 'kart'));
  // the page closes: the game is asked to quit
  process.env.FAKE_KART = 'wait';
  await k.ipc('start', {});
  delete process.env.FAKE_KART;
  await until(() => P.said.filter(a => a[0] === 'connected').length > 2);
  k.ipc('close');
  await until(() => emitted.some(e => e.type === 'ended'));
  assert.ok(!k.running());
  assert.ok(emitted.some(e => e.type === 'close'));
  const log = fs.readFileSync(k.logFile, 'utf8');
  assert.match(log, /\[stop\] end/);
  await until(() => /asked to quit|the game ended/.test(fs.readFileSync(k.logFile, 'utf8')));
});

test('a start before the copy is built is refused', async () => {
  const { dataDir, roms, src } = setup();
  let k = null;
  const P = fakePage(() => k);
  k = createKart({ server: 'http://bot.test', dataDir, roms: { folder: roms }, sourceDir: () => src, sourceVersion: () => 'v1', log: quiet, openPage: P.open });
  k.launch({ ticket: '' });
  assert.match((await k.ipc('start', {})).error, /isn't built/);
  k.stop();
});
