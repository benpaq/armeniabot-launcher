'use strict';
// stands in for Nookery.exe (Animal Crossing, native/nook-src) in test/nook.test.js: the town link the way
// native_link.cpp speaks it. --check-disc says "ok" for a file whose name has "good" in it. Otherwise: says hello,
// tells what it got (N, O, C, W, P, B, U), sends a town message, an event, "a save was written", asks for an HD picture
// and does a remerge when asked; closes on X (or when the app's line goes).
const fs = require('fs');
const net = require('net');
const path = require('path');
const { frame } = require('../../src/native/crystal');
// (the game's reader takes any letter: the app's 't' is lower case)
function reader(onFrame) {
  let buf = Buffer.alloc(0);
  return chunk => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      const nl = buf.indexOf(10);
      if (nl < 0) return;
      const m = /^([A-Za-z]) (\d+) (.*)$/.exec(buf.subarray(0, nl).toString('utf8'));
      if (!m) throw new Error('bad header');
      const len = Number(m[2]);
      if (buf.length < nl + 1 + len) return;
      const data = buf.subarray(nl + 1, nl + 1 + len);
      buf = buf.subarray(nl + 1 + len);
      onFrame(m[1], m[3] === '-' ? '' : m[3], data);
    }
  };
}
const args = process.argv.slice(2);
const at = k => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
if (at('--check-disc') !== null) { console.log(/good/.test(at('--check-disc')) ? 'ok' : 'unsupported'); process.exit(0); }
const user = at('--user-dir');
const sock = net.connect(Number(process.env.ARMENIABOT_BRIDGE_PORT), '127.0.0.1');
const send = (op, name, data) => sock.write(frame(op, name, data));
const say = t => send('L', '', t);
sock.on('connect', () => {
  send('H', '', process.env.ARMENIABOT_BRIDGE_KEY);
  say(`started disc=${path.basename(at('--disc'))} latest=${path.relative(user, process.env.ARMENIABOT_NOOK_LATEST)}`);
  send('S', '', Buffer.from([2, 9, 9]));
  send('E', '', '{"t":"ready","land":"Leaf","slot":0,"name":"Ben"}');
  fs.mkdirSync(path.join(user, 'save', 'card_a'), { recursive: true });
  // (a save the size of a real one: "GAFE01" and the game's words)
  const save = Buffer.alloc(0x26040);
  save.write('GAFE01', 0, 'latin1'); save.write('saved by the game', 0x40, 'latin1');
  fs.writeFileSync(path.join(user, 'save', 'card_a', 'DobutsunomoriP_MURA.gci'), save);
  send('D', '', '');
  send('V', '', String(50 | (60 << 8) | (70 << 16)));
  const pic = path.join(user, 'texture_pack', 'pics', 'a.dds');
  send('T', '7', pic);
  // (FAKE_NOOK_END: its window is closed, or it crashes)
  if (process.env.FAKE_NOOK_END === 'window') setTimeout(() => { send('Q', '', 'window'); setTimeout(() => process.exit(0), 50); }, 300);
  if (process.env.FAKE_NOOK_END === 'crash') setTimeout(() => process.exit(3), 300);
});
sock.on('data', reader((op, name, data) => {
  const t = data.toString('utf8');
  if (op === 'B') say(`B ${[...data].join(',')}`);
  else if (op === 'P') say(`P ${name} ${t.split('\n')[0]} ${data.length > t.split('\n')[0].length + 1 ? 'pic ' + (data.length - t.indexOf('\n') - 1) : 'nopic'}`);
  else if (op === 'M') send('M', name, fs.existsSync(t) ? '1' : '-2');
  else if (op === 'X') { say('closing'); setTimeout(() => process.exit(0), 50); }
  else say(`${op} ${name} ${t}`);
}));
sock.on('error', () => process.exit(3));
sock.on('close', () => process.exit(0));
