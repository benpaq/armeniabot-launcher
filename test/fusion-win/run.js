'use strict';
// TEST ONLY: the Infinite Fusion native port on a real Windows machine (GitHub's), without the app's window: the real
// src/native/fusion.js downloads the game (2.4 GB, from the game's GitHub), starts the real Game.exe with our scripts
// and a test script, carries the bridge files, and hears the save files. A stand-in page records what it's told.
// Pictures of the game are printed into the log as base64 between ===SHOT=== lines.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const http = require('http');
const { createFusion } = require('../../src/native/fusion');

const here = __dirname;
const work = process.env.FUSION_WORK || path.join(require('os').tmpdir(), 'fusion-test');
const manifest = zlib.gunzipSync(fs.readFileSync(path.join(here, 'manifest.json.gz')));

// a stand-in bot: only /pif/manifest.json (the rest comes from GitHub)
const srv = http.createServer((req, res) => {
  if (req.url.startsWith('/pif/manifest.json')) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(manifest); return; }
  res.writeHead(404); res.end();
});
const events = [];
srv.listen(0, '127.0.0.1', async () => {
  const server = `http://127.0.0.1:${srv.address().port}`;
  const seen = [];
  let page = null, done = null;
  const finished = new Promise(r => { done = r; });
  const F = createFusion({
    server, fetch: (u, o) => fetch(u, o),
    dataDir: path.join(work, 'native', 'fusion'),
    appData: process.env.APPDATA,
    runtime: gameDir => ({ exe: path.join(gameDir, 'Game.exe'), args: [] }),
    pickFolder: async () => null,
    emit: ev => { events.push(ev); if (ev.type !== 'state' || ev.state !== 'starting') console.log('[emit]', JSON.stringify(ev)); },
    log: { info: (...a) => console.log(...a), warn: (...a) => console.log(...a), error: (...a) => console.log(...a) },
    openPage: (url, { closed }) => {
      console.log('[page] open', url.replace(/t=[0-9a-f]+/, 't=…'));
      page = { closed };
      return {
        send: (ch, ...a) => {
          if (ch === 'fusion:status') { if (!seen.includes(String(a[0]).slice(0, 30))) { seen.push(String(a[0]).slice(0, 30)); } process.stdout.write(`\r${a[0]}          `); return; }
          if (ch === 'fusion:out') { for (const l of String(a[0]).split('\n').filter(Boolean)) console.log('[game→page]', l.slice(0, 300)); return; }
          if (ch === 'fusion:save') {
            const [name, data] = a;
            console.log(`[save] ${name} ${data.length} bytes`);
            if (/^shot\d+\.png$/.test(name)) { console.log(`===SHOT=== ${name}`); console.log(Buffer.from(data).toString('base64')); console.log('===SHOT=== end'); }
            return;
          }
          if (ch === 'fusion:exit') { console.log('[page] exit', JSON.stringify(a)); done(a); return; }
          console.log('[page]', ch, JSON.stringify(a).slice(0, 200));
        },
        show: () => console.log('[page] show'), hide: () => console.log('[page] hide'),
        close: () => console.log('[page] close'), isDestroyed: () => false, owns: () => true
      };
    }
  });
  F.launch({ ticket: '0123456789abcdef0123456789abcdef' });
  const t0 = Date.now();
  F.ipc('prepare');
  const scripts = fs.readdirSync(path.join(here, 'scripts')).filter(n => /^0(0[1-9]|1\d)_.*\.rb$/.test(n)).sort()
    .map(n => [n, fs.readFileSync(path.join(here, 'scripts', n), 'utf8')]);
  scripts.push(['099_test.rb', fs.readFileSync(path.join(here, '099_test.rb'), 'utf8')]);
  const preload = [['armenia_web.rb', fs.readFileSync(path.join(here, 'scripts', '000_web.rb'), 'utf8')]];
  try {
    const r = await F.ipc('start', { uid: '1234567', slot: 1, files: {}, boot: JSON.stringify({ action: 'new', lang: 0 }), scripts, preload });
    console.log(`\n[test] files ready + started in ${Math.round((Date.now() - t0) / 1000)} s:`, JSON.stringify(r));
  } catch (err) { console.log('\n[test] start failed:', err.stack || err); process.exit(1); }
  // the page's message to the game: the bar over the game (011_native.rb)
  setTimeout(() => F.ipc('in', JSON.stringify({ t: 'ntoast', text: 'Hello from the app (native port test)' })), 6000);
  setTimeout(() => F.ipc('in', JSON.stringify({ t: 'ntoast', text: 'Waiting for your friend to join your co-op run…', hold: true })), 14000);
  const timeout = setTimeout(() => { console.log('[test] timeout'); done(['timeout']); }, 6 * 60 * 1000);
  const end = await finished;
  clearTimeout(timeout);
  const log = path.join(work, 'native', 'fusion', 'fusion-native.log');
  try { console.log('---- fusion-native.log\n' + fs.readFileSync(log, 'utf8').slice(-6000)); } catch { /* none */ }
  F.stop();
  srv.close();
  process.exit(end && end[0] === 0 ? 0 : 1);
});
