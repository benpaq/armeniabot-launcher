'use strict';
// Club Penguin's native port on the real Ruffle: the one the app ships (native/ruffle/ruffle.exe, after
// scripts/fetch-ruffle.js) or ARMENIABOT_RUFFLE. A tiny Flash movie (fixtures/socket-swf.js) in place of Club Penguin:
// Ruffle gets it from the app's stand-in server, opens an XMLSocket to the stand-in socket, and the app carries that to
// the bot's WebSocket (a stand-in here) with the pass, both ways. Skipped with no Ruffle.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const net = require('net');
const { createWaddle } = require('../src/native/waddle');
const { socketSwf } = require('./fixtures/socket-swf');

const RUFFLE = process.env.ARMENIABOT_RUFFLE || path.join(__dirname, '..', 'native', 'ruffle', process.platform === 'win32' ? 'ruffle.exe' : 'ruffle');
const freePort = () => new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });

test('Club Penguin port on the real Ruffle: movie from the stand-in server, its socket to the bot and back', { skip: !fs.existsSync(RUFFLE) && 'no Ruffle here', timeout: 90000 }, async () => {
  const [login, world] = [await freePort(), await freePort()];
  const swf = socketSwf();
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/cp/') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end(`<html><head><script>
          socketProxy: [
            { host: "127.0.0.1", port: ${login}, proxyUrl: socketUrl('ws/login') },
            { host: "127.0.0.1", port: ${world}, proxyUrl: socketUrl('ws/world') }
          ],
      </script></head><body><object type="application/x-shockwave-flash" data="/sock.swf"><param name="flashvars" value="port=${login}"></object></body></html>`);
    }
    if (u.pathname === '/cp/sock.swf') { res.writeHead(200, { 'Content-Type': 'application/x-shockwave-flash', 'Cache-Control': 'public, max-age=60' }); return res.end(swf); }
    res.writeHead(404); res.end();
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const frames = [];
  let heard;
  const echoed = new Promise(r => (heard = r));
  class BotSocket {
    constructor(url) { this.url = url; frames.push(`open ${url}`); setTimeout(() => { this.readyState = 1; this.onopen(); }, 10); }
    send(d) {
      const t = Buffer.from(d).toString();
      frames.push(t);
      if (t.includes('<hello-from-ruffle/>')) setTimeout(() => this.onmessage({ data: new TextEncoder().encode('ping\0').buffer }), 10);
      if (t.includes('echo:ping')) heard();
    }
    close() {}
  }
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'waddle-ruffle-'));
  let ended;
  const done = new Promise(r => (ended = r));
  const W = createWaddle({
    server: `http://127.0.0.1:${srv.address().port}`, fetch: (u, o) => fetch(u, o), WebSocket: BotSocket, dataDir,
    runtime: () => ({ exe: RUFFLE, args: [] }),
    emit: ev => { if (ev.type === 'ended') ended(ev); }, log: { info() {}, warn() {}, error() {} }
  });
  await W.launch({ ticket: 'eyJpZCI6IjEifQ.abcdefghijklmnopqrstuvwxyz' });
  const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error(`no echo from Ruffle in 60 s. Frames: ${JSON.stringify(frames)}\n${fs.existsSync(W.logFile) ? fs.readFileSync(W.logFile, 'utf8').slice(-3000) : ''}`)), 60000));
  try {
    await Promise.race([echoed, timeout, done.then(ev => { throw new Error(`Ruffle ended first: ${JSON.stringify(ev)}\n${fs.readFileSync(W.logFile, 'utf8').slice(-3000)}`); })]);
  } finally {
    W.stop();
    await Promise.race([done, new Promise(r => setTimeout(r, 10000))]);
    srv.close();
  }
  assert.ok(frames[0].startsWith('open ws://127.0.0.1:'), frames[0]);
  assert.ok(frames[0].endsWith('/cp/ws/login?t=eyJpZCI6IjEifQ.abcdefghijklmnopqrstuvwxyz'), frames[0]);
  assert.ok(frames.includes('<hello-from-ruffle/>\0'), JSON.stringify(frames));
  assert.ok(frames.includes('echo:ping\0'), JSON.stringify(frames));
  assert.ok(!W.running());
});
