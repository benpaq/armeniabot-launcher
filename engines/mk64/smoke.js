'use strict';
// A quick check of a Mario Kart 64 engine build (CI, mk64-engine.yml): it starts the program the way the app does
// (src/native/mk64.js: SHIP_HOME, MK64_BRIDGE) and waits for its hello on the line with the right key, then tells it
// to quit. Nothing of the game runs (no game files, no ROM here). usage: node smoke.js <exe> [seconds]
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const exe = path.resolve(process.argv[2] || '');
const wait = (Number(process.argv[3]) || 60) * 1000;
const key = 'smoke' + Date.now();
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mk64-smoke-'));
let ok = false;
const quit = buf => { const h = Buffer.alloc(5); h.writeUInt32LE(1, 0); h[4] = 'q'.charCodeAt(0); buf.write(h); };
const srv = net.createServer(s => {
  let buf = Buffer.alloc(0);
  s.on('error', () => {});
  s.on('data', d => {
    buf = Buffer.concat([buf, d]);
    while (buf.length >= 4 && buf.length >= 4 + buf.readUInt32LE(0)) {
      const n = buf.readUInt32LE(0), t = String.fromCharCode(buf[4]), body = buf.subarray(5, 4 + n);
      buf = buf.subarray(4 + n);
      if (t === 'h') {
        ok = body.toString('utf8') === key;
        console.log(`[smoke] hello from the game, key ${ok ? 'right' : 'WRONG'}`);
        quit(s);
        setTimeout(() => { try { g.kill(); } catch { /* gone */ } }, 3000);
      }
    }
  });
});
let g;
srv.listen(0, '127.0.0.1', () => {
  g = spawn(exe, [], { cwd: path.dirname(exe), env: { ...process.env, SHIP_HOME: home, MK64_BRIDGE: `${srv.address().port}:${key}` }, stdio: ['ignore', 'pipe', 'pipe'] });
  const out = d => String(d).split(/\r?\n/).filter(Boolean).slice(0, 40).forEach(l => console.log(`[game] ${l}`));
  g.stdout.on('data', out);
  g.stderr.on('data', out);
  g.on('error', err => { console.error(`[smoke] could not start it: ${err.message}`); process.exit(1); });
  // it must leave by itself, cleanly, once told to quit (not killed, not a crash on the way out)
  g.on('exit', (code, sig) => {
    console.log(`[smoke] the game ended (${code === null ? sig : code})`);
    if (ok && code !== 0) console.error('[smoke] the game did not quit cleanly');
    process.exit(ok && code === 0 ? 0 : 1);
  });
  setTimeout(() => { console.error('[smoke] no hello in time'); try { g.kill(); } catch { /* gone */ } process.exit(1); }, wait);
});
