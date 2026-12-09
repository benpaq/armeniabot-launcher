'use strict';
// a made-up 8 MB cartridge (.z64 order). Its boot code (run from the RSP's memory at 0xA4000040, as a real one is)
// starts the video interface's vertical interrupt (so frames end), then counts in RDRAM at 0x80100000 forever.
function cart(seed = 1) {
  const b = Buffer.alloc(8 * 1024 * 1024);
  b.writeUInt32BE(0x80371240, 0); b.writeUInt32BE(0x0000000f, 4); b.writeUInt32BE(0x80000400, 8);
  Buffer.from('ARMENIABOT TEST     ').copy(b, 0x20);
  const code = [
    0x3c0ba440, // lui   t3, 0xa440        (the video interface)
    0x240c0002, // addiu t4, zero, 2
    0xad6c000c, // sw    t4, 0x0c(t3)       VI_V_INTR = 2
    0x240c020d, // addiu t4, zero, 525
    0xad6c0018, // sw    t4, 0x18(t3)       VI_V_SYNC = 525 (NTSC): the vertical interrupt starts
    0x3c088010, // lui   t0, 0x8010
    0x24090000 | (seed & 0x7fff), // addiu t1, zero, seed
    0x8d0a0000, // lw    t2, 0(t0)          <- loop
    0x01495021, // addu  t2, t2, t1
    0xad0a0000, // sw    t2, 0(t0)
    0x09000017, // j     0xa400005c         (the lw)
    0x00000000  // nop
  ];
  code.forEach((w, i) => b.writeUInt32BE(w >>> 0, 0x40 + i * 4));
  for (let i = 0x1000; i < b.length; i += 4) b.writeUInt32BE(((i * 2654435761) ^ seed) >>> 0, i);
  return b;
}

module.exports = { cart };
