'use strict';
// Pokémon Boundless's app side (src/native/boundless.js): the ROMs folder by SHA-1, and a whole session with a
// stand-in page window and a stand-in game
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { romIndex, romRead, zipEntries, zipRead, createBoundless, SAVE_PREFIX } = require('../src/native/boundless');

const sha1 = b => crypto.createHash('sha1').update(b).digest('hex');
function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) { c = (crc ^ buf[n]) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; }
  return (crc ^ 0xffffffff) >>> 0;
}
// a .zip the way Windows and 7-Zip make them: each file stored (0) or deflated (8)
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
const rom = seed => { const b = Buffer.alloc(1024 * 1024 + 512); for (let i = 0; i < b.length; i++) b[i] = (i * seed + (i >> 9)) & 0xff; return b; };

test('ROMs in the ROMs folder are found by their SHA-1: a .gba, or one inside a .zip (stored or deflated)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'roms-'));
  const a = rom(3), b = rom(5), c = rom(7);
  fs.writeFileSync(path.join(dir, 'FireRed.gba'), a);
  fs.writeFileSync(path.join(dir, 'hacks.zip'), makeZip([{ name: 'readme.txt', method: 0, data: Buffer.from('hi') }, { name: 'RR/Radical Red.gba', method: 8, data: b }]));
  fs.writeFileSync(path.join(dir, 'stored.zip'), makeZip([{ name: 'x.gba', method: 0, data: c }]));
  fs.writeFileSync(path.join(dir, 'small.gba'), Buffer.from('not a rom'));
  const zip = fs.readFileSync(path.join(dir, 'hacks.zip'));
  assert.deepStrictEqual(zipEntries(zip).map(e => e.name), ['readme.txt', 'RR/Radical Red.gba']);
  assert.ok(zipRead(zip, zipEntries(zip)[1]).equals(b));
  const cache = path.join(dir, 'cache', 'rom-index.json');
  const idx = romIndex(dir, cache);
  assert.deepStrictEqual(Object.keys(idx).sort(), [sha1(a), sha1(b), sha1(c)].sort());
  assert.deepStrictEqual(idx[sha1(b)], { name: 'hacks.zip', inner: 'RR/Radical Red.gba' });
  assert.ok(romRead(dir, idx[sha1(b)]).equals(b));
  assert.ok(romRead(dir, idx[sha1(a)]).equals(a));
  // the second look reads nothing again (the cache knows each file by name, size and time)
  assert.ok(fs.existsSync(cache));
  assert.deepStrictEqual(romIndex(dir, cache), idx);
});

test('a whole session: the page\'s files, its buttons, the windows, Poképile, the end', async () => {
  const http = require('http');
  const { sha20 } = require('../src/native/gamefiles');
  const blob = Buffer.from('print("hi")\n');
  const pkg = { name: 'game.data', uuid: sha20(blob), size: blob.length, files: [['main.lua', 0, blob.length]] };
  const srv = http.createServer((req, res) => {
    const p = new URL(req.url, 'http://x').pathname.replace(/^\/boundless\//, '');
    if (p === 'game.js') return res.end(`var PACKAGES = ${JSON.stringify([pkg])};\n`);
    if (p === 'game.data') return res.end(blob);
    res.writeHead(404); res.end();
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const shim = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-'));
  fs.writeFileSync(path.join(shim, 'conf.lua'), '-- native\n');
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-'));
  const roms = fs.mkdtempSync(path.join(os.tmpdir(), 'blroms-'));
  const fr = rom(11);
  fs.writeFileSync(path.join(roms, 'fr.gba'), fr);
  const events = [], sent = [], calls = [];
  let opened = null, closedCb = null, ended;
  const done = new Promise(r => (ended = r));
  const page = {
    send: (ch, ...a) => sent.push([ch, ...a]), show: top => calls.push('show' + (top ? ' top' : '')), hide: () => calls.push('hide'),
    close: () => { calls.push('close'); page.dead = true; }, isDestroyed: () => !!page.dead, owns: s => s === 'PAGE'
  };
  const b = createBoundless({
    server: `http://127.0.0.1:${srv.address().port}`, fetch: globalThis.fetch, dataDir: data, shimDir: [shim],
    runtime: () => ({ exe: process.execPath, args: [path.join(__dirname, 'fixtures', 'fake-boundless.js')] }),
    saveRoot: () => data, roms: { folder: roms },
    openPage: (url, o) => { opened = url; closedCb = o.closed; return page; },
    emit: e => { events.push(e); if (e.type === 'ended') ended(); }, log: { info() {}, warn() {}, error() {} }
  });
  const ticket = '1234567890.99.sig';
  assert.deepStrictEqual(b.launch({ ticket }), { ok: true });
  assert.match(opened, /\/boundless\/\?t=1234567890\.99\.sig&native=1$/);
  assert.strictEqual(typeof closedCb, 'function');
  assert.ok(b.owns('PAGE') && !b.owns('OTHER'));

  // the page: its files (into the box for the game, or the player's save folder), a ROM by its SHA-1
  assert.deepStrictEqual(b.ipc('fs', 'write', '/tmp/coop_world', Buffer.from('WORLD')), { value: true });
  assert.strictEqual(b.ipc('fs', 'read', '/tmp/coop_world').value.toString(), 'WORLD');
  assert.strictEqual(b.ipc('fs', 'read', '/tmp/nothing').error, 'ENOENT');
  assert.strictEqual(b.ipc('fs', 'read', '/etc/passwd').error, 'EACCES');
  assert.strictEqual(b.ipc('fs', 'read', '/tmp/../x').error, 'EACCES');
  b.ipc('fs', 'write', SAVE_PREFIX + '/g3link_lobby.lua', Buffer.from('return {}'));
  const saveDir = path.join(data, 'armeniabot-boundless-1234567890');
  assert.strictEqual(fs.readFileSync(path.join(saveDir, 'g3link_lobby.lua'), 'utf8'), 'return {}');
  // (the game names some files by the real save folder: the same file)
  assert.strictEqual(b.ipc('fs', 'read', saveDir.replace(/\\/g, '/') + '/g3link_lobby.lua').value.toString(), 'return {}');
  assert.ok(b.ipc('fs', 'readdir', SAVE_PREFIX).value.includes('g3link_lobby.lua'));
  assert.ok(b.ipc('rom', sha1(fr)).equals(fr));
  assert.strictEqual(b.ipc('rom', 'f'.repeat(40)), null);

  // the start (every page load: the box starts empty): the game is made ready and started; it waits for go
  b.ipc('start');
  b.ipc('fs', 'write', '/tmp/coop_world', Buffer.from('WORLD'));
  b.ipc('go');
  await new Promise((r, j) => { const t0 = Date.now(); const i = setInterval(() => { if (sent.some(s => s[0] === 'boundless:button')) { clearInterval(i); r(); } else if (Date.now() - t0 > 15000) { clearInterval(i); j(new Error('the game never pressed a button')); } }, 50); });
  assert.deepStrictEqual(sent.filter(s => s[0] === 'boundless:button'), [['boundless:button', 'look-btn']], 'only a real button id');
  assert.strictEqual(b.ipc('fs', 'read', '/tmp/sd_req').value.toString(), '{"op":"turn","id":1}', 'the game\'s Showdown request, for the page');
  assert.ok(events.some(e => e.type === 'pile' && e.what === 'open' && e.nonce === '7'));
  assert.ok(events.some(e => e.type === 'state' && e.state === 'running'));
  // the windows: playing = the page out of sight, the game in front; a card = the page on top
  b.ipc('view', 'game');
  b.ipc('view', 'card');
  await new Promise(r => setTimeout(r, 300));
  assert.deepStrictEqual(calls.slice(0, 2), ['hide', 'show top']);

  // stepping into another game: the game starts again by itself and the page reloads; the page's go can come
  // while its start is still checking the files. The game is never started a second time (that one waited
  // for a go that never came: the PC app's "crash" crossing games)
  const waitFor = (what, f) => new Promise((r, j) => { const t0 = Date.now(); const i = setInterval(() => { if (f()) { clearInterval(i); r(); } else if (Date.now() - t0 > 15000) { clearInterval(i); j(new Error(what)); } }, 50); });
  const logNow = () => fs.readFileSync(b.logFile, 'utf8');
  const count = re => (logNow().match(re) || []).length;
  b.ipc('fs', 'write', '/tmp/cross_now', Buffer.from('1'));
  await waitFor('the page was never told to reload', () => sent.some(s => s[0] === 'boundless:link' && s[1] === 'pcgweb:quit'));
  await waitFor('the game never came back', () => count(/\[line\] the game is in/g) >= 2);
  b.ipc('start');
  b.ipc('go');
  await waitFor('the game never got its go after crossing', () => count(/ seen \{/g) >= 2);
  await new Promise(r => setTimeout(r, 1500));
  assert.doesNotMatch(logNow(), /the game starts again\n/, 'not restarted a second time');
  assert.match(logNow(), /the game came back by itself/);
  assert.strictEqual(count(/\[line\] the game is in/g), 2);
  assert.strictEqual(b.running(), true);

  // the app closes: the page is asked to save first; then as START > QUIT (the page saved): everything closes
  const asks = () => sent.filter(s => s[0] === 'boundless:link' && s[1] === 'pcgweb:close').length;
  const before = asks();
  b.stop(); b.stop();
  assert.strictEqual(asks(), before + 1);
  assert.strictEqual(b.running(), true, 'not cut off');
  b.ipc('close');
  let timer;
  await Promise.race([done, new Promise((r, j) => { timer = setTimeout(() => j(new Error('the session never ended')), 15000); })]);
  clearTimeout(timer);
  srv.close();
  const log = fs.readFileSync(b.logFile, 'utf8');
  const seen = JSON.parse(/seen (\{.*\})/.exec(log)[1]);
  assert.strictEqual(seen.world, 'WORLD');
  assert.strictEqual(seen.identity, 'armeniabot-boundless-1234567890');
  assert.match(log, /window front/);
  assert.ok(calls.includes('close'));
  const types = events.map(e => e.type);
  assert.ok(types.indexOf('close') < types.indexOf('ended'));
  assert.strictEqual(b.running(), false);
});
