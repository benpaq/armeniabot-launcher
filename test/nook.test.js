'use strict';
// Animal Crossing's app side (src/native/nook.js): the disc check, the page's files, and a whole session with a
// stand-in page window and a stand-in game (test/fixtures/fake-nook.js)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createNook, readDiscHead, inside } = require('../src/native/nook');

const FAKE = path.join(__dirname, 'fixtures', 'fake-nook.js');
function discImage(id = 'GAFE01', rev = 0, size = 9 * 1024 * 1024) {
  const b = Buffer.alloc(size);
  b.write(id, 0, 'latin1'); b[7] = rev;
  b.writeUInt32BE(0xc2339f3d, 0x1c);
  b.write('Animal Crossing', 0x20, 'latin1');
  return b;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
let lastSaid = () => '';
async function until(fn, ms = 5000) {
  for (let t = 0; t < ms; t += 20) { const v = fn(); if (v) return v; await sleep(20); }
  throw new Error('timed out; the game said: ' + lastSaid());
}

test('the disc: Animal Crossing (USA) revision 0 only, by its header', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nook-disc-'));
  const w = (n, b) => { fs.writeFileSync(path.join(dir, n), b); return path.join(dir, n); };
  assert.deepStrictEqual(readDiscHead(w('ok.iso', discImage())), { ok: true, title: 'Animal Crossing' });
  assert.match(readDiscHead(w('pal.iso', discImage('GAFP01'))).why, /GAFP01/);
  assert.match(readDiscHead(w('rev1.iso', discImage('GAFE01', 1))).why, /revision 1/);
  assert.match(readDiscHead(w('junk.iso', Buffer.alloc(200))).why, /not a GameCube/);
});

test('page paths stay inside their folders', () => {
  assert.strictEqual(inside('/r', 'a/b.gci'), path.join('/r', 'a', 'b.gci'));
  assert.strictEqual(inside('/r', '../x'), null);
  assert.strictEqual(inside('/r', 'a/../../x'), null);
  assert.strictEqual(inside('/r', 'C:/x'), null);
});

test('a whole session: disc from the ROMs folder, the page\'s files, the town link, HD pictures, the tags, the end', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nook-'));
  const roms = path.join(root, 'roms'); fs.mkdirSync(roms);
  fs.writeFileSync(path.join(roms, 'notes.txt'), 'hi');
  fs.writeFileSync(path.join(roms, 'Wrong.iso'), discImage('GALE01'));
  fs.writeFileSync(path.join(roms, 'Animal Crossing (USA).rvz-good.rvz'), Buffer.alloc(9 * 1024 * 1024));   // (the game says "ok")
  const pic = Buffer.from('DDS picture bytes');
  const events = [];
  const fetched = [];
  const fetch = async url => {
    fetched.push(url.replace('http://bot', ''));
    if (url === 'http://bot/nook/hd/f/1?v=25') return { ok: true, status: 200, arrayBuffer: async () => pic };
    if (url === 'http://bot/avatars/123456789.png') return { ok: true, status: 200, arrayBuffer: async () => Buffer.from('png') };
    return { ok: false, status: 404, arrayBuffer: async () => Buffer.alloc(0) };
  };
  let page = null;
  const nook = createNook({
    server: 'http://bot', fetch, dataDir: path.join(root, 'data'),
    runtime: () => ({ exe: process.execPath, args: [FAKE] }),
    roms: { folder: roms }, pickDisc: async () => null,
    toRgba32: () => Buffer.alloc(32 * 32 * 4, 7),
    openPage: (url, o) => {
      page = { url, sent: [], shown: [], closed: false, o,
        send: (ch, ev) => page.sent.push(ev), show: () => page.shown.push('show'), hide: () => page.shown.push('hide'),
        close: () => { page.closed = true; }, isDestroyed: () => page.closed, owns: s => s === 'page' };
      return page;
    },
    emit: ev => events.push(ev), log: { info() {}, warn() {}, error() {} }
  });
  assert.deepStrictEqual(nook.launch({}), { ok: true });
  assert.strictEqual(page.url, 'http://bot/nook/?native=1');
  assert.ok(nook.owns('page') && !nook.owns('other'));
  // the disc: the first one in the ROMs folder the game can play (Wrong.iso is another game)
  const d = await nook.ipc('disc');
  assert.strictEqual(d.name, 'Animal Crossing (USA).rvz-good.rvz');
  assert.strictEqual(d.inRoms, true);
  // the page's files: /nook = the game's folder, /keep = the page's own; nothing else
  assert.strictEqual(nook.ipc('prepare', 'town'), true);
  assert.deepStrictEqual(nook.ipc('fs', 'write', '/keep/solo/x.gci', new Uint8Array([1, 2])), { value: true });
  assert.deepStrictEqual([...nook.ipc('fs', 'read', '/keep/solo/x.gci').value], [1, 2]);
  assert.deepStrictEqual(nook.ipc('fs', 'readdir', '/keep/solo').value, ['.', '..', 'x.gci']);
  assert.strictEqual(nook.ipc('fs', 'stat', '/keep/solo/x.gci').value.size, 2);
  assert.deepStrictEqual(nook.ipc('fs', 'read', '/etc/passwd'), { error: 'EACCES' });
  assert.deepStrictEqual(nook.ipc('fs', 'read', '/nook/../../x'), { error: 'EACCES' });
  assert.deepStrictEqual(nook.ipc('fs', 'read', '/nook/none'), { error: 'ENOENT' });
  nook.ipc('fs', 'write', '/nook/town/latest.gci', new Uint8Array([9]));
  assert.ok(fs.existsSync(path.join(root, 'data', 'user', 'town', 'latest.gci')));
  // HD: placeholders for the pack's list
  assert.deepStrictEqual(await nook.ipc('hd', { version: '25', files: ['pics/z.dds', 'pics/a.dds'], on: true }), { ok: true, on: true });
  assert.strictEqual(fs.statSync(path.join(root, 'data', 'user', 'texture_pack', 'pics', 'a.dds')).size, 0);
  // before the game is in: the town link waits
  nook.ipc('state', true, 2, false);
  nook.ipc('net', new Uint8Array([1, 5]));
  nook.ipc('net', new Uint8Array([2, 6]));
  nook.ipc('clock', 3600);
  nook.ipc('volume', 80, 100, 90);
  nook.ipc('people', [{ seat: 1, id: '123456789', name: 'Ana' }, { seat: 'x', id: '1', name: 'bad' }]);
  assert.deepStrictEqual(await nook.ipc('start', { name: 'Ben' }), { ok: true });
  const said = () => page.sent.filter(e => e.type === 'line').map(e => e.text);
  lastSaid = () => JSON.stringify(said());
  await until(() => said().includes('B 2,6') && said().some(t => t.startsWith('P 1 Ana pic')));
  const lines = said();
  assert.ok(lines.includes('started disc=Animal Crossing (USA).rvz-good.rvz latest=' + path.join('town', 'latest.gci')));
  assert.ok(lines.includes('N  Ben'));
  assert.ok(lines.includes('O  1 2 0'));
  assert.ok(lines.includes('C  3600'));
  assert.ok(lines.includes('W  80 100 90'));
  assert.ok(lines.includes('B 1,5'));
  assert.ok(lines.indexOf('B 1,5') < lines.indexOf('B 2,6'));
  // what the game said: a town message, an event, a save, its volumes
  const types = page.sent.map(e => e.type);
  assert.ok(types.includes('dirty'));
  assert.deepStrictEqual([...page.sent.find(e => e.type === 'net').data], [2, 9, 9]);
  assert.strictEqual(JSON.parse(page.sent.find(e => e.type === 'event').json).land, 'Leaf');
  assert.strictEqual(page.sent.find(e => e.type === 'volume').value, 50 | (60 << 8) | (70 << 16));
  // the HD picture it asked for came from the bot and is kept on the PC
  await until(() => fs.statSync(path.join(root, 'data', 'user', 'texture_pack', 'pics', 'a.dds')).size === pic.length);
  assert.ok(fetched.includes('/nook/hd/f/1?v=25'));
  await until(() => said().includes('t 7 1'));
  // the town save the game wrote, and a remerge in the game
  const saved = nook.ipc('fs', 'read', '/nook/save/card_a/DobutsunomoriP_MURA.gci').value;
  assert.strictEqual(saved.toString('latin1', 0, 6), 'GAFE01');
  assert.strictEqual(saved.toString('latin1', 0x40, 0x51), 'saved by the game');
  assert.strictEqual(await nook.ipc('remerge', '/nook/save/card_a/DobutsunomoriP_MURA.gci'), 1);
  // toasts only while the game is in front; the windows
  nook.ipc('view', 'game');
  assert.deepStrictEqual(page.shown.slice(-1), ['hide']);
  nook.ipc('toast', 'The town is saved on the bot.');
  await until(() => said().includes('U  The town is saved on the bot.'));
  // someone left: their tag goes
  nook.ipc('people', []);
  await until(() => said().includes('P 1  nopic'));
  // the page closes it all (after its last save)
  nook.ipc('close');
  await until(() => events.some(e => e.type === 'ended'));
  assert.ok(page.closed);
  assert.ok(events.some(e => e.type === 'close'));
  assert.strictEqual(nook.running(), false);
});

for (const how of ['window', 'crash']) {
  test(`the game ending by itself (${how}): the page hears it first (to save), and closes it all`, async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nook-'));
    const roms = path.join(root, 'roms'); fs.mkdirSync(roms);
    const picked = path.join(root, 'elsewhere', 'AC.iso');
    fs.mkdirSync(path.dirname(picked)); fs.writeFileSync(picked, discImage());
    let page = null;
    const events = [];
    const nook = createNook({
      server: 'http://bot', fetch: async () => ({ ok: false, status: 404 }), dataDir: path.join(root, 'data'),
      runtime: () => ({ exe: process.execPath, args: [FAKE] }),
      roms: { folder: roms }, pickDisc: async () => picked, toRgba32: () => null,
      openPage: () => {
        page = { sent: [], shown: [], closed: false, send: (ch, ev) => page.sent.push(ev), show: () => page.shown.push('show'), hide() {},
          close: () => { page.closed = true; }, isDestroyed: () => page.closed, owns: () => true };
        return page;
      },
      emit: ev => events.push(ev), log: { info() {}, warn() {}, error() {} }
    });
    nook.launch({});
    // no disc in the ROMs folder: the player picks one anywhere
    assert.strictEqual(await nook.ipc('disc'), null);
    const r = await nook.ipc('pickDisc');
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.disc.name, 'AC.iso');
    assert.strictEqual(r.disc.inRoms, false);
    assert.strictEqual((await nook.ipc('disc')).name, 'AC.iso');
    // HD off: the pictures step aside (kept); on again: back
    await nook.ipc('hd', { version: '25', files: ['p.dds'], on: true });
    await nook.ipc('hd', { on: false });
    const user = path.join(root, 'data', 'user');
    assert.ok(!fs.existsSync(path.join(user, 'texture_pack')) && fs.existsSync(path.join(user, 'texture_pack.off', 'p.dds')));
    await nook.ipc('hd', { version: '25', files: ['p.dds'], on: true });
    assert.ok(fs.existsSync(path.join(user, 'texture_pack', 'p.dds')));
    nook.ipc('prepare', 'solo');
    process.env.FAKE_NOOK_END = how;
    try { await nook.ipc('start', { name: '' }); } finally { delete process.env.FAKE_NOOK_END; }
    nook.ipc('view', 'game');
    const ended = await until(() => page.sent.find(e => e.type === 'ended'));
    assert.strictEqual(ended.crashed, how === 'crash');
    assert.strictEqual(page.closed, false);                 // (the page saves first)
    assert.ok(page.shown.includes('show'));
    assert.strictEqual(events.some(e => e.type === 'crash'), how === 'crash');
    assert.strictEqual(await nook.ipc('remerge', '/nook/save/card_a/x.gci'), -1);   // (no game to do it)
    nook.ipc('close');
    assert.ok(page.closed);
    assert.ok(events.some(e => e.type === 'ended'));
    assert.strictEqual(nook.running(), false);
    assert.strictEqual(nook.ipc('forgetDisc'), null);       // (no session: nothing answers)
  });
}

test('the app closes: the game ends first, the page sends its last save, then it all goes; once', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nook-'));
  const roms = path.join(root, 'roms'); fs.mkdirSync(roms);
  fs.writeFileSync(path.join(roms, 'AC.iso'), discImage());
  let page = null;
  const events = [];
  const nook = createNook({
    server: 'http://bot', fetch: async () => ({ ok: false, status: 404 }), dataDir: path.join(root, 'data'),
    runtime: () => ({ exe: process.execPath, args: [FAKE] }), roms: { folder: roms }, pickDisc: async () => null, toRgba32: () => null,
    openPage: () => {
      page = { sent: [], closed: false, send: (ch, ev) => page.sent.push(ev), show() {}, hide() {},
        close: () => { page.closed = true; }, isDestroyed: () => page.closed, owns: () => true };
      return page;
    },
    emit: ev => events.push(ev), log: { info() {}, warn() {}, error() {} }
  });
  nook.launch({});
  await nook.ipc('disc');
  nook.ipc('prepare', 'town');
  // (two starts at once: one game)
  await Promise.all([nook.ipc('start', { name: 'Ben' }), nook.ipc('start', { name: 'Ben' })]);
  await until(() => page.sent.some(e => e.type === 'dirty'));
  assert.strictEqual(page.sent.filter(e => e.type === 'line' && /^started /.test(e.text)).length, 1);
  nook.stop(); nook.stop();
  assert.ok(nook.running(), 'not cut off');
  const e = await until(() => page.sent.find(x => x.type === 'ended'));
  assert.strictEqual(e.crashed, false);
  assert.ok(!page.closed && nook.running(), 'the page still saves');
  nook.ipc('close');                                   // (the page: the save is on the bot)
  assert.ok(page.closed && !nook.running());
  assert.strictEqual(events.filter(x => x.type === 'ended').length, 1);
});
