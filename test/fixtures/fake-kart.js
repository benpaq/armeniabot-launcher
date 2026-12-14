'use strict';
// A stand-in for the Mario Kart: Double Dash!! PC build (GCN_PAGE_HOST, page_host.cpp): it dials the app's line from
// MKDD_BRIDGE, says the key, asks the page's room service once, opens a race link, sends on it, waits for one message
// back, says a hook, then starts over (an 'L' with its environment) and ends, as the game does going into a race.
// FAKE_KART=crash ends it with exit code 3 instead; FAKE_KART=wait waits for 'q'.
const net = require('net');
const [port, key] = String(process.env.MKDD_BRIDGE || '').split(':');
const msg = (t, b) => { const d = Buffer.from(b || []); const h = Buffer.alloc(5); h.writeUInt32LE(d.length + 1, 0); h[4] = t.charCodeAt(0); return Buffer.concat([h, d]); };
const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n, 0); return b; };
console.log(`[fake-kart] cwd ${process.cwd()} disc ${process.env.GCN_GAME_IMAGE} files ${process.env.MKDD_PAGE_FILES} rollback ${process.env.MKDD_WEB_ROLLBACK || '-'} stacks ${process.env.GCN_OWNED_STACKS || '-'} overlay ${process.env.GCN_DISC_OVERLAY || '-'} home ${process.env.FAKE_HOME_LEAK || '-'}`);
const s = net.connect(+port, '127.0.0.1', () => {
  s.write(msg('h', key));
  if (process.env.FAKE_KART === 'crash') { setTimeout(() => process.exit(3), 100); return; }
  if (process.env.FAKE_KART === 'wait') return;
  s.write(msg('S', Buffer.concat([u32(1), Buffer.from('room\0{"op":"state"}')])));
});
let buf = Buffer.alloc(0);
s.on('data', d => {
  buf = Buffer.concat([buf, d]);
  while (buf.length >= 5 && buf.length >= 4 + buf.readUInt32LE(0)) {
    const n = buf.readUInt32LE(0), t = String.fromCharCode(buf[4]), p = buf.subarray(5, 4 + n);
    buf = buf.subarray(4 + n);
    if (t === 'q') { console.log('[fake-kart] asked to quit'); process.exit(0); }
    if (t === 's') {
      console.log(`[fake-kart] service ${p.readUInt32LE(0)} ${p.readInt32LE(4)} ${p.subarray(8)}`);
      s.write(msg('O', Buffer.concat([u32(1), Buffer.from('net?room=x\0{"hello":1}')])));
      s.write(msg('W', Buffer.concat([u32(1), Buffer.from([1, 2, 3])])));
    }
    if (t === 'm') {
      console.log(`[fake-kart] relay ${p.readUInt32LE(0)} ${[...p.subarray(4)].join(',')}`);
      s.write(msg('G', Buffer.from('kartStage\0race')));
      s.write(msg('L', Buffer.from('MKDD_NET_ROOM_ID=abc\nPATH=/x\nGCN_CLOCK=virtual\n')));
      setTimeout(() => process.exit(0), 150);
    }
  }
});
s.on('error', () => process.exit(4));
