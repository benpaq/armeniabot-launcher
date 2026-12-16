'use strict';
// Pokémon Boundless on the real LÖVE 11.5 (ARMENIABOT_LOVE, or the one scripts/fetch-love.js puts in native/love):
// a step into another game starts the game again inside the same program. Its new window must come back where the
// old one was, full screen again if it was, and not stay hidden off screen (the PC app's "half open, choppy music").
// Skipped with no LÖVE, or with no screen to open a window on.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { createBoundless } = require('../src/native/boundless');
const { sha20 } = require('../src/native/gamefiles');

const ROOT = path.join(__dirname, '..');
const LOVE = process.env.ARMENIABOT_LOVE || path.join(ROOT, 'native', 'love', process.platform === 'win32' ? 'love.exe' : 'AppRun');
const noScreen = process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY;

test('Boundless on the real LÖVE: a restart by itself brings the window back, full screen again', { skip: (!fs.existsSync(LOVE) && 'no LÖVE here') || (noScreen && 'no screen') }, async (t) => {
  const files = ['conf.lua', 'main.lua'].map(n => [n, fs.readFileSync(path.join(__dirname, 'fixtures', 'boundless-love', n))]);
  let blob = Buffer.alloc(0);
  const list = files.map(([n, b]) => { const e = [n, blob.length, blob.length + b.length]; blob = Buffer.concat([blob, b]); return e; });
  const pkg = { name: 'game.data', uuid: sha20(blob), size: blob.length, files: list };
  const srv = http.createServer((req, res) => {
    const p = new URL(req.url, 'http://x').pathname.replace(/^\/boundless\//, '');
    if (p === 'game.js') return res.end(`var PACKAGES = ${JSON.stringify([pkg])};\n`);
    if (p === 'game.data') return res.end(blob);
    res.writeHead(404); res.end();
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  // (not under /tmp: the game's /tmp files are the native layer's own, in memory)
  const data = fs.mkdtempSync(path.join(os.homedir(), '.bll-'));
  const phase = path.join(data, 'phase.txt');
  process.env.BL_TEST_PHASE = phase;
  const sent = [];
  let ended;
  const done = new Promise(r => (ended = r));
  const page = { send: (ch, ...a) => sent.push([ch, ...a]), show() {}, hide() {}, close() { page.dead = true; }, isDestroyed: () => !!page.dead, owns: () => true };
  const b = createBoundless({
    server: `http://127.0.0.1:${srv.address().port}`, fetch: globalThis.fetch, dataDir: data,
    shimDir: [path.join(ROOT, 'native', 'common'), path.join(ROOT, 'native', 'boundless')],
    runtime: () => ({ exe: LOVE, args: [] }), saveRoot: () => data, roms: { folder: data },
    openPage: () => page, emit: e => { if (e.type === 'ended') ended(); }, log: { info() {}, warn() {}, error() {} }
  });
  const logNow = () => { try { return fs.readFileSync(b.logFile, 'utf8'); } catch { return ''; } };
  // a machine with no OpenGL 2.1 (GitHub's Windows runners: GDI Generic 1.1) can't open the game's window at all
  const NO_GL = /Unable to create OpenGL window/;
  const waitFor = (what, f, ms = 30000) => new Promise((r, j) => { const t0 = Date.now(); const i = setInterval(() => { if (f() || NO_GL.test(logNow())) { clearInterval(i); r(); } else if (Date.now() - t0 > ms) { clearInterval(i); j(new Error(what + '\n' + logNow().slice(-3000))); } }, 50); });
  const noGl = () => NO_GL.test(logNow()) && (t.skip('no OpenGL 2.1 on this machine'), true);
  try {
    b.launch({ ticket: '1234567890.99.sig' });
    // the page: start, go, and the game's window in front (you play)
    b.ipc('start');
    b.ipc('go');
    await waitFor('the game never came in', () => /the game is in/.test(logNow()));
    b.ipc('view', 'game');
    await waitFor('the first run never went full screen and started again', () => sent.some(s => s[0] === 'boundless:link' && s[1] === 'pcgweb:quit'));
    if (noGl()) return;
    // the page reloads (the lobby's "Restarting…" first, then the game again)
    b.ipc('view', 'page');
    b.ipc('start');
    b.ipc('go');
    await waitFor('the game never came back', () => (logNow().match(/the game is in/g) || []).length >= 2);
    b.ipc('view', 'game');
    await waitFor('the window never came back', () => /run2 shown/.test(logNow()));
    const log = logNow();
    assert.match(log, /run1 full=true/);
    assert.match(log, /window shown at .*\(where it was before the restart\)/, 'the place of the window was kept');
    const m = /run2 shown x=(-?\d+) y=(-?\d+) full=(\w+) visible=(\w+)/.exec(log);
    assert.ok(+m[1] > -10000 && +m[2] > -10000, 'on screen: ' + m[0]);
    assert.strictEqual(m[3], 'true', 'full screen again');
    assert.strictEqual(m[4], 'true');
  } finally {
    b.ipc('close');
    await Promise.race([done, new Promise(r => setTimeout(r, 8000))]);
    srv.close();
    delete process.env.BL_TEST_PHASE;
    // (Windows: LÖVE may still hold its folder a moment after it ends; never let that hide the real result)
    if (!process.env.BL_KEEP) try { fs.rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch (e) { console.log('could not remove ' + data + ': ' + e.code); }
  }
});
