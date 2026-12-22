'use strict';
// The Sims 2 on PC (src/native/sims2.js): default.xbe read from an Xbox disc image and checked; the player's copy
// made with stand-in tools (fixtures/fake-sims2-tools.js), and made again with only what an update changed; the saves
// to and from a stand-in bot.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { createSims2, readXbe, findDisc } = require('../src/native/sims2');
const { createSims2Ach } = require('../src/native/sims2ach');

const TOOLS = path.join(__dirname, 'fixtures', 'fake-sims2-tools.js');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sims2-'));

// an Xbox disc image (XDVDFS) with one file, default.xbe, at sector 48; sparse up to `size`
function fakeDisc(file, xbe, size = 70 * 1024 * 1024, base = 0) {
  const fd = fs.openSync(file, 'w');
  const vd = Buffer.alloc(2048);
  vd.write('MICROSOFT*XBOX*MEDIA', 0, 'latin1');
  vd.writeUInt32LE(40, 20); vd.writeUInt32LE(2048, 24);
  fs.writeSync(fd, vd, 0, 2048, base + 0x10000);
  const dir = Buffer.alloc(2048, 0xff);
  const name = Buffer.from('default.xbe', 'latin1');
  dir.writeUInt16LE(0, 0); dir.writeUInt16LE(0, 2); dir.writeUInt32LE(48, 4); dir.writeUInt32LE(xbe.length, 8);
  dir[12] = 0x20; dir[13] = name.length; name.copy(dir, 14);
  fs.writeSync(fd, dir, 0, 2048, base + 40 * 2048);
  fs.writeSync(fd, xbe, 0, xbe.length, base + 48 * 2048);
  fs.ftruncateSync(fd, Math.max(size, base + 48 * 2048 + xbe.length));
  fs.closeSync(fd);
}
const XBE = Buffer.from('XBEH' + 'x'.repeat(5000));
const SHA = crypto.createHash('sha1').update(XBE).digest('hex');

test('default.xbe comes off a disc image and is checked', () => {
  const d = tmp();
  fakeDisc(path.join(d, 'The Sims 2 (USA).iso'), XBE);
  assert.deepStrictEqual(readXbe(path.join(d, 'The Sims 2 (USA).iso'), SHA), XBE);
  assert.throws(() => readXbe(path.join(d, 'The Sims 2 (USA).iso')), /isn't The Sims 2 for the original Xbox \(USA\)/);
  fs.writeFileSync(path.join(d, 'other.iso'), Buffer.alloc(0x20000));
  assert.throws(() => readXbe(path.join(d, 'other.iso'), SHA), /isn't an original Xbox disc image/);
  // a full dump: the game's part at 0x18300000 (sparse)
  fakeDisc(path.join(d, 'full.img'), XBE, 0, 0x18300000);
  assert.deepStrictEqual(readXbe(path.join(d, 'full.img'), SHA), XBE);
  // the ROMs folder: the right disc among others
  assert.strictEqual(path.basename(findDisc(d, SHA)), 'The Sims 2 (USA).iso');
  assert.strictEqual(findDisc(path.join(d, 'nothing'), SHA), null);
});

function engines(root) {
  const rt = path.join(root, 'eng', 'sims2'), tc = path.join(root, 'eng', 'mingw');
  for (const d of ['recomp/xdk', 'recomp/config', 'include/core', 'lib']) fs.mkdirSync(path.join(rt, d), { recursive: true });
  fs.writeFileSync(path.join(rt, 'recomp', 'xdk', 'xapi.toml'), 'a');
  fs.writeFileSync(path.join(rt, 'recomp', 'config', 'game.toml'), 'partitions = 3');
  fs.writeFileSync(path.join(rt, 'recomp', 'xbe_recomp.exe'), 'r1');
  fs.writeFileSync(path.join(rt, 'include', 'core', 'mem.h'), 'h1');
  fs.writeFileSync(path.join(rt, 'lib', 'libsims2rt.a'), 'lib1');
  fs.writeFileSync(path.join(rt, 'sims2-native.json'), JSON.stringify({ codeKey: 'x', compile: ['-O2'], link: ['-lsims2rt'] }));
  fs.mkdirSync(tc, { recursive: true });
  fs.writeFileSync(path.join(tc, 'mingw.json'), JSON.stringify({ llvmMingw: 'test', cxx: 'bin/clang++.exe' }));
  return { rt, tc };
}

// a stand-in bot: GET/POST /api/sims2/pcsave, POST /api/ach/unlock (the achievements, kept in bot.ach)
function fakeBot(opts = {}) {
  const bot = { saved: null, posts: 0, gets: 0, ach: [] };
  bot.fetch = async (url, o = {}) => {
    assert.strictEqual(o.headers.Authorization, 'Bearer tok');
    if (url.endsWith('/api/ach/unlock')) {
      assert.strictEqual(o.method, 'POST');
      bot.ach.push(JSON.parse(o.body));
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }
    assert.ok(url.endsWith('/api/sims2/pcsave'));
    if (opts.missing) return { ok: false, status: 404, json: async () => ({}) };
    if (o.method === 'POST') {
      bot.posts++;
      bot.saved = JSON.parse(require('zlib').gunzipSync(o.body));
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }
    bot.gets++;
    return { ok: true, status: 200, json: async () => bot.saved || {} };
  };
  return bot;
}

function session(root, bot, env = {}) {
  const { rt, tc } = engines(root);
  const events = [];
  const views = [];
  const log = path.join(root, 'calls.log');
  let windowHooks = null;
  const s2 = createSims2({
    server: 'http://bot', fetch: bot.fetch, dataDir: path.join(root, 'data'),
    engineDir: n => (n === 'sims2' ? rt : tc), roms: { folder: path.join(root, 'roms') },
    xbeSha1: SHA, cpus: 2,
    tools: () => ({ cxx: [process.execPath, TOOLS, 'cxx'], recomp: [process.execPath, TOOLS, 'recomp'] }),
    runtime: exe => ({ exe: process.execPath, args: [TOOLS, 'game', exe] }),
    watchEvery: 40,
    pickDisc: async () => null,
    openWindow: hooks => { windowHooks = hooks; return { send: v => views.push(v), show() {}, hide() {}, close() { hooks.closed(); }, owns: () => false }; },
    token: async () => 'tok',
    emit: e => events.push(e)
  });
  Object.assign(process.env, { FAKE_LOG: log }, env);
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : []);
  const play = () => new Promise((resolve, reject) => {
    fs.rmSync(log, { force: true });
    const n = events.length;
    s2.launch();
    const t0 = Date.now();
    const wait = setInterval(() => {
      const end = events.slice(n).find(e => e.type === 'ended');
      const stuck = views.length && views[views.length - 1].error;
      if (end || stuck || Date.now() - t0 > 30000) { clearInterval(wait); (end ? resolve : reject)(end || new Error(stuck ? views[views.length - 1].text : 'timed out')); }
    }, 20);
  });
  return { s2, rt, tc, events, views, calls, play, hooks: () => windowHooks };
}

test('the player\'s copy is made once, and again with only what an update changed; saves go to the bot and back', async () => {
  const root = tmp();
  fs.mkdirSync(path.join(root, 'roms'));
  fakeDisc(path.join(root, 'roms', 'Sims 2.iso'), XBE);
  const bot = fakeBot();
  const S = session(root, bot, { FAKE_PARTS: '3', FAKE_CHANGE: '' });
  const kinds = () => S.calls().map(c => c[0] === 'cxx' && String(c[c.length - 1]).startsWith('@') ? 'link' : c[0]);

  // 1. first time: recompile, compile the 3 parts + the mapping + the SHA-1 file, link, play
  const end = await S.play();
  assert.strictEqual(end.code, 0);
  assert.deepStrictEqual(kinds().filter(k => k !== 'game').sort(), ['cxx', 'cxx', 'cxx', 'cxx', 'cxx', 'link', 'recomp']);
  assert.ok(kinds().includes('game'));
  assert.ok(S.s2.upToDate());
  const exe = fs.readFileSync(path.join(root, 'data', 'run', 'Sims2.exe'), 'utf8');
  assert.match(exe, /x86_recomp_0\.o/);
  assert.ok(!fs.existsSync(path.join(root, 'data', 'work', 'assets')), 'the disc\'s program is not kept');
  // the save went to the bot
  assert.strictEqual(bot.posts, 1);
  assert.strictEqual(Buffer.from(bot.saved.files['UDATA/4541038b/slot/save.bin'], 'base64').toString(), '1');

  // 2. nothing changed: straight to the game
  await S.play();
  assert.deepStrictEqual(kinds(), ['game']);
  assert.strictEqual(Buffer.from(bot.saved.files['UDATA/4541038b/slot/save.bin'], 'base64').toString(), '2');

  // 3. a new runtime library: a new link only
  fs.writeFileSync(path.join(S.rt, 'lib', 'libsims2rt.a'), 'lib2');
  assert.ok(!S.s2.upToDate());
  await S.play();
  assert.deepStrictEqual(kinds(), ['link', 'game']);

  // 4. a new recompiler that writes one part differently: that part is compiled again, nothing else
  fs.writeFileSync(path.join(S.rt, 'recomp', 'xbe_recomp.exe'), 'r2');
  process.env.FAKE_CHANGE = '1';
  await S.play();
  assert.deepStrictEqual(kinds(), ['recomp', 'cxx', 'link', 'game']);
  assert.match(S.calls().find(c => c[0] === 'cxx').join(' '), /x86_recomp_1\.o/);

  // 5. a new header: everything is compiled again
  fs.writeFileSync(path.join(S.rt, 'include', 'core', 'mem.h'), 'h2');
  await S.play();
  assert.strictEqual(kinds().filter(k => k === 'cxx').length, 5);

  // 6. another PC: the bot's saves come down before the game, then it saves on top (3)
  const root2 = tmp();
  fs.mkdirSync(path.join(root2, 'roms'));
  fakeDisc(path.join(root2, 'roms', 'disc.xiso'), XBE);
  const S2 = session(root2, bot, { FAKE_CHANGE: '' });
  await S2.play();
  assert.strictEqual(fs.readFileSync(path.join(root2, 'data', 'run', 'hdd', 'E', 'UDATA', '4541038b', 'slot', 'save.bin'), 'utf8'), '6');
  assert.strictEqual(Buffer.from(bot.saved.files['UDATA/4541038b/slot/save.bin'], 'base64').toString(), '6');
  // (5 plays on the first PC, then the second PC's on top of the bot's 5)
});

test('no disc: the window asks for one; a part that doesn\'t compile says so; an old bot keeps the saves here', async () => {
  const root = tmp();
  fs.mkdirSync(path.join(root, 'roms'));
  const bot = fakeBot({ missing: true });
  const S = session(root, bot, { FAKE_PARTS: '2', FAKE_CHANGE: '', FAKE_FAIL: 'x86_recomp_1.cpp' });
  S.s2.launch();
  await new Promise(r => setTimeout(r, 200));
  let v = S.views[S.views.length - 1];
  assert.ok(v.pick, 'asks for the disc');
  assert.match(v.text, /ROMs folder/);
  // the disc shows up: try again -> the build fails on part 1
  fakeDisc(path.join(root, 'roms', 'sims.iso'), XBE);
  S.hooks().ask('retry');
  for (let i = 0; i < 200 && !(S.views[S.views.length - 1] || {}).error; i++) await new Promise(r => setTimeout(r, 25));
  v = S.views[S.views.length - 1];
  assert.ok(v.error);
  assert.match(v.text, /didn't compile/);
  // fixed: again, and the saves stay on this PC (the bot has no route)
  delete process.env.FAKE_FAIL;
  S.hooks().ask('retry');
  for (let i = 0; i < 400 && !S.events.some(e => e.type === 'ended'); i++) await new Promise(r => setTimeout(r, 25));
  assert.ok(S.events.some(e => e.type === 'ended'));
  assert.strictEqual(bot.posts, 0);
  assert.ok(fs.existsSync(path.join(root, 'data', 'run', 'hdd', 'E', 'UDATA', '4541038b', 'slot', 'save.bin')));
});

test('achievements on PC: what the game reads goes to the bot as the browser version\'s page sends it', async () => {
  const root = tmp();
  fs.mkdirSync(path.join(root, 'roms'));
  fakeDisc(path.join(root, 'roms', 'Sims 2.iso'), XBE);
  const bot = fakeBot();
  // the title screen (12:34:56, money 0), then a lot: 11 PM with 60,000, the clock moves, a save, then a night's sleep to 3:30 AM
  const S = session(root, bot, { FAKE_PARTS: '1', FAKE_CHANGE: '', FAKE_WATCH: '12 34 56 0;23 0 0 60000;23 10 0 60000;save;x;x;x;x;x;x;x;3 30 0 60000', FAKE_STEP_MS: '60' });
  await S.play();
  delete process.env.FAKE_WATCH;
  const ids = bot.ach.map(a => a.id);
  assert.deepStrictEqual(bot.ach.filter(a => a.type === 'unlock').map(a => a.id).sort(), ['S2-1', 'S2-14', 'S2-15', 'S2-2'].sort());
  assert.deepStrictEqual(bot.ach.find(a => a.id === 'S2-5'), { type: 'add', id: 'S2-5', by: 1, goal: 7 });
  assert.ok(!ids.includes('S2-3') && !ids.includes('S2-4'));
  assert.strictEqual(ids.filter(id => id === 'S2-1').length, 1, 'once a session');
  const log = fs.readFileSync(path.join(root, 'data', 'sims2-native.log'), 'utf8');
  assert.match(log, /\[ach\] money found/);
});

test('achievements on PC: the rules, and no money ones when the money isn\'t where the browser version has it', () => {
  const got = [];
  const A = createSims2Ach({ give: id => got.push(id), count: (id, goal) => got.push(`${id}+/${goal}`) });
  let t = 1e6;
  const at = (line, dt = 1000) => { t += dt; A.line(line, t); };
  at('1 12 34 56 0');            // title: money 0 = found
  assert.strictEqual(A.money, 'ok');
  at('2 8 0 0 600000');          // a lot loads in: not a move yet
  assert.deepStrictEqual(got, []);
  at('2 8 0 0 600000');          // same seq: nothing new
  at('3 8 0 30 600000');         // the clock moved
  assert.deepStrictEqual(got.sort(), ['S2-1', 'S2-2', 'S2-3'].sort());
  got.length = 0;
  at('4 8 1 0 10'); at('5 8 1 30 0'); at('6 8 2 0 0'); at('7 8 2 30 0');
  assert.deepStrictEqual(got.filter(x => x === 'S2-4'), ['S2-4'], 'Broke after 3 s at 0');
  // Night Owl: a night slept through jumps the clock from 1 AM to 7 AM in one look
  got.length = 0;
  at('8 1 0 0 0'); at('9 7 0 0 0');
  assert.ok(got.includes('S2-15'));
  A.saved(t);
  assert.ok(got.includes('S2-14'));
  assert.ok(!createSims2Ach({ give() {}, count() {} }).onLot(t), 'no lot yet: no Safe and Sound');
  A.minute();
  assert.ok(got.includes('S2-17+/600'));

  // a build that keeps the money somewhere else: the title screen shows something there, so no money achievements
  const got2 = [];
  const B = createSims2Ach({ give: id => got2.push(id), count() {} });
  B.line('1 12 34 56 4242', 1); B.line('2 9 0 0 900000', 1000); B.line('3 9 0 30 900000', 2000);
  assert.strictEqual(B.money, 'off');
  assert.deepStrictEqual(got2, ['S2-1']);
  // garbage from a menu (no clock): nothing
  B.line('4 99 0 0 0', 3000); B.line('nonsense', 4000);
  assert.deepStrictEqual(got2, ['S2-1']);
});
