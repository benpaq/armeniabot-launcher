'use strict';
// A stand-in for khdays-native.exe (test/kh.test.js): connects to the app's line as the real game does
// (KHDAYS_APP_LINE), says it is in the mission, echoes each datagram from the room back to it with the addresses
// swapped, starts the mission the room asks for, and ends one when told "end" in a datagram.
const net = require('net');
const fs = require('fs');
const port = +process.env.KHDAYS_APP_LINE;
const ip = +process.env.KHDAYS_APP_IP || 0;
const sock = net.connect(port, '127.0.0.1');
function send(type, body) {
  const b = Buffer.isBuffer(body) ? body : Buffer.from(body);
  const h = Buffer.alloc(5); h.writeUInt32LE(b.length + 1, 0); h[4] = type.charCodeAt(0);
  sock.write(Buffer.concat([h, b]));
}
let buf = Buffer.alloc(0);
sock.on('connect', () => {
  send('L', `fake: up, ip ${ip}, deck ${process.env.KHDAYS_DECK || '-'}, mission ${process.env.KHDAYS_AUTO_MISSION}`);
  send('E', JSON.stringify({ t: 'pilot', state: 1 }));
  setTimeout(() => send('E', JSON.stringify({ t: 'pilot', state: 2 })), 50);
  // (the settings file the app laid down, for the test to see)
  try { send('L', 'fake: settings ' + fs.readFileSync('saves/settings.ini', 'utf8').trim()); } catch { send('L', 'fake: no settings'); }
  // a datagram to the room, as the game's session does: [to ip][to port][from port][bytes]
  const d = Buffer.alloc(8 + 5); d.writeUInt32BE(0xc0a80002, 0); d.writeUInt16BE(33582, 4); d.writeUInt16BE(40001, 6); d.write('hello', 8);
  send('D', d);
});
sock.on('data', chunk => {
  buf = Buffer.concat([buf, chunk]);
  while (buf.length >= 4 && buf.length >= 4 + buf.readUInt32LE(0)) {
    const n = buf.readUInt32LE(0), type = String.fromCharCode(buf[4]), body = buf.subarray(5, 4 + n);
    buf = buf.subarray(4 + n);
    if (type === 'M') send('L', `fake: mission ${body.toString()}`);
    if (type === 'D') {
      const text = body.subarray(8).toString();
      if (text === 'end') {
        send('E', JSON.stringify({ t: 'mend', r: [46, 0, 1, 61000, 0, 2], n: 1 }));
        fs.mkdirSync('saves', { recursive: true });
        fs.writeFileSync('saves/settings.ini', '[video]\nscale = 4\n');
        setTimeout(() => process.exit(0), 100);
        continue;
      }
      const back = Buffer.from(body); body.copy(back, 0, 0, 4); back.writeUInt16BE(body.readUInt16BE(6), 4); back.writeUInt16BE(body.readUInt16BE(4), 6);
      send('D', back);
    }
  }
});
sock.on('error', () => process.exit(3));
