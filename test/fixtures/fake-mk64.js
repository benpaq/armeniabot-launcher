'use strict';
// A stand-in for Spaghettify.exe (src/port/mk64_native.cpp in the engine): the line to the app, the settings, two
// frames asked for (pace, then the race's pads), what the game says (racing, an achievement, back), a face, quit.
const net = require('net');
const fs = require('fs');
const [port, key] = String(process.env.MK64_BRIDGE || '').split(':');
const home = process.env.SHIP_HOME || '';
console.log(`home files ${fs.readdirSync(home).sort().join(',')}`);
const s = net.connect(Number(port), '127.0.0.1');
const out = (t, b = Buffer.alloc(0)) => { const h = Buffer.alloc(5); h.writeUInt32LE(1 + b.length, 0); h[4] = t.charCodeAt(0); s.write(Buffer.concat([h, b])); };
s.on('connect', () => out('h', Buffer.from(key || '')));
let buf = Buffer.alloc(0), frames = 0;
function ask() {
  out('P');
}
s.on('data', d => {
  buf = Buffer.concat([buf, d]);
  while (buf.length >= 5) {
    const n = buf.readUInt32LE(0); if (buf.length < 4 + n) break;
    const t = String.fromCharCode(buf[4]), b = buf.subarray(5, 4 + n); buf = buf.subarray(4 + n);
    if (t === 'c') { console.log(`settings ${b.toString()}`); ask(); }
    else if (t === 'p') {
      const k = b.readInt32LE(0);
      console.log(`pace ${k} nodraw ${b[4]}`);
      if (k > 0) {
        // the race's pads for this frame: pad 0 is this PC's own (A held)
        const q = Buffer.alloc(12 + 20 * 8); q.writeUInt32LE(20, 0); q.writeUInt32LE(8, 4); q.writeUInt32LE(0xabcdef, 8); q[12 + 1] = 0x80;
        out('D', q);
      } else ask();
    } else if (t === 'd') {
      frames++;
      console.log(`pads ${b.length} racer2 ${b[20 + 1].toString(16)}`);
      if (frames === 1) { out('R'); const a = Buffer.alloc(28); a.writeInt32LE(1, 0); a.writeInt32LE(5, 4); out('A', a); }
      if (frames === 2) out('B');
      if (frames < 2) ask();
    } else if (t === 'f') console.log(`face ${b[0]} ${b.length - 1}`);
    else if (t === 'q') { console.log('quit'); process.exit(0); }
  }
});
s.on('close', () => process.exit(0));
setTimeout(() => process.exit(5), 20000);
