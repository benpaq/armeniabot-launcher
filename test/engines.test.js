'use strict';
// The game engines download the first time a game needs them (src/native/engines.js, 2026-12-11)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { createEngines, cleanManifest, forGame, ENGINES } = require('../src/native/engines');

function makeZip(files) {
  const yazl = require('yazl');
  const z = new yazl.ZipFile();
  for (const [name, text] of Object.entries(files)) z.addBuffer(Buffer.from(text), name);
  z.end();
  return new Promise(resolve => { const parts = []; z.outputStream.on('data', d => parts.push(d)).on('end', () => resolve(Buffer.concat(parts))); });
}
function serve(routes) {
  return new Promise(resolve => {
    const hits = [];
    const s = http.createServer((req, res) => {
      hits.push(req.url);
      const body = routes[req.url];
      if (!body) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'Content-Length': body.length }); res.end(body);
    });
    s.listen(0, '127.0.0.1', () => resolve({ s, hits, base: `http://127.0.0.1:${s.address().port}` }));
  });
}
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'eng-'));

test('every PC port with an engine of its own is in the list', () => {
  assert.deepStrictEqual(forGame('crystal'), ['love']);
  assert.deepStrictEqual(forGame('waddle'), ['ruffle']);
  assert.deepStrictEqual(forGame('quest64'), ['q64']);
  assert.deepStrictEqual(forGame('kh'), ['kh']);
  assert.deepStrictEqual(forGame('rogue'), []);
  assert.ok(ENGINES.q64.include.test('bin/q64host.dll') && ENGINES.q64.include.test('angle/libEGL.dll') && !ENGINES.q64.include.test('icon.png'));
  assert.ok(ENGINES.love.include.test('love.exe') && ENGINES.love.include.test('license.txt') && !ENGINES.love.include.test('readme.txt'));
});

test('the manifest only keeps engines it knows, with a version, https url, size and sha256', () => {
  const ok = { version: 'abcdef012345', url: 'https://github.com/x/y/releases/download/t/love.zip', size: 10, sha256: 'a'.repeat(64) };
  const m = cleanManifest({ engines: { love: ok, nope: ok, ruffle: { ...ok, url: 'ftp://x' }, kh: { ...ok, version: 'zz' } } });
  assert.deepStrictEqual(Object.keys(m), ['love']);
});

test('an engine downloads once, checked, into userData/engines/<name>/<version>, and an old version goes', async () => {
  const zip = await makeZip({ 'love.exe': 'MZ fake', 'SDL2.dll': 'dll', 'license.txt': 'zlib' });
  const { s, hits, base } = await serve({ '/love.zip': zip });
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'love', '000000000000'), { recursive: true });   // an older build's
  const changes = [];
  const eng = createEngines({
    dir, net: { fetch }, packaged: true, repoNative: '/nowhere', resourcesNative: path.join(dir, 'res'),
    manifest: { engines: { love: { version: '111111111111', url: `${base}/love.zip`, size: zip.length, sha256: sha(zip) } } },
    onChange: n => changes.push(n)
  });
  assert.strictEqual(eng.ready('love'), false);
  assert.strictEqual(eng.possible('love'), true);
  assert.strictEqual(eng.possible('ruffle'), false);
  const [a, b] = await Promise.all([eng.ensureFor('crystal'), eng.ensureFor('boundless')]);   // (one download for both)
  assert.strictEqual(a, b);
  const where = path.join(dir, 'love', '111111111111');
  assert.strictEqual(eng.where('love'), where);
  assert.strictEqual(fs.readFileSync(path.join(where, 'love.exe'), 'utf8'), 'MZ fake');
  assert.ok(!fs.existsSync(path.join(dir, 'love', '000000000000')));
  assert.strictEqual(hits.length, 1);
  assert.ok(changes.includes('love'));
  assert.deepStrictEqual(eng.stateFor('crystal'), { busy: false, progress: 0, error: '' });
  await eng.ensure('love');
  assert.strictEqual(hits.length, 1);
  s.close();
});

test('a damaged download is refused, said on the game, and tried again next time', async () => {
  const zip = await makeZip({ 'ruffle.exe': 'MZ' });
  const { s, hits, base } = await serve({ '/r.zip': zip });
  const dir = tmp();
  const eng = createEngines({
    dir, net: { fetch }, packaged: true, repoNative: '/nowhere', resourcesNative: path.join(dir, 'res'), log: { error() {} },
    manifest: { engines: { ruffle: { version: '222222222222', url: `${base}/r.zip`, size: zip.length, sha256: 'b'.repeat(64) } } }
  });
  await assert.rejects(eng.ensureFor('waddle'), /damaged/);
  assert.strictEqual(eng.ready('ruffle'), false);
  assert.match(eng.stateFor('waddle').error, /damaged/);
  await assert.rejects(eng.ensure('ruffle'), /damaged/);
  assert.strictEqual(hits.length, 2);
  s.close();
});

test('run from source, the repo\'s own native/ folder is used and nothing downloads', async () => {
  const eng = createEngines({ dir: tmp(), net: { fetch: () => { throw new Error('no'); } }, packaged: false, repoNative: '/repo/native', resourcesNative: '/res', manifest: {} });
  assert.strictEqual(eng.where('kh'), path.join('/repo/native', 'kh/bin'));
  assert.strictEqual(eng.ready('q64'), true);
  await eng.ensureFor('quest64');
});

test('an app that still has an engine inside it uses that one', () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'res', 'ruffle'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'res', 'ruffle', 'ruffle.exe'), 'MZ');
  const eng = createEngines({ dir, net: { fetch }, packaged: true, repoNative: '/nowhere', resourcesNative: path.join(dir, 'res'), manifest: {} });
  assert.strictEqual(eng.where('ruffle'), path.join(dir, 'res', 'ruffle'));
  assert.strictEqual(eng.ready('love'), false);
});

test('the runtime key ignores the app.asar hash and PE checksum electron-builder writes into the .exe', () => {
  const { normalized } = require('../scripts/runtime-key');
  const exe = (asarHash, sum) => {
    const b = Buffer.alloc(0x400, 0);
    b.write('MZ', 0, 'latin1'); b.writeUInt32LE(0x80, 0x3c); b.writeUInt32LE(0x00004550, 0x80); b.writeUInt32LE(sum, 0x80 + 24 + 64);
    b.write(`[{"file":"resources\\\\app.asar","alg":"SHA256","value":"${asarHash}"}]`, 0x200, 'latin1');
    return b;
  };
  const a = normalized(exe('a'.repeat(64), 111), 'x.exe');
  const b = normalized(exe('b'.repeat(64), 222), 'x.exe');
  assert.ok(a.equals(b));
  assert.ok(!normalized(exe('a'.repeat(64), 1), 'x.dll').equals(normalized(exe('b'.repeat(64), 1), 'x.dll')));
});
