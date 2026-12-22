'use strict';
// src/netguard.js: requests that hang are given up on, slow ones that keep coming are not, and a full drive is an
// error the caller hears. src/winstate.js: the library's window opens where it can be seen.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { guardFetch, saveBody } = require('../src/netguard');
const { fitBounds, readState } = require('../src/winstate');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'abguard-'));
async function site(t, handler) {
  const srv = http.createServer(handler);
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  t.after(() => { srv.closeAllConnections(); srv.close(); });
  return `http://127.0.0.1:${srv.address().port}/`;
}

test('guardFetch: an ordinary answer comes through whole: status, headers, text, no body', async t => {
  const url = await site(t, (req, res) => {
    if (req.url === '/304') { res.writeHead(304); return res.end(); }
    let s = '';
    req.on('data', c => (s += c)).on('end', () => { res.writeHead(201, { 'X-What': 'yes' }); res.end(`${req.method} ${s}`); });
  });
  const f = guardFetch(fetch);
  const r = await f(url, { method: 'POST', body: 'hello' });
  assert.deepStrictEqual([r.status, r.ok, r.headers.get('x-what'), await r.text()], [201, true, 'yes', 'POST hello']);
  assert.strictEqual((await f(url + '304')).status, 304);
});

test('guardFetch: no answer, and a download that stops half way, end by themselves; a slow one doesn\'t', async t => {
  const url = await site(t, (req, res) => {
    if (req.url === '/silent') return;
    res.writeHead(200, { 'Content-Length': 6 });
    if (req.url === '/stalls') { res.write('abc'); return; }
    let n = 0;
    const i = setInterval(() => { res.write('x'); if (++n === 6) { clearInterval(i); res.end(); } }, 100);
  });
  const f = guardFetch(fetch, { answerMs: 250, stallMs: 250 });
  await assert.rejects(f(url + 'silent'), /no answer/);
  await assert.rejects((await f(url + 'stalls')).arrayBuffer(), /stopped coming in/);
  assert.strictEqual(await (await f(url + 'slow')).text(), 'xxxxxx');          // 600 ms in all, never quiet for 250
  await assert.rejects(guardFetch(fetch)(url + 'silent', { answerMs: 100 }), /no answer/);
  const ctl = new AbortController();
  setTimeout(() => ctl.abort(), 50);
  await assert.rejects(guardFetch(fetch)(url + 'silent', { signal: ctl.signal }), { name: 'AbortError' });
});

test('saveBody: the file is whole when it resolves; a folder that isn\'t there is an error, not a crash; stopping stops', async () => {
  const dir = tmp();
  const big = Buffer.alloc(3 * 1024 * 1024, 7);
  let got = 0;
  await saveBody(new Response(big).body, path.join(dir, 'a'), c => { got += c.length; });
  assert.ok(fs.readFileSync(path.join(dir, 'a')).equals(big));
  assert.strictEqual(got, big.length);
  await assert.rejects(saveBody(new Response(big).body, path.join(dir, 'none', 'a')), /Couldn't write to this PC's drive \(ENOENT\)/);
  await assert.rejects(saveBody(new Response(big).body, path.join(dir, 'b'), () => { throw new Error('cancelled'); }), /cancelled/);
  fs.unlinkSync(path.join(dir, 'b'));                                           // (the file is let go of: Windows would refuse)
});

test('saveBody: a full drive says so', { skip: !fs.existsSync('/dev/full') && 'no /dev/full here' }, async () => {
  await assert.rejects(saveBody(new Response(Buffer.alloc(200000)).body, '/dev/full'), /drive is full/);
});

test('the window: kept where it was while that is on a screen, else the middle of the main one', () => {
  const main = { x: 0, y: 0, width: 1920, height: 1040 }, left = { x: -1920, y: 0, width: 1920, height: 1080 };
  const b = { x: -1800, y: 40, width: 1400, height: 900 };
  assert.deepStrictEqual(fitBounds(b, [main, left]), b);
  assert.deepStrictEqual(fitBounds(b, [main]), { width: 1400, height: 900 });    // (that monitor is unplugged)
  assert.deepStrictEqual(fitBounds({ x: 100, y: 1035, width: 1400, height: 900 }, [main]), { width: 1400, height: 900 });
  assert.deepStrictEqual(fitBounds({ x: 'a', y: null, width: 0 }, [main]), {});
  for (const none of [null, undefined, 5, []]) assert.deepStrictEqual(fitBounds(none, [main]), {});
  for (const bad of ['', 'null', '[]', '"x"', '{bro']) assert.deepStrictEqual(readState(bad), {}, bad);
  assert.deepStrictEqual(readState('{"max":true}'), { max: true });
});
