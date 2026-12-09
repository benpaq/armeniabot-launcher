const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { cleanCatalog, safeRel, createPacks } = require('../src/packs');

const SHA = 'a'.repeat(64);
test('only well-formed games get into the list', () => {
  const c = cleanCatalog({ games: {
    daily: { builtin: true },
    kart: { version: 2, prefix: '/kart/', url: 'https://x/kart.zip', size: 10, sha256: SHA },
    bad1: { version: 0, prefix: '/a/', url: 'https://x', size: 1, sha256: SHA },
    bad2: { version: 1, prefix: '/../', url: 'https://x', size: 1, sha256: SHA },
    bad3: { version: 1, prefix: '/a/', url: 'http://evil.example/a.zip', size: 1, sha256: SHA },
    'Bad Id': { builtin: true }
  } });
  assert.deepStrictEqual(Object.keys(c).sort(), ['daily', 'kart']);
});

test('pack paths cannot leave their folder', () => {
  assert.strictEqual(safeRel('js/a.js'), 'js/a.js');
  assert.strictEqual(safeRel('./js//a.js'), 'js/a.js');
  assert.strictEqual(safeRel('../a.js'), null);
  assert.strictEqual(safeRel('C:/a.js'), null);
});

test('installed files are found; pages and other paths are not', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'packs-'));
  fs.mkdirSync(path.join(dir, 'games', 'kart', '2', 'js'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'games', 'kart', '2', 'js', 'a.js'), 'x');
  fs.writeFileSync(path.join(dir, 'games', 'kart', '2', 'index.html'), 'x');
  fs.writeFileSync(path.join(dir, 'games', 'installed.json'), JSON.stringify({ kart: { version: 2, prefix: '/kart/' } }));
  const p = createPacks({ dir, net: null, bundled: { games: { kart: { version: 2, prefix: '/kart/', url: 'https://x/k.zip', size: 1, sha256: SHA } } }, catalogUrl: '' });
  assert.ok(p.fileFor('/kart/js/a.js').endsWith(path.join('kart', '2', 'js', 'a.js')));
  assert.strictEqual(p.fileFor('/kart/index.html'), null, 'pages come from the bot');
  assert.strictEqual(p.fileFor('/kart/js/missing.js'), null);
  assert.strictEqual(p.fileFor('/kart/%2e%2e/installed.json'), null);
  assert.strictEqual(p.fileFor('/other/js/a.js'), null);
  assert.deepStrictEqual(p.state('kart').installed, true);
  assert.deepStrictEqual(p.state('nope'), { ported: false });
  p.uninstall('kart');
  assert.strictEqual(p.fileFor('/kart/js/a.js'), null);
  assert.ok(!fs.existsSync(path.join(dir, 'games', 'kart')));
});

test('an old pack of a game that plays from the bot now is not used, and nothing needs serving', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'packs-'));
  fs.mkdirSync(path.join(dir, 'games', 'kart', '2', 'js'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'games', 'kart', '2', 'js', 'a.js'), 'x');
  fs.writeFileSync(path.join(dir, 'games', 'installed.json'), JSON.stringify({ kart: { version: 2, prefix: '/kart/' } }));
  const asPack = createPacks({ dir, net: null, bundled: { games: { kart: { version: 2, prefix: '/kart/', url: 'https://x/k.zip', size: 1, sha256: SHA } } }, catalogUrl: '' });
  assert.strictEqual(asPack.serving(), true);
  const online = createPacks({ dir, net: null, bundled: { games: { kart: { builtin: true, online: true, rom: true } } }, catalogUrl: '' });
  assert.strictEqual(online.serving(), false);
  assert.strictEqual(online.fileFor('/kart/js/a.js'), null);
  const none = createPacks({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'packs-')), net: null, bundled: { games: { daily: { builtin: true } } }, catalogUrl: '' });
  assert.strictEqual(none.serving(), false);
});

test('online games: INSTALL only adds them to this PC, nothing is downloaded', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'packs-'));
  const net = { fetch: () => { throw new Error('nothing should be fetched'); } };
  const bundled = { games: { rogue: { builtin: true, online: true, title: 'PokéRogue' }, daily: { builtin: true } } };
  const p = createPacks({ dir, net, bundled, catalogUrl: '' });
  assert.deepStrictEqual(cleanCatalog(bundled).rogue, { id: 'rogue', online: true, title: 'PokéRogue', rom: false, nativeOff: false });
  assert.strictEqual(p.state('rogue').installed, false);
  assert.strictEqual(p.state('rogue').online, true);
  assert.strictEqual((await p.install('rogue')).installed, true);
  assert.strictEqual(p.fileFor('/rogue/assets/a.js'), null, 'still served by the bot');
  const again = createPacks({ dir, net, bundled, catalogUrl: '' });
  assert.strictEqual(again.state('rogue').installed, true, 'remembered after a restart');
  assert.strictEqual(again.uninstall('rogue').installed, false);
  assert.strictEqual(p.state('daily').installed, true, 'built-in games are always there');
});

test('native ports: state says native while the app has one, unless packs.json or the player switches it off', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'packs-'));
  const net = { fetch: () => { throw new Error('nothing should be fetched'); } };
  let browser = false;
  const bundled = { games: { crystal: { builtin: true, online: true, rom: true, title: 'Procedural Crystal' }, rogue: { builtin: true, online: true } } };
  const native = (id, g) => id === 'crystal' && !(g && g.nativeOff) && !browser;
  const p = createPacks({ dir, net, bundled, catalogUrl: '', native });
  assert.strictEqual(p.state('crystal').native, true);
  assert.strictEqual(p.state('rogue').native, false);
  browser = true;
  assert.strictEqual(p.state('crystal').native, false, 'the player picked the browser version');
  browser = false;
  const off = createPacks({ dir, net, bundled: { games: { crystal: { builtin: true, online: true, native: false } } }, catalogUrl: '', native });
  assert.strictEqual(off.state('crystal').native, false, 'packs.json "native": false');
  const broken = createPacks({ dir, net, bundled, catalogUrl: '', native: () => { throw new Error('no'); } });
  assert.strictEqual(broken.state('crystal').native, false);
});
