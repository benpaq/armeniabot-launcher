'use strict';
// node scripts/kart-standin.js <work folder> <folder with the browser stand-in's mkdd.js + mkdd.wasm>
// Mario Kart: Double Dash!!'s PC build tested without a disc (.github/workflows/kart-test.yml, on Windows):
//   1. kart.js builds the stand-in game (test/fixtures/kart-standin/gen) from native/kart exactly as it builds the
//      real one on a player's PC: the same downloaded tools (each checked by its sha256), the same CMake options
//      (GCN_PAGE_HOST, the online id), only GCN_FAKE_GEN instead of the disc
//   2. races: the PC stand-in against the browser stand-in (Chromium), through the bot's real race relay, with made-up
//      lag; the PC one's online half goes through the line to native.js (the Mario Kart page's own code), as in the
//      app. Each side plays slot 0 once. Both must reach the end with the same checksum (rollback on both sides).
const fs = require('fs');
const path = require('path');
const net = require('net');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { createKart } = require('../src/native/kart');
const { unzip } = require('../src/native/engines');

const [work = path.join(require('os').tmpdir(), 'kart-standin'), wasmDir] = process.argv.slice(2);
const FIX = path.join(__dirname, '..', 'test', 'fixtures', 'kart-standin');
const SRC = path.join(__dirname, '..', 'native', 'kart');
const FRAMES = process.env.FRAMES || '600';
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

// the stand-in disc (mkiso.py): a header, a DOL at 0x4000 that the stand-in "boots", an empty file table
function standinDisc(file) {
  const iso = Buffer.alloc(0x10000);
  iso.write('GM4E01', 0, 'latin1'); iso.writeUInt32BE(0xc2339f3d, 0x1c); iso.write('ROLLBACK STAND-IN', 0x20, 'latin1');
  const dol = 0x4000, fst = 0x8000;
  iso.writeUInt32BE(dol, 0x420); iso.writeUInt32BE(fst, 0x424); iso.writeUInt32BE(16, 0x428); iso.writeUInt32BE(16, 0x42c);
  const h = Buffer.alloc(0x100);
  h.writeUInt32BE(0x100, 0); h.writeUInt32BE(0x80003100, 0x48); h.writeUInt32BE(0x100, 0x90);
  h.writeUInt32BE(0x80100000, 0xd8); h.writeUInt32BE(0x1000, 0xdc); h.writeUInt32BE(0x80004000, 0xe0);
  h.copy(iso, dol);
  iso[fst] = 1; iso.writeUInt32BE(1, fst + 8);
  fs.writeFileSync(file, iso);
  return file;
}

async function build() {
  // the stand-in's code, its checkpoint header pointed at the source being built
  const gen = path.join(work, 'gen');
  fs.mkdirSync(gen, { recursive: true });
  for (const f of fs.readdirSync(path.join(FIX, 'gen'))) {
    let text = fs.readFileSync(path.join(FIX, 'gen', f), 'utf8');
    if (f === 'rbtest.cpp') text = text.replace(/#include "\.\.\/\.\.\/\.\.\/src\/src\/native_checkpoint\.h".*$/m, `#include "${path.join(work, 'source', 'src', 'native_checkpoint.h').replace(/\\/g, '/')}"`);
    fs.writeFileSync(path.join(gen, f), text);
  }
  const k = createKart({
    dataDir: path.join(work, 'data'), workDir: work, sourceDir: () => SRC, unzip, fakeGen: gen, log: console,
    roms: { folder: path.join(work, 'no-roms') }, fetch: globalThis.fetch,
    ...(process.platform === 'win32' ? {} : { tools: () => ({ python: 'python3', llvm: '/usr/bin', cmake: 'cmake', ninja: '/usr/bin/ninja' }), cc: 'clang', cxx: 'clang++', toolchainArgs: process.env.KART_CMAKE_ARGS ? [process.env.KART_CMAKE_ARGS] : [] })
  });
  let last = '';
  const t = setInterval(() => { const s = k.status().building; if (s && s.text !== last) { last = s.text; log(`[build] ${Math.round(s.frac * 100)}% ${s.text}`); } }, 3000);
  const t0 = Date.now();
  try {
    const b = await k.build();
    log(`[build] done in ${((Date.now() - t0) / 1000).toFixed(0)} s: ${b.exe} (online id ${b.compat})`);
    return path.join(work, 'data', 'game', b.exe);
  } catch (err) {
    console.log(fs.readFileSync(path.join(work, 'data', 'kart-build.log'), 'utf8').split('\n').slice(-60).join('\n'));
    throw err;
  } finally { clearInterval(t); }
}

// KART_DIAG=1: before the races, each side plays the race's inputs alone (RB_MODE=netref: no network, no
// rollback) and prints every frame's checksum and its parts; the first frame where the PC and browser builds (or two
// PC runs) differ is shown. Same inputs, same code: any difference is a build or timing one, not the network's.
const DIAG_ENV = { GCN_CATCHUP: '0', RB_MODE: 'netref', RB_ALL: '1', RB_PARTS: '1', RB_WORK: '50', RB_DELAY: '4', GCN_WRITE_WATCH: '1' };
function frameLines(lines) {
  const by = new Map();
  for (const l of lines) { const m = /\[rbtest\] (?:frame|parts) (\d+) (.*)$/.exec(l); if (m) by.set(m[1] + (l.includes(' parts ') ? 'p' : 'h'), m[2]); }
  return by;
}
async function soloPc(exe, frames, tag, extra = {}) {
  const key = crypto.randomBytes(16).toString('hex');
  const srv = net.createServer(c => { c.on('data', () => {}); c.on('error', () => {}); });   // the line: only the key matters
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const run = fs.mkdtempSync(path.join(work, 'solo-'));
  const env = { ...process.env, ...DIAG_ENV, ...extra, RB_FRAMES: String(frames), MKDD_BRIDGE: `${srv.address().port}:${key}`, MKDD_PAGE_FILES: run,
    GCN_GAME_IMAGE: standinDisc(path.join(run, 'disc.iso')), GCN_OWNED_STACKS: '1', SDL_AUDIODRIVER: 'dummy' };
  for (const k of Object.keys(env)) if (env[k] === null) delete env[k];
  const lines = [];
  await new Promise(resolve => {
    const g = spawn(exe, ['--no-input-log'], { env, cwd: run });
    let out = '';
    const on = d => { out += d; let i; while ((i = out.indexOf('\n')) >= 0) { lines.push(out.slice(0, i).trim()); out = out.slice(i + 1); } };
    g.stdout.on('data', on); g.stderr.on('data', on);
    const t = setTimeout(() => { try { g.kill(); } catch { /* gone */ } }, 120000);
    g.on('exit', c => { clearTimeout(t); log(`[diag] ${tag}: exit ${c}, ${lines.filter(l => /DONE/.test(l))[0] || lines.filter(l => /FATAL/.test(l))[0] || 'no DONE'}`); resolve(); });
  });
  srv.close();
  return lines;
}
async function soloWeb(browser, frames) {
  const port = 8700 + Math.floor(Math.random() * 100);
  const relay = spawn(process.execPath, [path.join(FIX, 'relay', 'serve.js')], { env: { ...process.env, PORT: String(port), WWW: path.join(work, 'www') }, stdio: 'ignore' });
  await new Promise(r => setTimeout(r, 800));
  const pg = await browser.newPage();
  const env = Object.entries(DIAG_ENV).filter(([k]) => k !== 'RB_MODE').map(([k, v]) => `${k}=${v}`).join(',');
  await pg.goto(`http://127.0.0.1:${port}/kart/index.html?mode=netref&frames=${frames}&env=${encodeURIComponent(env)}`);
  const t0 = Date.now();
  let lines = [];
  while (Date.now() - t0 < 120000) {
    await new Promise(r => setTimeout(r, 1000));
    lines = await pg.evaluate(() => window.lines || []);
    if (lines.some(l => /DONE|FATAL|ABORT|THROW/.test(l))) break;
  }
  log(`[diag] web: ${lines.filter(l => /DONE/.test(l))[0] || lines.filter(l => /FATAL|ABORT|THROW/.test(l))[0] || 'no DONE'}`);
  await pg.close(); relay.kill();
  return lines;
}
function firstDiff(aName, a, bName, b) {
  const A = frameLines(a), B = frameLines(b);
  for (let t = 0; t < 100000; t++) {
    const ha = A.get(t + 'h'), hb = B.get(t + 'h');
    if (ha === undefined || hb === undefined) { log(`[diag] ${aName} = ${bName} for frames 0-${t - 1}`); return; }
    if (ha !== hb) {
      log(`[diag] ${aName} and ${bName} part at frame ${t}`);
      for (const u of [t - 1, t]) if (u >= 0) { log(`[diag]   ${aName} ${u}: ${A.get(u + 'p')}`); log(`[diag]   ${bName} ${u}: ${B.get(u + 'p')}`); }
      return;
    }
  }
}
async function diag(exe, browser) {
  const frames = 300;
  const pc1 = await soloPc(exe, frames, 'pc run 1');
  const pc2 = await soloPc(exe, frames, 'pc run 2');
  const web = await soloWeb(browser, frames);
  for (const l of pc1.filter(l => /FATAL|rror/.test(l)).slice(0, 5)) log('[diag] pc1 ' + l);
  firstDiff('pc1', pc1, 'pc2', pc2);
  firstDiff('pc1', pc1, 'web', web);
  // the PC's own rollback, no network (RB_MODE=rb: made-up late input, then going back): it must end as ref does
  const ref = await soloPc(exe, frames, 'pc ref', { RB_MODE: 'ref' });
  const rbw = await soloPc(exe, frames, 'pc rb, dirty pages', { RB_MODE: 'rb' });
  const rbv = await soloPc(exe, frames, 'pc rb, dirty pages checked against full copies', { RB_MODE: 'rb', MKDD_MEMORY_VERIFY: '1' });
  const rbf = await soloPc(exe, frames, 'pc rb, full copies', { RB_MODE: 'rb', GCN_WRITE_WATCH: null });
  for (const [n, l] of [['rb dirty', rbw], ['rb verify', rbv], ['rb full', rbf]]) {
    for (const x of l.filter(x => /FATAL|went back|cannot go back|differs/.test(x)).slice(0, 4)) log(`[diag] ${n}: ${x}`);
    firstDiff('ref', ref, n, l);
  }
}

// one race: the PC stand-in in slot `pcSlot`, the browser one in the other
async function race(exe, pcSlot, browser) {
  const KartNativeNet = require(path.join(FIX, 'native.js'));
  const port = 8800 + Math.floor(Math.random() * 100);
  const relay = spawn(process.execPath, [path.join(FIX, 'relay', 'serve.js')], { env: { ...process.env, PORT: String(port), WWW: path.join(work, 'www') }, stdio: ['ignore', 'pipe', 'pipe'] });
  relay.stdout.on('data', d => process.stdout.write('[relay] ' + d));
  relay.stderr.on('data', d => process.stdout.write('[relay!] ' + d));
  const id = 'ab'.repeat(16), adm = ['11'.repeat(16), '22'.repeat(16)];
  const s = pcSlot, w = 1 - s;
  const key = crypto.randomBytes(16).toString('hex');
  let game = null;
  const counts = {};
  const frame = (type, payload) => { const b = Buffer.alloc(5 + payload.length); b.writeUInt32LE(payload.length + 1, 0); b[4] = type.charCodeAt(0); Buffer.from(payload).copy(b, 5); return b; };
  const page = KartNativeNet({
    send: (type, bytes) => { counts[type] = (counts[type] || 0) + 1; if (game) game.write(frame(type, bytes)); },
    service: `http://127.0.0.1:${port}/kart/`, relay: `http://127.0.0.1:${port}/kart/`, base: `http://127.0.0.1:${port}/kart/index.html`,
    onHook: (n, a) => log('[hook]', n, a), onRelaunch: v => log('[relaunch]', Object.keys(v).join(',')), log: console.log
  });
  // the app's side of the line (kart.js): the key, then everything to the page and back
  const srv = net.createServer(c => {
    c.setNoDelay(true);
    let buf = Buffer.alloc(0), ok = false;
    c.on('data', d => {
      buf = Buffer.concat([buf, d]);
      while (buf.length >= 5 && buf.length >= 4 + buf.readUInt32LE(0)) {
        const len = buf.readUInt32LE(0), type = String.fromCharCode(buf[4]), payload = new Uint8Array(buf.subarray(5, 4 + len));
        buf = buf.subarray(4 + len);
        if (!ok) { if (type === 'h' && Buffer.from(payload).toString() === key) { ok = true; game = c; log('[line] the PC game is in'); } else { c.destroy(); return; } continue; }
        counts['<' + type] = (counts['<' + type] || 0) + 1;
        page.handle(type, payload);
      }
    });
    c.on('close', () => { if (game === c) { game = null; page.reset(); } });
    c.on('error', () => {});
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  await new Promise(r => setTimeout(r, 800));
  const env = `RB_MODE=net,RB_SLOT=${w},RB_ADMISSION=${adm[w]},MKDD_NET_ROOM_ID=${id},RB_DELAY=4,RB_WORK=50,GCN_WRITE_WATCH=1,GCN_CATCHUP=0`;
  const pg = await browser.newPage({ viewport: { width: 760, height: 330 } });
  await pg.goto(`http://127.0.0.1:${port}/kart/index.html?frames=${FRAMES}&lag=60&jitter=20&env=${encodeURIComponent(env)}`);
  const run = fs.mkdtempSync(path.join(work, 'run-'));
  const genv = { ...process.env, RB_MODE: 'net', RB_SLOT: String(s), RB_ADMISSION: adm[s], MKDD_NET_ROOM_ID: id, RB_DELAY: '4', RB_WORK: '50', RB_FRAMES: FRAMES,
    MKDD_BRIDGE: `${srv.address().port}:${key}`, MKDD_PAGE_FILES: run, GCN_GAME_IMAGE: standinDisc(path.join(run, 'disc.iso')),
    // (what kart.js adds for a rollback race)
    GCN_OWNED_STACKS: '1', GCN_WRITE_WATCH: '1', SDL_AUDIODRIVER: 'dummy',
    // (the game turns the clock's catch-up off itself when a race boots; the stand-in has no such boot)
    GCN_CATCHUP: '0' };
  const g = spawn(exe, ['--no-input-log'], { env: genv, cwd: run });
  const done = { pc: null, web: null };
  let out = '', seen = 0;
  const onLine = d => { out += d; let i; while ((i = out.indexOf('\n')) >= 0) { const l = out.slice(0, i).trim(); out = out.slice(i + 1); if (process.env.ALL || /rbtest|page-host|FATAL|fatal|rror|\[cpu\]/.test(l)) log('[pc] ' + l); const m = /DONE .*digest=([0-9a-f]+)/.exec(l); if (m) done.pc = m[1]; if (/FATAL/.test(l)) done.pc = 'FATAL'; } };
  g.stdout.on('data', onLine); g.stderr.on('data', onLine);
  g.on('exit', c => { log('[pc] exit', c); if (!done.pc) done.pc = `exit ${c}`; });
  const t0 = Date.now();
  while (!(done.pc && done.web) && Date.now() - t0 < (+process.env.LIMIT || 300) * 1000) {
    await new Promise(r => setTimeout(r, 1000));
    const lines = await pg.evaluate(() => window.lines || []);
    for (; seen < lines.length; seen++) {
      const l = lines[seen];
      if (/rbtest|FATAL|ABORT|EXIT|THROW|fatal|net\]|Error/.test(l)) log('[web] ' + l);
      const m = /DONE .*digest=([0-9a-f]+)/.exec(l);
      if (m) done.web = m[1];
      if (/FATAL|ABORT|THROW/.test(l)) done.web = done.web || 'FATAL';
    }
  }
  if (process.env.SHOT_DIR) await pg.screenshot({ path: path.join(process.env.SHOT_DIR, `race-pc-slot${s}.png`) });
  log(`[race] PC in slot ${s}: pc ${done.pc} web ${done.web} (${((Date.now() - t0) / 1000).toFixed(0)} s), line messages ${JSON.stringify(counts)}`);
  try { g.kill(); } catch { /* gone */ }
  await pg.close(); relay.kill(); srv.close();
  return done;
}

// A CI runner has no GPU: Windows there only offers OpenGL 1.1 ("GDI Generic"). KART_SOFT_GL
// names a folder with Mesa's software OpenGL (llvmpipe); its opengl32.dll goes next to the test
// game only (never into the app), which Windows then loads before its own, and the folder joins
// PATH for the DLLs those need.
function softGl(exe) {
  const dir = process.env.KART_SOFT_GL;
  if (!dir) return;
  const files = fs.readdirSync(dir).filter(f => /^(opengl32|libgallium_wgl|libglapi|dxil)\.dll$/i.test(f));
  if (!files.some(f => /^opengl32\.dll$/i.test(f))) throw new Error(`KART_SOFT_GL: no opengl32.dll in ${dir}`);
  for (const f of files) fs.copyFileSync(path.join(dir, f), path.join(path.dirname(exe), f));
  process.env.PATH = dir + path.delimiter + process.env.PATH;
  process.env.GALLIUM_DRIVER = process.env.GALLIUM_DRIVER || 'llvmpipe';
  log(`[gl] software OpenGL next to the test game: ${files.join(', ')}`);
}

async function main() {
  fs.mkdirSync(work, { recursive: true });
  const exe = process.env.KART_EXE || await build();
  softGl(exe);
  if (!wasmDir) { log('no browser stand-in given: built only'); return; }
  fs.mkdirSync(path.join(work, 'www'), { recursive: true });
  for (const f of ['mkdd.js', 'mkdd.wasm']) fs.copyFileSync(path.join(wasmDir, f), path.join(work, 'www', f));
  fs.copyFileSync(path.join(FIX, 'www', 'index.html'), path.join(work, 'www', 'index.html'));
  standinDisc(path.join(work, 'www', 'disc.iso'));
  const { chromium } = require('playwright');
  const browser = await chromium.launch({ args: ['--enable-features=WebAssemblyExperimentalJSPI'] });
  if (process.env.KART_DIAG) await diag(exe, browser);
  let bad = 0;
  for (const slot of [1, 0]) {
    const r = await race(exe, slot, browser);
    if (!/^[0-9a-f]{16}$/.test(r.pc || '') || r.pc !== r.web) { bad++; log(`[race] FAILED with the PC game in slot ${slot}`); }
    else log(`[race] OK with the PC game in slot ${slot}: both ${r.pc}`);
  }
  await browser.close();
  if (bad) process.exit(1);
}
main().catch(err => { console.error(err); process.exit(1); });
