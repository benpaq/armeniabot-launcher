'use strict';
// Kingdom Hearts 358/2 Days on PC (src/native/kh.js): the cartridge laid out as the port's extractor does, and a
// whole session with a node script in place of khdays-native.exe (fixtures/fake-kh.js): settings in, the room's
// datagrams both ways, the room's next mission, the pilot, the mission end, the settings back out.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createKh, extractNds } = require('../src/native/kh');

// a tiny DS cartridge: two programs, root/a.bin and root/sub/b.bin
function fakeNds() {
  const buf = Buffer.alloc(0x500);
  buf.writeUInt32LE(0x200, 0x20); buf.writeUInt32LE(16, 0x2c);        // ARM9
  buf.write('ARM9ARM9ARM9ARM9', 0x200);
  buf.writeUInt32LE(0x210, 0x30); buf.writeUInt32LE(16, 0x3c);        // ARM7
  buf.write('ARM7ARM7ARM7ARM7', 0x210);
  const fnt = 0x220;
  const root = Buffer.from([0x05, ...Buffer.from('a.bin'), 0x83, ...Buffer.from('sub'), 0x01, 0xf0, 0x00]);
  const sub = Buffer.from([0x05, ...Buffer.from('b.bin'), 0x00]);
  buf.writeUInt32LE(16, fnt); buf.writeUInt16LE(0, fnt + 4); buf.writeUInt16LE(2, fnt + 6);
  buf.writeUInt32LE(16 + root.length, fnt + 8); buf.writeUInt16LE(1, fnt + 12); buf.writeUInt16LE(0xf000, fnt + 14);
  root.copy(buf, fnt + 16); sub.copy(buf, fnt + 16 + root.length);
  const fntSize = 16 + root.length + sub.length;
  buf.writeUInt32LE(fnt, 0x40); buf.writeUInt32LE(fntSize, 0x44);
  const fat = 0x280;
  buf.writeUInt32LE(fat, 0x48); buf.writeUInt32LE(16, 0x4c);
  buf.writeUInt32LE(0x300, fat); buf.writeUInt32LE(0x305, fat + 4); buf.write('hello', 0x300);
  buf.writeUInt32LE(0x310, fat + 8); buf.writeUInt32LE(0x313, fat + 12); buf.write('kh!', 0x310);
  return buf;
}

test('extractNds lays the cartridge out as the port does', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-x-'));
  assert.strictEqual(extractNds(fakeNds(), dir), 2);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'system', 'arm9.bin'), 'utf8'), 'ARM9ARM9ARM9ARM9');
  assert.strictEqual(fs.statSync(path.join(dir, 'system', 'header.bin')).size, 0x200);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'nitrofs', 'a.bin'), 'utf8'), 'hello');
  assert.strictEqual(fs.readFileSync(path.join(dir, 'nitrofs', 'sub', 'b.bin'), 'utf8'), 'kh!');
  assert.throws(() => extractNds(Buffer.alloc(0x400, 0xff), dir));
});

test('native KH: cartridge in parts, a session through the app\'s line, settings out', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-d-'));
  const events = [];
  let waiters = [];
  const send = ev => { events.push(ev); waiters = waiters.filter(w => !w()); };
  const until = (pred, ms = 8000) => new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timed out; got ' + JSON.stringify(events.map(e => e.t)))), ms);
    const check = () => { const e = events.find(pred); if (e) { clearTimeout(t); resolve(e); return true; } return false; };
    if (!check()) waiters.push(check);
  });
  const fixture = path.join(__dirname, 'fixtures', 'fake-kh.js');
  const kh = createKh({ dataDir, exeDir: () => dataDir, send, log: { log() {}, error() {} }, command: () => ({ exe: process.execPath, args: [fixture] }) });
  assert.ok(kh.available());

  // the cartridge, in two parts
  const sha = 'ab'.repeat(32);
  const nds = fakeNds();
  assert.strictEqual(kh.hasData(sha), false);
  assert.ok(kh.romBegin(sha, nds.length).ok);
  assert.ok(kh.romPart(0, new Uint8Array(nds.subarray(0, 0x100))).ok);
  assert.ok(kh.romPart(0x100, nds.subarray(0x100)).ok);
  assert.deepStrictEqual(kh.romEnd(), { ok: true, files: 2 });
  assert.strictEqual(kh.hasData(sha), true);
  assert.ok(fs.existsSync(path.join(dataDir, 'game', 'data', 'extracted', sha.slice(0, 16), 'nitrofs', 'sub', 'b.bin')));
  assert.ok(kh.romBegin('nope', 5000).error);

  // a datagram from the room before the game is up waits for it
  const early = Buffer.alloc(8 + 4); early.writeUInt32BE(0x0a000001, 0); early.writeUInt16BE(40001, 4); early.writeUInt16BE(33582, 6); early.write('ping', 8);
  const r = await kh.start({ KHDAYS_AUTO_MISSION: '46', KHDAYS_APP_IP: '167772162', PATH: 'not passed' }, { settings: '[video]\nscale = 2\n' });
  assert.deepStrictEqual(r, { ok: true });
  assert.ok(kh.running());
  assert.ok(kh.start({}).then ? (await kh.start({})).error : true);
  kh.net(early);
  kh.mission(47);

  await until(e => e.t === 'log' && /fake: up, ip 167772162,.*mission 46/.test(e.text));
  await until(e => e.t === 'log' && /settings \[video\]\nscale = 2/.test(e.text));
  await until(e => e.t === 'game-pilot' && e.state === 2);
  await until(e => e.t === 'log' && e.text === 'fake: mission 47');
  const hello = await until(e => e.t === 'out' && Buffer.from(e.data).subarray(8).toString() === 'hello');
  assert.ok(hello.data instanceof Uint8Array);
  const echo = await until(e => e.t === 'out' && Buffer.from(e.data).subarray(8).toString() === 'ping');
  assert.strictEqual(Buffer.from(echo.data).readUInt16BE(4), 33582);   // to/from ports swapped by the stand-in

  const endMsg = Buffer.from(early); endMsg.write('end\0', 8); kh.net(endMsg.subarray(0, 11));
  const mend = await until(e => e.t === 'game-mend');
  assert.deepStrictEqual(mend.r, [46, 0, 1, 61000, 0, 2]);
  const ended = await until(e => e.t === 'ended');
  assert.strictEqual(ended.code, 0);
  assert.strictEqual(ended.settings, '[video]\nscale = 4\n');
  assert.ok(!kh.running());
  assert.match(fs.readFileSync(kh.logFile, 'utf8'), /---- the game ended \(0\)/);
});

test('native KH: stop ends a running game; a missing program says so', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-s-'));
  const events = [];
  fs.writeFileSync(path.join(dataDir, 'default_settings.ini'), 'preset = kh2\n');
  const kh = createKh({ dataDir, exeDir: () => dataDir, send: ev => events.push(ev), command: () => ({ exe: process.execPath, args: ['-e', 'setTimeout(()=>{}, 60000)'] }) });
  assert.deepStrictEqual(await kh.start({}, { settings: '' }), { ok: true });
  // (no settings on the bot yet: the port's installer's starting ones)
  assert.strictEqual(fs.readFileSync(path.join(dataDir, 'game', 'saves', 'settings.ini'), 'utf8'), 'preset = kh2\n');
  kh.stop();
  assert.ok(!kh.running());
  assert.strictEqual(events.filter(e => e.t === 'ended').length, 1);
  assert.strictEqual(events.find(e => e.t === 'ended').why, 'stop');
  const none = createKh({ dataDir, exeDir: () => path.join(dataDir, 'nowhere') });
  assert.strictEqual(none.available(), false);
  assert.match((await none.start({})).error, /missing/);
});
