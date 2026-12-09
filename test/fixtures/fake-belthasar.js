'use strict';
// A stand-in for Belthasar.exe (the engine's native_host.c): the line to the app, the start's options and go, the
// party's frames, and what the game says back (a press, a hash, who walks, an achievement, a save, its counters).
const net = require('net');
const fs = require('fs');
const [port, key] = String(process.env.CT_BRIDGE || '').split(':');
const files = fs.readdirSync('.').filter(f => /^ct_/.test(f) && !f.endsWith('.sha')).sort();
console.log(`args ${process.argv.slice(2).join(' ')}`);
console.log(`files ${files.join(',')}`);
console.log(`settings ${process.env.CT_SETTINGS ? 'yes' : 'no'}`);
const s = net.connect(Number(port), '127.0.0.1');
const out = (t, b) => { const h = Buffer.alloc(5); h.writeUInt32LE(1 + b.length, 0); h[4] = t.charCodeAt(0); s.write(Buffer.concat([h, b])); };
const f64 = (...v) => { const b = Buffer.alloc(8 * v.length); v.forEach((x, i) => b.writeDoubleLE(x, 8 * i)); return b; };
const i32 = (...v) => { const b = Buffer.alloc(4 * v.length); v.forEach((x, i) => b.writeInt32LE(x, 4 * i)); return b; };
s.on('connect', () => out('K', Buffer.from(key || '')));
let buf = Buffer.alloc(0), flags = [], frames = 0, go = false;
s.on('data', d => {
  buf = Buffer.concat([buf, d]);
  while (buf.length >= 5) {
    const n = buf.readUInt32LE(0); if (buf.length < 4 + n) break;
    const t = String.fromCharCode(buf[4]), b = buf.subarray(5, 4 + n); buf = buf.subarray(4 + n);
    if (t === 'F') { flags.push(`${b.readInt32LE(0)}=${b.readInt32LE(4)}`); if (go) console.log(`live flag ${flags[flags.length - 1]}`); }
    else if (t === 'G') {
      go = true;
      console.log(`flags ${flags.join(' ')}`);
      const p = Buffer.alloc(26); p.writeDoubleLE(7, 0); p.writeUInt16LE(0x0080, 8); p.writeDoubleLE(3, 10); p.writeDoubleLE(1, 18);
      out('S', p);
      out('H', f64(120, 12345));
      out('R', i32(0, 1, -1, 0, 1, 2, 3));
      out('A', i32(13, -1, 0));
      out('I', f64(...Array.from({ length: 16 }, (_, i) => i)));
      let sram = Buffer.alloc(0x2000, 0x42);
      try { sram = fs.readFileSync('ct_sram.srm'); } catch { /* new game */ }
      const v = Buffer.alloc(12 + sram.length + 4 + 3);
      v.writeDoubleLE(99, 0); v.writeUInt32LE(sram.length, 8); sram.copy(v, 12); v.writeUInt32LE(3, 12 + sram.length); v.set([1, 2, 3], 16 + sram.length);
      out('V', v);
    } else if (t === 'P') { frames += (b.length - 4) / 9; console.log(`frames ${b.readInt32LE(0)}+${(b.length - 4) / 9} (${frames})`); }
    else if (t === 'Q') { console.log('quit'); process.exit(0); }
  }
});
s.on('close', () => process.exit(0));
setTimeout(() => process.exit(5), 20000);
