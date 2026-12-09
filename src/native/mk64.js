'use strict';
// Mario Kart 64 as a native Windows game (app build 33, 2026-12-09; benpaq: "build Windows ports for all but Sims 2
// and Double Dash").
//
// The game is SpaghettiKart (the HarbourMasters PC port of the MK64 decompilation) with the same online patch as the
// browser build the bot serves (mk64.wasm), built for Windows from engines/mk64 (.github/workflows/mk64-engine.yml).
// Both builds use exact floating point and musl's math library, so a Windows PC and a browser compute the same race.
// The app carries the Windows build (build.yml puts it in resources/native/mk64: manifest.json, Spaghettify.exe). An
// app without it (a test build) downloads one from the bot, if the bot has one (games/mk64/mk64/native), into
// %APPDATA%\armeniabot Activities\native\mk64\engine\<version>.
//
// Everything around the game stays the bot's own Mario Kart 64 page, unchanged in what it does: the race room, the
// netcode (the page answers the game's questions each frame: how many frames to run now, and the race's pads), the
// solo save on the bot, making the game files from your ROM (in the page, with mk64.wasm, the same everywhere). It runs
// in a window of its own (mk64-preload.js) that talks to the game through this file:
//   - the page's files (/mk64/<name>: the game's packs, mk64.o2r, the settings, the save) are the game's folder on
//     this PC (%APPDATA%\armeniabot Activities\native\mk64\run, SHIP_HOME)
//   - the game's line (MK64_BRIDGE=<port>:<key>, src/port/mk64_native.cpp): [u32 length][u8 type][payload]
//       game -> app: 'h' key | 'P' pace? | 'D' u32 size, u32 count, u32 hash, pads | 'B' back | 'R' racing | 'A' 7 x i32
//       app -> game: 'c' settings (JSON) | 'p' i32 frames, u8 no-draw | 'd' pads | 'f' u8 racer, 4096 RGBA | 'q' quit
//   - the windows: the page's shows while the room is up; the game's comes forward while you race
//   - ROMs: the page's "pick your ROM" takes the ROMs folder's Mario Kart 64 (a .z64/.n64/.v64, or a .zip with it)
const fs = require('fs');
const path = require('path');
const net = require('net');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { safeRel } = require('./gamefiles');
const { zipEntries, zipRead } = require('./boundless');

const GAME = 'mk64';
// what the page tells the room (manifest.build, e.g. mk64-native-9): not mk64-web-N, so its races are lockstep, no rollback
const BUILD = 'mk64-native-0';
const ENGINE_FILE = /^[A-Za-z0-9_-]{1,40}\.(exe|dll)$/;
const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex');
const ROM_SIZE = 12 * 1024 * 1024;
const ROM_NAME = /\.(z64|n64|v64)$/i;
const sha1 = buf => crypto.createHash('sha1').update(buf).digest('hex');

// the ROMs folder's Mario Kart 64: the newest-looking 12 MB N64 ROM (a .zip with one inside too); the page checks it
function findRom(folder) {
  let names = [];
  try { names = fs.readdirSync(folder); } catch { return null; }
  const score = n => (/mario\s*kart/i.test(n) ? 2 : 0) + (/\(u(sa)?\)|usa/i.test(n) ? 1 : 0);
  names.sort((a, b) => score(b) - score(a));
  for (const name of names) {
    const full = path.join(folder, name);
    let st;
    try { st = fs.statSync(full); } catch { continue; }
    if (!st.isFile()) continue;
    try {
      if (ROM_NAME.test(name) && st.size === ROM_SIZE) return { name, data: fs.readFileSync(full) };
      if (/\.zip$/i.test(name) && st.size < 64 * 1024 * 1024) {
        const buf = fs.readFileSync(full);
        const e = zipEntries(buf).find(x => ROM_NAME.test(x.name) && x.size === ROM_SIZE);
        const data = e && zipRead(buf, e);
        if (data && data.length === ROM_SIZE) return { name: `${name} > ${e.name}`, data };
      }
    } catch { /* the next one */ }
  }
  return null;
}

function msg(type, body) {
  const data = body ? Buffer.from(body) : Buffer.alloc(0);
  const head = Buffer.alloc(5);
  head.writeUInt32LE(data.length + 1, 0);
  head[4] = type.charCodeAt(0);
  return Buffer.concat([head, data]);
}
function lineReader(onMsg) {
  let buf = Buffer.alloc(0);
  return chunk => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    while (buf.length >= 4) {
      const n = buf.readUInt32LE(0);
      if (n < 1 || n > 64 * 1024 * 1024) throw new Error('bad message');
      if (buf.length < 4 + n) break;
      onMsg(String.fromCharCode(buf[4]), buf.subarray(5, 4 + n));
      buf = buf.subarray(4 + n);
    }
  };
}

function createMk64(opts) {
  const { dataDir, emit = () => {}, log = console } = opts;
  const fetch = opts.fetch || globalThis.fetch;
  let session = null;
  const logFile = path.join(dataDir, 'mk64-native.log');
  function gameLog(line) {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      if (fs.existsSync(logFile) && fs.statSync(logFile).size > 2 * 1024 * 1024) fs.renameSync(logFile, logFile + '.old');
      fs.appendFileSync(logFile, `${new Date().toISOString().slice(11, 23)} ${line}\n`);
    } catch { /* fine */ }
  }

  // ---- the engine: the bot's Windows build, kept per version (ARMENIABOT_MK64_ENGINE: a build somewhere else, for tests)
  let engineInfo = null;
  async function engine(progress) {
    const own = opts.runtime && opts.runtime();
    if (own && own.exe) return { ...own, build: own.build || process.env.ARMENIABOT_MK64_BUILD || BUILD };
    // the app's own copy (build.yml puts the mk64-engine.yml build in resources/native/mk64): checked like a download
    const inApp = opts.bundled && opts.bundled();
    if (inApp) {
      let m = null;
      try { m = JSON.parse(fs.readFileSync(path.join(inApp, 'manifest.json'), 'utf8')); } catch { /* not in this app */ }
      if (m) {
        const files = Array.isArray(m.files) ? m.files : [];
        const exe = files.find(f => f && /\.exe$/i.test(String(f.name)) && ENGINE_FILE.test(String(f.name)));
        if (!/^mk64-native-\d{1,6}$/.test(String(m.build || '')) || !exe) throw new Error('This app\'s copy of Mario Kart 64 is damaged: reinstall the app.');
        return { exe: path.join(inApp, exe.name), args: [], build: String(m.build) };
      }
    }
    const base = `${opts.server}/mk64/native/`;
    const r = await fetch(`${base}manifest.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!r.ok) throw new Error(r.status === 404 ? 'The bot has no PC version of Mario Kart 64 yet (its MK64 update isn\'t installed).' : `The bot answered ${r.status} for the PC version.`);
    const m = await r.json();
    const version = String(m && m.version || '');
    const build = String(m && m.build || '');
    const files = Array.isArray(m && m.files) ? m.files : [];
    if (!/^[A-Za-z0-9_.-]{1,40}$/.test(version) || !/^mk64-native-\d{1,6}$/.test(build) || !files.length
      || !files.every(f => f && ENGINE_FILE.test(String(f.name)) && /^[0-9a-f]{64}$/.test(String(f.sha256)) && f.size > 0 && f.size < 128 * 1024 * 1024)) {
      throw new Error('The bot\'s PC version list is one this app doesn\'t understand.');
    }
    const exe = files.find(f => /\.exe$/i.test(f.name));
    if (!exe) throw new Error('The bot\'s PC version has no program in it.');
    const dir = path.join(dataDir, 'engine', version);
    fs.mkdirSync(dir, { recursive: true });
    const total = files.reduce((n, f) => n + f.size, 0);
    let done = 0;
    for (const f of files) {
      const to = path.join(dir, f.name);
      let ok = false;
      try { const b = fs.readFileSync(to); ok = b.length === f.size && sha256(b) === f.sha256; } catch { /* not yet */ }
      if (!ok) {
        progress(`Downloading the PC version… ${Math.round(done / 1048576)} / ${Math.round(total / 1048576)} MB`, done / total);
        const res = await fetch(`${base}${f.name}?v=${encodeURIComponent(version)}`);
        if (!res.ok) throw new Error(`Downloading ${f.name}: the bot answered ${res.status}.`);
        const b = Buffer.from(await res.arrayBuffer());
        if (b.length !== f.size || sha256(b) !== f.sha256) throw new Error(`${f.name} came down damaged: try again.`);
        fs.writeFileSync(to + '.part', b);
        fs.renameSync(to + '.part', to);
        gameLog(`[engine] ${version}/${f.name} downloaded (${b.length} bytes)`);
      }
      done += f.size;
    }
    // older versions go (not the one in use)
    try { for (const v of fs.readdirSync(path.join(dataDir, 'engine'))) if (v !== version) fs.rmSync(path.join(dataDir, 'engine', v), { recursive: true, force: true }); } catch { /* in use: next time */ }
    return { exe: path.join(dir, exe.name), args: [], build };
  }

  function launch({ ticket }) {
    if (session && !session.over) { session.front(); return { ok: true, already: true }; }
    const token = String(ticket || '');
    if (token.length > 4096) throw new Error('That sign-in is too long.');
    session = createSession({ token });
    session.open();
    return { ok: true };
  }

  function createSession({ token }) {
    const runDir = path.join(dataDir, 'run');
    const S = { over: false, proc: null, srv: null, conn: null, seq: 0, waiting: null, settings: null, written: new Set(), quitting: null, crashed: false };
    let page = null;
    const toPage = (ch, ...a) => { if (page && !page.isDestroyed()) page.send(ch, ...a); };
    const state = (st, extra) => emit({ type: 'state', game: GAME, state: st, ...extra });
    const key = crypto.randomBytes(16).toString('hex');

    // ---- the page's files: /mk64/<name> = the game's folder
    function where(p) {
      p = String(p || '').replace(/\\/g, '/');
      if (!p.startsWith('/mk64/')) return null;
      const rel = safeRel(p.slice(6));
      return rel ? path.join(runDir, rel) : null;
    }
    function fsOp(op, p, data) {
      const full = where(p);
      if (!full) return { error: 'EACCES' };
      try {
        if (op === 'read') return { value: fs.readFileSync(full) };
        if (op === 'write') {
          const b = Buffer.from(data || []);
          S.written.add(path.relative(runDir, full));
          // (the game files, 25 MB, come every start: written again only when they changed)
          try { if (b.length > 1024 * 1024 && fs.statSync(full).size === b.length && sha1(fs.readFileSync(full)) === sha1(b)) return { value: true }; } catch { /* new */ }
          fs.mkdirSync(path.dirname(full), { recursive: true });
          fs.writeFileSync(full + '.part', b);
          fs.renameSync(full + '.part', full);
          return { value: true };
        }
        if (op === 'unlink') { fs.unlinkSync(full); return { value: true }; }
      } catch (err) {
        return { error: err && err.code === 'ENOENT' ? 'ENOENT' : 'EIO' };
      }
      return { error: 'EINVAL' };
    }

    // ---- the page window
    S.open = () => {
      page = opts.openPage(`${opts.server}/mk64/?native=1`, { closed: () => { if (!S.over) end('page'); } });
      // (the engine comes down now, while the room loads; the page tells the room its build)
      S.engine = engine((text, frac) => { toPage('mk64:said', 'status', text, frac); state('starting', { note: text }); })
        .then(rt => { engineInfo = rt; gameLog(`[engine] ${rt.exe} (${rt.build})`); toPage('mk64:said', 'ready', rt.build); return rt; });
      S.engine.catch(err => { S.engineError = err.message; gameLog(`[engine] ${err.message}`); toPage('mk64:said', 'fail', err.message); });
      state('running');
      gameLog(`---- open ${new Date().toISOString()}`);
    };
    S.owns = sender => !!(page && !page.isDestroyed() && page.owns(sender));
    S.ipc = (ch, ...a) => {
      if (ch === 'info') { S.written.clear(); return { token, build: engineInfo ? engineInfo.build : '', fail: S.engineError || '' }; }   // (a page load)
      if (ch === 'fs') return fsOp(...a);
      if (ch === 'rom') {
        const r = findRom(opts.roms.folder);
        if (r) gameLog(`[rom] ${r.name}`);
        return r ? { name: r.name, data: new Uint8Array(r.data) } : null;
      }
      if (ch === 'start') { startGame(a[0] || {}).catch(err => { gameLog(`[start] ${err.stack || err}`); toPage('mk64:said', 'ended', 'crash'); }); return null; }
      if (ch === 'answer') { answer(...a); return null; }
      if (ch === 'face') {
        const i = a[0] | 0, rgba = a[1];
        if (S.conn && i >= 0 && i < 8) S.conn.write(msg('f', Buffer.concat([Buffer.from([i]), rgba ? Buffer.from(rgba) : Buffer.alloc(0)])));
        return null;
      }
      if (ch === 'page-gone') { stopGame('page'); return null; }
      if (ch === 'close') { end('close'); return null; }
      return null;
    };

    // ---- the game
    async function startGame(settings) {
      stopGame('again');
      if (S.quitting) await S.quitting;
      if (S.over) return;
      // the game starts the way mk64.wasm does: only the files the page wrote this time (no other player's save)
      if (!S.written.has('default.sav')) { try { fs.unlinkSync(path.join(runDir, 'default.sav')); } catch { /* none */ } }
      S.settings = settings;
      const rt = await S.engine;
      if (S.over) return;
      if (!S.srv) await listen();
      const env = { ...process.env, SHIP_HOME: runDir, MK64_BRIDGE: `${S.srv.address().port}:${key}` };
      gameLog(`---- start ${settings.locked ? 'online' : 'alone'}`);
      const proc = spawn(rt.exe, rt.args || [], { cwd: path.dirname(rt.exe), env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false });
      S.proc = proc;
      S.crashed = false;
      let last = '', same = 0;
      const out = d => String(d).split(/\r?\n/).filter(Boolean).forEach(l => {
        if (l === last) { same++; return; }
        if (same) { gameLog(`[out] (the line above ${same} more times)`); same = 0; }
        last = l;
        gameLog(`[out] ${l}`);
        toPage('mk64:said', 'print', l.slice(0, 500));
      });
      proc.stdout.on('data', out);
      proc.stderr.on('data', out);
      proc.on('error', err => { gameLog(`[start] ${err.message}`); if (S.proc === proc) { S.proc = null; toPage('mk64:said', 'ended', 'crash'); showPage(); } });
      proc.on('exit', (code, sig) => {
        gameLog(`---- the game ended (${code === null ? sig : code})`);
        if (S.proc !== proc) return;
        S.proc = null;
        S.conn = null;
        S.waiting = null;
        const how = S.stopping ? 'stopped' : code === 0 || code === null && !sig ? 'closed' : 'crash';
        S.stopping = false;
        if (how === 'crash') emit({ type: 'crash', game: GAME, message: `Mario Kart 64 stopped (${code === null ? sig : code}).` });
        if (how !== 'stopped') toPage('mk64:said', 'ended', how);
        showPage();
      });
    }
    function stopGame(why) {
      const p = S.proc;
      if (!p || p.exitCode !== null) return;
      gameLog(`[stop] ${why}`);
      S.stopping = true;
      try { if (S.conn) S.conn.write(msg('q')); } catch { /* gone */ }
      S.quitting = new Promise(r => {
        const t = setTimeout(() => { try { p.kill(); } catch { /* gone */ } }, 3000);
        p.once('exit', () => { clearTimeout(t); S.quitting = null; r(); });
      });
    }
    function showPage() { if (page && !page.isDestroyed() && !S.over) page.show(); }

    function listen() {
      return new Promise((resolve, reject) => {
        S.srv = net.createServer(sock => {
          sock.setNoDelay(true);
          let hello = false;
          const onData = lineReader((t, body) => {
            if (!hello) {
              if (t !== 'h' || body.toString('utf8') !== key) { sock.destroy(); return; }
              hello = true;
              if (S.conn && S.conn !== sock) S.conn.destroy();
              S.conn = sock;
              sock.write(msg('c', Buffer.from(JSON.stringify(S.settings || {}))));
              gameLog('[line] the game is in');
              if (page && !page.isDestroyed()) page.hide();   // (the game's window is the one to look at now)
              return;
            }
            if (sock === S.conn) fromGame(t, body);
          });
          sock.on('data', chunk => { try { onData(chunk); } catch (err) { log.warn && log.warn('[mk64] line:', err.message); sock.destroy(); } });
          sock.on('error', () => {});
          sock.on('close', () => { if (S.conn === sock) S.conn = null; });
        });
        S.srv.on('error', reject);
        S.srv.listen(0, '127.0.0.1', resolve);
      });
    }
    // the game asks (pace, pads) and waits: the page answers (mk64-preload.js)
    function ask(ch, ...a) {
      const seq = ++S.seq;
      S.waiting = { seq, at: Date.now() };
      if (!page || page.isDestroyed()) return;
      page.send(ch, seq, ...a);
    }
    function answer(seq, kind, a, b) {
      if (!S.waiting || S.waiting.seq !== seq || !S.conn) return;
      S.waiting = null;
      if (kind === 'p') { const r = Buffer.alloc(5); r.writeInt32LE(a | 0, 0); r[4] = b ? 1 : 0; S.conn.write(msg('p', r)); }
      else if (kind === 'd') S.conn.write(msg('d', Buffer.from(a || [])));
    }
    function fromGame(t, body) {
      if (t === 'P') ask('mk64:pace');
      else if (t === 'D') {
        if (body.length < 12) return;
        const size = body.readUInt32LE(0), count = body.readUInt32LE(4), hash = body.readUInt32LE(8);
        ask('mk64:pads', new Uint8Array(body.subarray(12)), size, count, hash);
      }
      else if (t === 'B') { gameLog('[game] the race is over'); toPage('mk64:said', 'back'); }
      else if (t === 'R') { gameLog('[game] the race is up'); toPage('mk64:said', 'racing'); }
      else if (t === 'A' && body.length >= 28) {
        const v = [];
        for (let i = 0; i < 7; i++) v.push(body.readInt32LE(i * 4));
        toPage('mk64:said', 'ach', v[0], v.slice(1));
      }
    }

    // ---- the end
    function end(why) {
      if (S.over) return;
      S.over = true;
      gameLog(`[end] ${why}`);
      stopGame('end');
      try { if (page && !page.isDestroyed()) page.close(); } catch { /* gone */ }
      try { if (S.srv) S.srv.close(); } catch { /* fine */ }
      if (why === 'close') emit({ type: 'close', game: GAME });
      emit({ type: 'ended', game: GAME, code: 0, crashed: false });
    }
    S.front = () => {
      if (S.proc && S.conn) return;   // (the game's own window: Windows brings it forward from the taskbar)
      if (page && !page.isDestroyed()) page.show();
    };
    S.stop = () => end('stop');
    return S;
  }

  return {
    launch,
    running: () => !!(session && !session.over),
    front: () => { if (session && !session.over) session.front(); },
    write: () => {},
    toast: () => {},
    stop: () => { if (session && !session.over) session.stop(); },
    owns: sender => !!(session && !session.over && session.owns(sender)),
    ipc: (ch, ...a) => (session && !session.over ? session.ipc(ch, ...a) : null),
    logFile
  };
}

module.exports = { createMk64, findRom, BUILD, msg, lineReader };
