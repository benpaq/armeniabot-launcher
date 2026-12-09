'use strict';
// Quest 64's native port (src/native/quest64.js + q64-preload.js + native/quest64/src): the ROMs folder search in
// every N64 byte order, the host's wiring, and (where the emulator is built: native/quest64/bin, or
// ARMENIABOT_Q64_BIN) the real emulator, loaded with koffi as the window's preload does, running a tiny made-up
// cartridge: GPU context (ANGLE on Windows, WARP when there's no GPU), its memory in our ArrayBuffer, savestates,
// rollback snapshots and the same result twice. Q64_REQUIRE=1 (CI) fails instead of skipping when it isn't built.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { findRom, toZ64, binaries, createQuest64 } = require('../src/native/quest64');

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) { c = (crc ^ buf[n]) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; }
  return (crc ^ 0xffffffff) >>> 0;
}
function makeZip(files) {
  const locals = [], centrals = [];
  let at = 0;
  for (const f of files) {
    const name = Buffer.from(f.name), body = f.method === 8 ? zlib.deflateRawSync(f.data) : f.data;
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(f.method, 8); lh.writeUInt32LE(crc32(f.data), 14);
    lh.writeUInt32LE(body.length, 18); lh.writeUInt32LE(f.data.length, 22); lh.writeUInt16LE(name.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(f.method, 10); ch.writeUInt32LE(crc32(f.data), 16);
    ch.writeUInt32LE(body.length, 20); ch.writeUInt32LE(f.data.length, 24); ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(at, 42);
    locals.push(lh, name, body); centrals.push(ch, name);
    at += 30 + name.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...locals, cd, end]);
}

const { cart } = require('./fixtures/q64-cart');
const swap16 = b => { const o = Buffer.alloc(b.length); for (let i = 0; i < b.length; i += 2) { o[i] = b[i + 1]; o[i + 1] = b[i]; } return o; };
const swap32 = b => { const o = Buffer.alloc(b.length); for (let i = 0; i < b.length; i += 4) { o[i] = b[i + 3]; o[i + 1] = b[i + 2]; o[i + 2] = b[i + 1]; o[i + 3] = b[i]; } return o; };
const sha1 = b => crypto.createHash('sha1').update(b).digest('hex');

test('toZ64 turns .v64 and .n64 byte orders into .z64; anything else is not a cartridge', () => {
  const z = cart(3);
  assert.ok(toZ64(z).equals(z));
  assert.ok(toZ64(swap16(z)).equals(z));
  assert.ok(toZ64(swap32(z)).equals(z));
  assert.strictEqual(toZ64(Buffer.alloc(0x2000, 7)), null);
  assert.strictEqual(toZ64(Buffer.alloc(10)), null);
});

test('the ROMs folder: Quest 64 by its SHA-1 as .z64/.n64/.v64 or inside a .zip; remembered by name, size and date', () => {
  const z = cart(5), want = sha1(z);
  const cases = [
    ['Quest 64 (USA).z64', z], ['q.n64', swap32(z)], ['q.v64', swap16(z)],
    ['Quest 64 (USA).zip', makeZip([{ name: 'readme.txt', method: 0, data: Buffer.from('hi') }, { name: 'Quest 64 (USA).z64', method: 8, data: z }])]
  ];
  for (const [name, data] of cases) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'q64roms-'));
    fs.writeFileSync(path.join(dir, 'other.z64'), cart(9));
    fs.writeFileSync(path.join(dir, name), data);
    const cache = path.join(dir, 'idx', 'rom-index.json');
    const hit = findRom(dir, cache, want);
    assert.ok(hit, name);
    assert.ok(hit.data.equals(z), name);
    assert.match(hit.name, /\.(z64|n64|v64)$/);
    const idx = JSON.parse(fs.readFileSync(cache, 'utf8'));
    assert.strictEqual(Object.keys(idx).length, 2);
    // the second look reads the index, and still gives the bytes
    const again = findRom(dir, cache, want);
    assert.ok(again && again.data.equals(z));
  }
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'q64roms-'));
  fs.writeFileSync(path.join(empty, 'other.z64'), cart(9));
  assert.strictEqual(findRom(empty, path.join(empty, 'i.json'), want), null);
  assert.strictEqual(findRom(path.join(empty, 'nope'), path.join(empty, 'j.json'), want), null);
});

test('launch needs the bot\'s pass and the emulator; the window\'s questions are answered only while it is open', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'q64host-'));
  const bin = path.join(dir, 'bin'); fs.mkdirSync(bin);
  const events = [];
  let opened = null, hooks = null;
  const g = createQuest64({
    server: 'https://play.example', dataDir: path.join(dir, 'data'), binDir: bin, roms: { folder: path.join(dir, 'roms') },
    openWindow: (url, h) => { opened = url; hooks = h; return { show() {}, close() { h.closed(); }, owns: s => s === 'me' }; },
    emit: e => events.push(e)
  });
  assert.strictEqual(g.has(), false);
  const b = binaries(bin);
  fs.writeFileSync(b.host, ''); fs.writeFileSync(b.core, '');
  assert.strictEqual(g.has(), true);
  assert.throws(() => g.launch({ ticket: 'nope' }), /pass/);
  assert.strictEqual(g.ipc('info'), null);
  const pass = 'ab'.repeat(24);
  assert.deepStrictEqual(g.launch({ ticket: pass }), { ok: true });
  assert.strictEqual(opened, 'https://play.example/q64/?native=1');
  assert.ok(g.owns('me') && !g.owns('other'));
  const info = g.ipc('info');
  assert.strictEqual(info.pass, pass);
  assert.strictEqual(info.core, b.core);
  assert.strictEqual(g.ipc('rom'), null);
  assert.deepStrictEqual(g.launch({ ticket: pass }), { ok: true, already: true });
  hooks.shown();
  assert.ok(events.some(e => e.state === 'running'));
  assert.strictEqual(g.ipc('back'), true);
  assert.ok(events.some(e => e.type === 'library') && events.some(e => e.type === 'ended'));
  assert.strictEqual(g.running(), false);
  assert.strictEqual(g.ipc('info'), null);
});

test('host.js lists Quest 64 as a native port that is not a LÖVE game', () => {
  const host = require('../src/native/host');
  assert.ok(host.PORTS.includes('quest64'));
  assert.ok(host.NOT_LOVE.has('quest64'));
});

// ---- the real emulator --------------------------------------------------------------------------------------------
const BIN = process.env.ARMENIABOT_Q64_BIN || path.join(__dirname, '..', 'native', 'quest64', 'bin');
const built = fs.existsSync(binaries(BIN).host) && fs.existsSync(binaries(BIN).core);
if (!built && process.env.Q64_REQUIRE === '1') test('the Quest 64 emulator is built', () => assert.fail(`no emulator in ${BIN}`));

test('the real emulator runs a cartridge inside our memory, with savestates and rollback', { skip: !built && 'the emulator is not built here' }, () => {
  const koffi = require('koffi');
  if (process.platform === 'win32') {
    const angle = path.dirname(require('electron'));   // the libEGL.dll / libGLESv2.dll the app ships
    // (their own DLLs beside them are found from the exe's folder in the app; node.exe lives elsewhere, so: PATH)
    process.env.PATH = `${angle};${process.env.PATH}`;
    for (const n of ['libGLESv2.dll', 'libEGL.dll']) koffi.load(path.join(angle, n));
  }
  const b = binaries(BIN);
  const L = koffi.load(b.host);
  const f = s => L.func(s);
  const q = {
    open: f('int q64_open(const char*, const char*, const char*, const char*)'),
    option: f('int q64_option(const char*, const char*)'),
    memNeed: f('uint32_t q64_mem_need()'), memOffset: f('uint32_t q64_mem_offset(uint32_t)'),
    load: f('int q64_load(const char*, const void*, uint32_t, void*, uint32_t, const void*, uint32_t)'),
    glInfo: f('const char* q64_gl_info()'),
    run: f('int q64_run()'),
    stateSize: f('uint32_t q64_state_size()'), stateSave: f('uint32_t q64_state_save(void*, uint32_t)'), stateLoad: f('int q64_state_load(const void*, uint32_t)'),
    rbInit: f('int q64_rb_init(int)'), rbSave: f('int q64_rb_save(int)'), rbLoad: f('int q64_rb_load(int)'),
    setSize: f('int q64_set_size(int, int)'),
    close: f('void q64_close()')
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'q64run-'));
  const logFile = path.join(dir, 'core.log');
  const show = () => (fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').slice(-3000) : '(no log)');
  try {
    assert.strictEqual(q.open(b.core, dir, dir, logFile), 1, show());
    const need = q.memNeed();
    assert.ok(need >= 8 * 1024 * 1024, `memory ${need}`);
    const mem = new ArrayBuffer(need), heap = new Uint8Array(mem);
    const rom = cart(7);
    const rate = q.load('test.z64', rom, rom.length, mem, need, null, 0);
    assert.ok(rate > 0, `load ${rate}\n${show()}`);
    console.log(`# ${q.glInfo()}`);
    // the cartridge is in our memory where the page expects it
    const cartAt = q.memOffset(1);
    assert.ok(Buffer.from(heap.buffer, cartAt, 16).equals(rom.subarray(0, 16)), 'cartridge at its offset');
    const rdram = q.memOffset(0);
    // RDRAM is little-endian words: the counter at 0x00100000
    const counter = () => new DataView(mem).getUint32(rdram + 0x100000, true);
    for (let i = 0; i < 30; i++) q.run();
    const c30 = counter();
    assert.ok(c30 > 0 && c30 % 7 === 0, `the cartridge's loop ran (${c30})\n${show()}`);
    // savestate, run on, load: back to the same count; running again gives the same count (deterministic)
    const st = Buffer.alloc(q.stateSize());
    const n = q.stateSave(st, st.length);
    assert.ok(n > 8 * 1024 * 1024 && st.subarray(0, 7).toString() === 'RASTATE', 'RetroArch savestate');
    for (let i = 0; i < 20; i++) q.run();
    const c50 = counter();
    assert.ok(c50 > c30);
    assert.strictEqual(q.stateLoad(st, n), 1);
    assert.ok(Math.abs(counter() - c30) <= 7 * 8, `back to the saved count (${counter()} vs ${c30})`);   // (the core saves at its next stop)
    for (let i = 0; i < 20; i++) q.run();
    assert.strictEqual(counter(), c50, 'the same 20 frames give the same result');
    // rollback snapshots (the page's netcode)
    if (q.rbInit(4) === 1) {
      assert.strictEqual(q.rbSave(0), 1);
      const at = counter();
      for (let i = 0; i < 5; i++) q.run();
      assert.notStrictEqual(counter(), at);
      assert.ok(q.rbLoad(0) >= 0);
      assert.strictEqual(counter(), at);
    }
    // dynamic resolution
    assert.strictEqual(q.setSize(320, 240), 1);
    for (let i = 0; i < 3; i++) q.run();
  } finally {
    q.close();
  }
});
