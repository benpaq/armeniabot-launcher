'use strict';
// node scripts/nook-link-smoke.js <Nookery.exe>: the Windows build's line to the app works (nook-native.yml). Starts the
// program the way the app does (no disc: it can't play, but it says hello on the line as it starts), checks the
// hello carries the key, tells it to close (X) and reports whether it did. Fails only if the hello never comes.
const net = require('net');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const exe = path.resolve(process.argv[2]);
const key = 'smoke' + Date.now();
const user = fs.mkdtempSync(path.join(os.tmpdir(), 'nook-smoke-'));
let hello = false, done = false;
const srv = net.createServer(sock => {
  let buf = Buffer.alloc(0);
  sock.on('data', chunk => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      const nl = buf.indexOf(10);
      if (nl < 0) return;
      const m = /^(\S) (\d+) (.*)$/.exec(buf.subarray(0, nl).toString('utf8'));
      if (!m || buf.length < nl + 1 + Number(m[2])) return;
      const body = buf.subarray(nl + 1, nl + 1 + Number(m[2])).toString('utf8');
      buf = buf.subarray(nl + 1 + Number(m[2]));
      console.log(`game -> app: ${m[1]} ${m[3]} ${body.slice(0, 200)}`);
      if (m[1] === 'H' && body === key) {
        hello = true;
        sock.write('N 5 -\nSmoke');
        sock.write('O 6 -\n1 -1 0');
        setTimeout(() => sock.write('X 0 -\n'), 8000);
      }
    }
  });
  sock.on('error', () => {});
});
srv.listen(0, '127.0.0.1', () => {
  const env = { ...process.env, ARMENIABOT_BRIDGE_PORT: String(srv.address().port), ARMENIABOT_BRIDGE_KEY: key, ARMENIABOT_NOOK_LATEST: path.join(user, 'town', 'latest.gci') };
  const p = spawn(exe, ['--disc', path.join(user, 'no-disc.iso'), '--user-dir', user], { cwd: path.dirname(exe), env, stdio: ['ignore', 'pipe', 'pipe'] });
  p.stdout.on('data', d => process.stdout.write(`[out] ${d}`));
  p.stderr.on('data', d => process.stdout.write(`[err] ${d}`));
  const end = (why, ok) => { if (done) return; done = true; console.log(why); try { p.kill(); } catch { /* gone */ } srv.close(); process.exit(ok ? 0 : 1); };
  p.on('exit', code => end(`the program ended (${code}); hello ${hello ? 'came' : 'never came'}`, hello));
  setTimeout(() => end(`still running after 40 s (killed); hello ${hello ? 'came' : 'never came'}`, hello), 40000);
});
