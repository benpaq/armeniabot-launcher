'use strict';
// PokéRogue's port (src/native/rogue.js): which files are kept on the PC and how each request of the game's window is
// answered, against a stand-in bot (the window itself needs Electron: tested by hand in the app against a test bot).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createFileStore, rule } = require('../src/native/rogue');

test('rule: the program is asked every time, hashed files never, game files weekly, the rest is the bot\'s', () => {
  assert.strictEqual(rule(''), 'program');
  assert.strictEqual(rule('index.html'), 'program');
  assert.strictEqual(rule('asset-manifest.json'), 'program');
  assert.strictEqual(rule('armenia.js'), 'program');
  assert.strictEqual(rule('assets/index-DvSQtDDh.js'), 'forever');
  assert.strictEqual(rule('assets/index-BcfRTWL0.css'), 'forever');
  assert.strictEqual(rule('images/pokemon/25.png'), 'kept');
  assert.strictEqual(rule('audio/bgm/title.mp3'), 'kept');
  assert.strictEqual(rule('locales/en/menu.json'), 'kept');
  assert.strictEqual(rule('logo512.png'), 'kept');
  for (const r of ['hello', 'saves', 'pile/rent', 'daily-seed.txt', 'net', 'images/../../x', 'images/./a.png']) assert.strictEqual(rule(r), null, r);
});

function bot() {
  const files = { 'index.html': '<html>v1</html>', 'asset-manifest.json': '{"js":"assets/index-AAAAAAAA.js"}', 'assets/index-AAAAAAAA.js': 'console.log(1)', 'images/a.png': 'PNG-A', 'logo512.png': 'LOGO' };
  const asked = [];
  let down = false;
  const fetch = async (url, o = {}) => {
    if (down) throw new Error('net::ERR_CONNECTION_REFUSED');
    const rel = decodeURIComponent(new URL(url).pathname.replace(/^\/rogue\//, ''));
    asked.push(rel + (o.headers && o.headers['If-None-Match'] ? ' (304?)' : ''));
    const body = files[rel || 'index.html'];
    if (body === undefined) return new Response('Not found', { status: 404 });
    const etag = `"${Buffer.from(body).toString('hex').slice(0, 12)}"`;
    if (o.headers && o.headers['If-None-Match'] === etag) return new Response(null, { status: 304 });
    return new Response(body, { status: 200, headers: { ETag: etag, 'Content-Type': rel.endsWith('.png') ? 'image/png' : 'text/plain' } });
  };
  return { files, asked, fetch, setDown: v => { down = v; } };
}

test('file store: first start downloads, later starts read this PC, the program is always asked, offline plays the kept copy', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rogue-files-'));
  const b = bot();
  let t = 1000;
  const quiet = { warn() {} };
  const s = createFileStore({ dir, origin: 'https://bot.test', fetch: b.fetch, log: quiet, now: () => t });
  const text = async rel => { const r = await s.answer(rel); return r ? `${r.status} ${await r.text()}` : null; };

  assert.strictEqual(await text(''), '200 <html>v1</html>');
  assert.strictEqual(await text('assets/index-AAAAAAAA.js'), '200 console.log(1)');
  assert.strictEqual(await text('images/a.png'), '200 PNG-A');
  assert.strictEqual(await text('images/missing.png'), '404 Not found');
  assert.strictEqual(await s.answer('saves'), null);           // the bot's, not a file
  assert.strictEqual((await s.answer('images/a.png')).headers.get('content-type'), 'image/png');
  assert.deepStrictEqual(b.asked, ['', 'assets/index-AAAAAAAA.js', 'images/a.png', 'images/missing.png']);

  // the next start: only the program is asked again; a new build on the bot is played at once
  b.asked.length = 0;
  b.files['index.html'] = '<html>v2</html>';
  b.files['images/a.png'] = 'PNG-A2';
  assert.strictEqual(await text(''), '200 <html>v2</html>');
  assert.strictEqual(await text('assets/index-AAAAAAAA.js'), '200 console.log(1)');
  assert.strictEqual(await text('images/a.png'), '200 PNG-A');      // (kept: checked once a week)
  assert.deepStrictEqual(b.asked, ['']);

  // a week later: the kept picture is checked (in the background) and the new one plays from then on
  t += 8 * 24 * 3600 * 1000;
  assert.strictEqual(await text('images/a.png'), '200 PNG-A');
  await new Promise(r => setTimeout(r, 50));
  assert.ok(b.asked.includes('images/a.png (304?)'));
  assert.strictEqual(await text('images/a.png'), '200 PNG-A2');

  // the bot can't be reached: the kept program and files still play
  b.setDown(true);
  assert.strictEqual(await text(''), '200 <html>v2</html>');
  assert.strictEqual(await text('images/a.png'), '200 PNG-A2');
  assert.strictEqual((await s.answer('asset-manifest.json')).status, 503);   // (never kept: nothing to play)
  s.flush();
  assert.ok(fs.existsSync(path.join(dir, 'files.json')));
  assert.ok(fs.existsSync(path.join(dir, 'files', 'index.html')));
  assert.ok(!fs.readdirSync(path.join(dir, 'files', 'images')).some(n => n.endsWith('.part')));
});

test('file store: one download for the same file asked twice at once', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rogue-files-'));
  const b = bot();
  const s = createFileStore({ dir, origin: 'https://bot.test', fetch: b.fetch, log: { warn() {} } });
  const [x, y] = await Promise.all([s.answer('logo512.png'), s.answer('logo512.png')]);
  assert.strictEqual(await x.text(), 'LOGO');
  assert.strictEqual(await y.text(), 'LOGO');
  assert.deepStrictEqual(b.asked, ['logo512.png']);
});
