'use strict';
// The Steam Deck build (2026-12-16): telling a Deck and Gaming Mode apart (deck.js), Add to Steam's shortcuts.vdf and
// pictures (steam.js), the Linux engines (engines.js spec) and the AppImage update (updater.js).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const deck = require('../src/deck');
const steam = require('../src/steam');
const { spec } = require('../src/native/engines');
const { looksRightLinux, pick } = require('../src/updater');

const fakeFiles = map => ({ readFileSync: f => { if (f in map) return map[f]; throw new Error('ENOENT'); } });

test('deck.detect: a Steam Deck (LCD and OLED), SteamOS, Gaming Mode, started by Steam, and the overrides', () => {
  const lcd = fakeFiles({ '/sys/devices/virtual/dmi/id/board_vendor': 'Valve\n', '/sys/devices/virtual/dmi/id/product_name': 'Jupiter\n', '/etc/os-release': 'NAME="SteamOS"\nID=steamos\n' });
  let d = deck.detect({ env: {}, platform: 'linux', files: lcd });
  assert.deepStrictEqual([d.deck, d.model, d.steamos, d.gamingMode, d.steam], [true, 'LCD', true, false, false]);
  const oled = fakeFiles({ '/sys/devices/virtual/dmi/id/board_vendor': 'Valve', '/sys/devices/virtual/dmi/id/product_name': 'Galileo' });
  d = deck.detect({ env: { SteamGamepadUI: '1', SteamGameId: '123' }, platform: 'linux', files: oled });
  assert.deepStrictEqual([d.deck, d.model, d.gamingMode, d.steam], [true, 'OLED', true, true]);
  // an ordinary Linux PC; then Steam's own SteamDeck=1, gamescope's desktop name, and our test switches
  const pc = fakeFiles({ '/sys/devices/virtual/dmi/id/board_vendor': 'ASUSTeK', '/sys/devices/virtual/dmi/id/product_name': 'ROG' });
  assert.strictEqual(deck.detect({ env: {}, platform: 'linux', files: pc }).deck, false);
  assert.strictEqual(deck.detect({ env: { SteamDeck: '1' }, platform: 'linux', files: pc }).deck, true);
  assert.strictEqual(deck.detect({ env: { XDG_CURRENT_DESKTOP: 'gamescope' }, platform: 'linux', files: pc }).gamingMode, true);
  assert.strictEqual(deck.detect({ env: { ARMENIABOT_DECK: '0' }, platform: 'linux', files: lcd }).deck, false);
  assert.strictEqual(deck.detect({ env: { ARMENIABOT_GAMING_MODE: '1' }, platform: 'linux', files: pc }).gamingMode, true);
  // Windows: never
  d = deck.detect({ env: { SteamDeck: '1' }, platform: 'win32', files: lcd });
  assert.deepStrictEqual([d.linux, d.deck, d.gamingMode], [false, false, false]);
});

test('deck.plan: Gaming Mode = full screen, Big Picture, keyboard, X11, no Add to Steam offer', () => {
  assert.deepStrictEqual(deck.plan({ linux: true, deck: true, gamingMode: true, steam: true }), { fullScreen: true, bigPicture: true, keyboard: true, x11: true, offerSteam: false });
  assert.deepStrictEqual(deck.plan({ linux: true, deck: true, gamingMode: false, steam: false }), { fullScreen: true, bigPicture: true, keyboard: false, x11: false, offerSteam: true });
  assert.deepStrictEqual(deck.plan({ linux: true, deck: false, gamingMode: false, steam: false }), { fullScreen: false, bigPicture: false, keyboard: false, x11: false, offerSteam: true });
  assert.strictEqual(deck.plan({ linux: false }).offerSteam, false);
});

test('deck.cleanEnv: the AppImage\'s own variables are kept from the games, its path is given back', () => {
  const env = { APPIMAGE: '/home/deck/x.AppImage', APPDIR: '/tmp/.mount_abc', ARGV0: 'x', OWD: '/', LD_LIBRARY_PATH: '/tmp/.mount_abc/usr/lib:/opt/x', HOME: '/home/deck',
    PATH: '/tmp/.mount_abc:/tmp/.mount_abc/usr/sbin:/usr/bin:/bin', XDG_DATA_DIRS: '/tmp/.mount_abc/usr/share/:/usr/share', GSETTINGS_SCHEMA_DIR: '/tmp/.mount_abc/usr/share/glib-2.0/schemas' };
  assert.strictEqual(deck.cleanEnv(env), '/home/deck/x.AppImage');
  assert.deepStrictEqual(env, { LD_LIBRARY_PATH: '/opt/x', HOME: '/home/deck', PATH: '/usr/bin:/bin', XDG_DATA_DIRS: '/usr/share' });
  const none = { HOME: '/h' };
  assert.strictEqual(deck.cleanEnv(none), '');
  assert.deepStrictEqual(none, { HOME: '/h' });
});

test('steam: shortcuts.vdf read and written back byte for byte, rare kinds included', () => {
  const T = steam.T;
  const root = [['shortcuts', { t: T.MAP, v: [['0', { t: T.MAP, v: [
    ['appid', { t: T.INT, v: -12345 }], ['AppName', { t: T.STR, v: 'Some Game' }], ['Exe', { t: T.STR, v: '"/usr/bin/game"' }],
    ['weird', { t: T.U64, v: Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]) }], ['tags', { t: T.MAP, v: [['0', { t: T.STR, v: 'fav' }]] }]
  ] }]] }]];
  const buf = steam.writeVdf(root);
  assert.deepStrictEqual(steam.parseVdf(buf), root);
  assert.deepStrictEqual(steam.writeVdf(steam.parseVdf(buf)), buf);
  assert.throws(() => steam.parseVdf(Buffer.from([0, 0x61, 0, 1, 0x62])), /ends too soon|no end/);
});

test('steam: the shortcut id is Steam\'s (CRC-32 with the top bit), and its game id for steam://rungameid', () => {
  assert.strictEqual(steam.crc32('123456789'), 0xcbf43926);           // (the standard check value)
  const id = steam.appIdFor('/home/deck/Applications/armeniabot-Activities.AppImage');
  assert.ok(id >= 0x80000000 && id <= 0xffffffff);
  assert.strictEqual(steam.gameIdFor(id), ((BigInt(id) << 32n) | 0x02000000n).toString());
});

test('steam: Add to Steam puts the app in ~/Applications, every account\'s shortcuts.vdf, the pictures and a menu entry', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'deck-home-'));
  const T = steam.T;
  // two accounts: one with a shortcut of its own already (kept, backed up), one with none yet
  const a = path.join(home, '.local', 'share', 'Steam', 'userdata', '1111', 'config');
  const b = path.join(home, '.local', 'share', 'Steam', 'userdata', '2222', 'config');
  fs.mkdirSync(a, { recursive: true }); fs.mkdirSync(b, { recursive: true });
  fs.mkdirSync(path.join(home, '.local', 'share', 'Steam', 'userdata', '0'), { recursive: true });   // (not an account)
  const theirs = steam.writeVdf([['shortcuts', { t: T.MAP, v: [['0', { t: T.MAP, v: [['appid', { t: T.INT, v: -5 }], ['AppName', { t: T.STR, v: 'Emulator' }], ['Exe', { t: T.STR, v: '"/usr/bin/emu"' }]] }]] }]]);
  fs.writeFileSync(path.join(a, 'shortcuts.vdf'), theirs);
  const img = path.join(home, 'Downloads', 'armeniabot-Activities-SteamDeck.AppImage');
  fs.mkdirSync(path.dirname(img), { recursive: true });
  fs.writeFileSync(img, Buffer.from('\x7fELF fake app'));
  assert.strictEqual(steam.hasSteam(home), true);
  const target = path.join(home, 'Applications', steam.FILE);
  assert.strictEqual(steam.added({ home, exe: target }), false);

  const r = steam.addToSteam({ home, appImage: img, art: path.join(__dirname, '..', 'src', 'steam') });
  assert.strictEqual(r.accounts, 2);
  assert.strictEqual(r.exe, target);
  if (process.platform !== 'win32') assert.ok(fs.statSync(target).mode & 0o100, 'the copy can run');
  assert.strictEqual(steam.added({ home, exe: target }), true);
  for (const cfg of [a, b]) {
    const sc = steam.parseVdf(fs.readFileSync(path.join(cfg, 'shortcuts.vdf')))[0][1].v;
    const ours = sc.find(([, e]) => e.v.find(([k, v]) => k === 'AppName' && v.v === 'armeniabot Activities'));
    assert.ok(ours, 'our shortcut is there');
    const f = Object.fromEntries(ours[1].v.map(([k, v]) => [k, v.v]));
    assert.strictEqual(f.Exe, `"${target}"`);
    assert.strictEqual(f.StartDir, `"${path.dirname(target)}/"`);
    assert.strictEqual(f.appid >>> 0, r.appId);
    for (const n of [`${r.appId}p.png`, `${r.appId}.png`, `${r.appId}_hero.png`, `${r.appId}_logo.png`]) assert.ok(fs.existsSync(path.join(cfg, 'grid', n)), n);
  }
  // the other shortcut stays, and the file as it was is kept once
  const scA = steam.parseVdf(fs.readFileSync(path.join(a, 'shortcuts.vdf')))[0][1].v;
  assert.deepStrictEqual(scA.map(([k]) => k), ['0', '1']);
  assert.deepStrictEqual(fs.readFileSync(path.join(a, 'shortcuts.vdf.armeniabot-backup')), theirs);
  assert.ok(fs.readFileSync(path.join(home, '.local', 'share', 'applications', 'armeniabot-activities.desktop'), 'utf8').includes(`Exec="${target}"`));
  // again (e.g. after an update): the same entry, not a second one
  steam.addToSteam({ home, appImage: target, art: path.join(__dirname, '..', 'src', 'steam') });
  assert.strictEqual(steam.parseVdf(fs.readFileSync(path.join(a, 'shortcuts.vdf')))[0][1].v.length, 2);
  fs.rmSync(home, { recursive: true, force: true });
});

test('steam: no Steam, or not an AppImage: a plain error', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'deck-none-'));
  assert.strictEqual(steam.hasSteam(home), false);
  assert.throws(() => steam.addToSteam({ home, appImage: '/nope', art: '/nope' }), /Steam isn't set up/);
  fs.mkdirSync(path.join(home, '.steam', 'steam', 'userdata', '42', 'config'), { recursive: true });
  assert.throws(() => steam.addToSteam({ home, appImage: '', art: '/nope' }), /isn't an AppImage/);
  fs.rmSync(home, { recursive: true, force: true });
});

test('engines on Linux: LÖVE, Ruffle and Quest 64 have Linux files; the Windows-only programs have none', () => {
  assert.deepStrictEqual(spec('love', 'linux').needs, ['AppRun', 'bin/love']);
  assert.ok(spec('love', 'linux').include.test('lib/liblove-11.5.so'));
  assert.ok(!spec('love', 'linux').include.test('love.exe'));
  assert.deepStrictEqual(spec('ruffle', 'linux').needs, ['ruffle']);
  assert.ok(spec('q64', 'linux').include.test('bin/libq64host.so'));
  for (const n of ['nook', 'mk64', 'kart', 'kh', 'mingw', 'sims2']) assert.strictEqual(spec(n, 'linux'), null, n);
  assert.deepStrictEqual(spec('love', 'win32').needs, ['love.exe']);
});

test('updater on Linux: only the release\'s AppImage, and only a real Linux program of the right size', () => {
  const rel = { tag_name: 'build-50', body: 'x', assets: [
    { name: 'armeniabot-Activities-Setup.exe', browser_download_url: 'https://x/setup.exe', size: 10 },
    { name: 'armeniabot-Activities-SteamDeck.AppImage', browser_download_url: 'https://x/app.AppImage', size: 20 }] };
  assert.strictEqual(pick(rel, 49, 'armeniabot-Activities-SteamDeck.AppImage', '').url, 'https://x/app.AppImage');
  assert.strictEqual(pick({ ...rel, assets: rel.assets.slice(0, 1) }, 49, 'armeniabot-Activities-SteamDeck.AppImage', ''), null);
  const elf = Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), Buffer.alloc(16)]);
  assert.strictEqual(looksRightLinux(elf, 20), true);
  assert.strictEqual(looksRightLinux(elf, 21), false);
  assert.strictEqual(looksRightLinux(Buffer.from('MZ' + 'x'.repeat(18)), 20), false);
});

test('updater on Linux: the new AppImage takes the old one\'s place and the app starts again from it', async () => {
  const { createUpdater } = require('../src/updater');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deck-upd-'));
  const img = path.join(dir, 'armeniabot-Activities.AppImage');
  fs.writeFileSync(img, 'old');
  const body = Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), Buffer.from('new build 51')]);
  const rel = { tag_name: 'build-51', body: 'New', assets: [{ name: 'armeniabot-Activities-SteamDeck.AppImage', browser_download_url: 'https://x/a', size: body.length }] };
  const calls = [];
  const app = { relaunch: o => calls.push(['relaunch', o.execPath]), quit: () => calls.push(['quit']) };
  const net = { fetch: async url => (url.includes('api.github.com') ? { ok: true, status: 200, json: async () => rel } : { ok: true, status: 200, arrayBuffer: async () => body }) };
  const ui = { ask: async () => true, progress: () => {}, info: async () => {}, close: () => {} };
  const u = createUpdater({ app, dialog: {}, net, getWindow: () => null, ownBuild: 50, repo: 'x/y', file: 'setup.exe', ui, log: { error() {}, info() {} },
    platform: 'linux', appImage: img, linuxFile: 'armeniabot-Activities-SteamDeck.AppImage' });
  const r = await u.check(false);
  assert.strictEqual(r.state, 'installing');
  assert.deepStrictEqual(fs.readFileSync(img), body);
  if (process.platform !== 'win32') assert.ok(fs.statSync(img).mode & 0o100);
  assert.deepStrictEqual(calls, [['relaunch', img], ['quit']]);
  // a copy that isn't an AppImage isn't offered anything
  const u2 = createUpdater({ app, dialog: {}, net, getWindow: () => null, ownBuild: 50, repo: 'x/y', file: 'setup.exe', ui, log: { error() {}, info() {} }, platform: 'linux', appImage: '', linuxFile: 'x' });
  assert.strictEqual((await u2.check(false)).state, 'skipped');
  fs.rmSync(dir, { recursive: true, force: true });
});
