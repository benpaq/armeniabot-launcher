'use strict';
const test = require('node:test');
const assert = require('node:assert');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createPresence, activityFor, encode, decode } = require('../src/presence');

// a stand-in for the Discord app's local pipe: answers the handshake with READY and keeps every frame
function fakeDiscord(file) {
  const got = [];
  const srv = net.createServer(s => {
    let buf = Buffer.alloc(0);
    s.on('data', d => {
      const r = decode(Buffer.concat([buf, d])); buf = r.rest;
      for (const f of r.frames) {
        got.push(f);
        if (f.op === 0) s.write(encode(1, { cmd: 'DISPATCH', evt: 'READY', data: { v: 1 } }));
        else if (f.op === 1) s.write(encode(1, { cmd: f.data.cmd, nonce: f.data.nonce, data: {} }));
      }
    });
  });
  return new Promise(res => srv.listen(file, () => res({ srv, got })));
}
const wait = ms => new Promise(r => setTimeout(r, ms));

test('activity: the game, what is happening in it, time played, cover; nothing too long', () => {
  const a = activityFor({ id: 'crystal', title: 'Procedural Crystal', state: 'Route 3', image: 'https://play.armeniabot.com/covers/crystal.png' }, 1700000000000, 'https://play.armeniabot.com');
  assert.strictEqual(a.details, 'Playing Procedural Crystal');
  assert.strictEqual(a.state, 'Route 3');
  assert.strictEqual(a.timestamps.start, 1700000000000);
  assert.strictEqual(a.assets.large_image, 'https://play.armeniabot.com/covers/crystal.png');
  assert.deepStrictEqual(a.buttons, [{ label: 'Play on armeniabot', url: 'https://play.armeniabot.com/' }]);
  const b = activityFor({ id: '', state: 'x'.repeat(300), image: 'http://not-https/x.png' }, 0, 'http://localhost:8120');
  assert.strictEqual(b.details, 'In the library');
  assert.strictEqual(b.state.length, 128);
  assert.strictEqual(b.assets, undefined);
  assert.strictEqual(b.buttons, undefined);
  assert.strictEqual(activityFor(null, 0, ''), null);
});

test('talks to Discord: handshake with the app id, shows the game, clears it when the setting goes off', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abrpc-'));
  // (Windows: a named pipe, like Discord's own; elsewhere a socket file)
  const sockFile = process.platform === 'win32' ? `\\\\?\\pipe\\abrpc-test-${process.pid}-${Date.now()}` : path.join(dir, 'discord-ipc-0');
  const { srv, got } = await fakeDiscord(sockFile);
  let on = true;
  const p = createPresence({ getClientId: async () => '123456789012345678', enabled: () => on, server: 'https://play.armeniabot.com', paths: () => [path.join(dir, 'nope'), sockFile], log: { warn() {} } });
  p.setGame({ id: 'rogue', title: 'PokéRogue', state: 'Wave 12' });
  p.start();
  await wait(300);
  assert.deepStrictEqual(got[0], { op: 0, data: { v: 1, client_id: '123456789012345678' } });
  const shown = got.filter(f => f.op === 1).map(f => f.data.args.activity);
  assert.strictEqual(shown[0].details, 'Playing PokéRogue');
  assert.strictEqual(shown[0].state, 'Wave 12');
  p.setGame({ id: 'rogue', title: 'PokéRogue', state: 'Wave 12' });   // the same again: nothing sent
  await wait(100);
  assert.strictEqual(got.filter(f => f.op === 1).length, 1);
  on = false; p.refresh();
  await wait(200);
  const last = got.filter(f => f.op === 1).pop();
  assert.strictEqual(last.data.args.activity, null);
  p.stop(); srv.close();
});

test('no Discord running: nothing breaks', async () => {
  const p = createPresence({ getClientId: async () => '123456789012345678', enabled: () => true, paths: () => ['/nonexistent/discord-ipc-0'], log: { warn() {} } });
  p.start(); p.setGame({ id: 'x', title: 'X' });
  await wait(150);
  assert.strictEqual(p.state().ready, false);
  p.stop();
});
