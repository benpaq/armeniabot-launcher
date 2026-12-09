'use strict';
// Club Penguin's native port (src/native/waddle.js) against a stand-in bot, with a node script in place of
// ruffle.exe (fixtures/fake-ruffle.js): the bot's page read for the movie and the sockets, the game's files through
// the app's stand-in server (and kept on the PC), the sockets carried to the bot's WebSockets with the pass.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const net = require('net');
const { createWaddle, parsePage, moviePath, createCache, maxAgeOf } = require('../src/native/waddle');

// the bot's page as Waddle Forever 1.5.1 + the armeniabot overrider serve it
const page = (login, world) => `<!DOCTYPE html><html><head><title>Club Penguin</title>
<script>
        window.RufflePlayer.config = Object.assign({}, window.RufflePlayer.config, {
          publicPath: new URL('ruffle/', location.href).href.split('?')[0],
          socketProxy: [
            { host: "127.0.0.1", port: ${login}, proxyUrl: socketUrl('ws/login') },
            { host: "127.0.0.1", port: ${world}, proxyUrl: socketUrl('ws/world') }
          ],
          autoplay: 'on'
        });
</script></head><body>
    <object type="application/x-shockwave-flash" id="game" name="game" data="/boots.swf"
      width="100%" height="98%">
      <param name="menu" value="false">
      <param name="flashvars" value="lang=en&amp;x=a%20b">
    </object></body></html>`;

test('the bot\'s page: movie, flashvars, sockets; fallbacks', () => {
  const p = parsePage(page(24106, 24107));
  assert.strictEqual(p.movie, '/boots.swf');
  assert.deepStrictEqual(p.sockets, [{ host: '127.0.0.1', port: 24106, path: 'ws/login' }, { host: '127.0.0.1', port: 24107, path: 'ws/world' }]);
  assert.strictEqual(p.vars.lang, 'en');
  const none = parsePage('<html>nothing</html>');
  assert.strictEqual(none.movie, '/boots.swf');
  assert.strictEqual(none.sockets.length, 2);
  assert.strictEqual(parsePage('<embed src="load.swf" flashvars="a=1">').movie, 'load.swf');
  assert.strictEqual(parsePage('<object data="javascript:evil()"></object>').movie, '/boots.swf');
  assert.strictEqual(moviePath('/boots.swf', 'https://bot'), '/boots.swf');
  assert.strictEqual(moviePath('load.swf?x=1', 'https://bot'), '/load.swf?x=1');
  assert.strictEqual(moviePath('https://bot/cp/play/a.swf', 'https://bot'), '/play/a.swf');
  assert.strictEqual(maxAgeOf('public, max-age=86400'), 86400);
  assert.strictEqual(maxAgeOf('no-cache'), 0);
  assert.strictEqual(maxAgeOf('max-age=60'), 0);
});

test('kept files: by path, and the oldest go past the limit', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wcache-'));
  const c = createCache(dir, console);
  c.put('/a.swf', Buffer.alloc(100, 1), { type: 'x', maxAge: 10 });
  c.put('/b.swf', Buffer.alloc(100, 2), { type: 'x', maxAge: 10 });
  assert.strictEqual(c.get('/a.swf').read()[0], 1);
  assert.strictEqual(c.get('/nope'), null);
  // (b used last)
  const meta = JSON.parse(fs.readFileSync(path.join(dir, fs.readdirSync(dir).find(n => n.endsWith('.json') && JSON.parse(fs.readFileSync(path.join(dir, n))).path === '/a.swf')), 'utf8'));
  assert.strictEqual(meta.size, 100);
  c.get('/b.swf').touch();
  assert.strictEqual(c.prune(150), 1);
  assert.strictEqual(c.get('/a.swf'), null);
  assert.ok(c.get('/b.swf'));
});

const freePort = () => new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });

// a WebSocket class standing in for the bot's /cp/ws/<name>: answers whole packets like Waddle Forever does
function fakeWebSocket(seen) {
  return class {
    constructor(url) {
      this.url = url; this.readyState = 0; seen.urls.push(url);
      setTimeout(() => { this.readyState = 1; this.onopen && this.onopen(); }, 20);
    }
    send(d) {
      const text = Buffer.from(d).toString();
      seen.frames.push(text);
      for (const p of text.split('\0').filter(Boolean)) {
        const reply = p.includes('verChk') ? '<msg t="sys"><body action="apiOK" r="0"></body></msg>\0' : `%xt%echo%${p.length}%\0`;
        setTimeout(() => this.onmessage && this.onmessage({ data: new TextEncoder().encode(reply).buffer }), 5);
      }
    }
    close() { this.readyState = 3; }
  };
}

test('native Club Penguin: the page, the files (kept on the PC), the sockets with the pass, the end', async () => {
  const [login, world] = [await freePort(), await freePort()];
  const asked = [];
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    asked.push(`${req.method} ${u.pathname}${req.headers['if-none-match'] ? ' (if-none-match)' : ''}`);
    if (u.pathname === '/cp/') {
      if (u.searchParams.get('t') !== 'eyJpZCI6IjEifQ.abcdefghijklmnopqrstuvwxyz') { res.writeHead(403); return res.end(); }
      res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-cache' });
      return res.end(page(login, world));
    }
    if (u.pathname === '/cp/boots.swf') { res.writeHead(200, { 'Content-Type': 'application/x-shockwave-flash', 'Cache-Control': 'no-cache' }); return res.end('BOOTS'); }
    if (u.pathname === '/cp/play/v2/client/shell.swf') {
      if (req.headers['if-none-match'] === 'W/"shell"') { res.writeHead(304); return res.end(); }
      res.writeHead(200, { 'Content-Type': 'application/x-shockwave-flash', 'Cache-Control': 'public, max-age=1', ETag: 'W/"shell"' });
      return res.end('SHELL');
    }
    res.writeHead(404); res.end();
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const server = `http://127.0.0.1:${srv.address().port}`;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'waddle-'));
  const outFile = path.join(dataDir, 'fake-out.json');
  process.env.FAKE_RUFFLE_OUT = outFile;
  const seen = { urls: [], frames: [] };
  const events = [];
  let ended;
  const W = createWaddle({
    server, fetch: (url, o) => fetch(url, o), WebSocket: fakeWebSocket(seen), dataDir,
    runtime: () => ({ exe: process.execPath, args: [path.join(__dirname, 'fixtures', 'fake-ruffle.js')] }),
    emit: ev => { events.push(ev); if (ev.type === 'ended' && ended) ended(ev); }, log: { info() {}, warn() {}, error() {} }
  });
  await assert.rejects(W.launch({ ticket: 'nope' }), /No pass/);
  const play = async () => {
    const done = new Promise(r => (ended = r));
    assert.deepStrictEqual(await W.launch({ ticket: 'eyJpZCI6IjEifQ.abcdefghijklmnopqrstuvwxyz' }), { ok: true });
    return Promise.race([done, new Promise((_, rej) => setTimeout(() => rej(new Error('the session never ended')), 15000))]);
  };
  const end1 = await play();
  assert.strictEqual(end1.error, undefined);
  const out = JSON.parse(fs.readFileSync(outFile, 'utf8'));
  assert.ok(!out.error, out.error);
  assert.match(out.url, /^http:\/\/127\.0\.0\.1:\d+\/Club%20Penguin$/);
  assert.deepStrictEqual(out.movie, { status: 200, text: 'BOOTS' });
  assert.strictEqual(out.shell, 'SHELL');
  assert.deepStrictEqual(out.vars, ['lang=en', 'x=a b']);
  assert.deepStrictEqual(out.sockets, [`127.0.0.1:${login}`, `127.0.0.1:${world}`]);
  for (const a of ['--no-gui', '--tcp-connections', '--open-url-mode']) assert.ok(out.args.includes(a), a);
  // the socket reached the bot's WebSocket with the pass, in whole packets
  assert.deepStrictEqual(seen.urls, [`ws://127.0.0.1:${srv.address().port}/cp/ws/login?t=eyJpZCI6IjEifQ.abcdefghijklmnopqrstuvwxyz`]);
  assert.ok(seen.frames.every(f => f.endsWith('\0')), JSON.stringify(seen.frames));
  assert.strictEqual(seen.frames.join(''), "<msg t='sys'><body action='verChk' r='0'><ver v='153' /></body></msg>\0%xt%s%j#js%-1%\0");
  assert.match(out.reply, /apiOK/);
  assert.match(out.reply, /%xt%echo%/);
  assert.deepStrictEqual(events.filter(e => e.type === 'state').map(e => e.state), ['starting', 'running']);
  assert.ok(!W.running());
  // the sockets are let go at the end
  await new Promise((resolve, reject) => { const s = net.createServer().once('error', reject).listen(login, '127.0.0.1', () => s.close(resolve)); });

  // again: the shell is kept on the PC (fresh: not asked for; then stale: a 304 keeps it)
  asked.length = 0;
  await play();
  assert.ok(!asked.includes('GET /cp/play/v2/client/shell.swf'), asked.join(', '));
  await new Promise(r => setTimeout(r, 1100));
  asked.length = 0;
  await play();
  assert.ok(asked.includes('GET /cp/play/v2/client/shell.swf (if-none-match)'), asked.join(', '));
  assert.strictEqual(JSON.parse(fs.readFileSync(outFile, 'utf8')).shell, 'SHELL');
  assert.match(fs.readFileSync(W.logFile, 'utf8'), /\[login\] connected to the bot/);

  // a port another program holds: a clear message, nothing left running
  const block = net.createServer().listen(login, '127.0.0.1');
  await new Promise(r => block.once('listening', r));
  const done = new Promise(r => (ended = r));
  await W.launch({ ticket: 'eyJpZCI6IjEifQ.abcdefghijklmnopqrstuvwxyz' });
  const ev = await done;
  assert.match(ev.error, new RegExp(`port ${login}`));
  block.close();
  srv.close();
});
