'use strict';
// Chrono Trigger (Belthasar) as a native Windows game (app build 26, 2026-12-09).
//
// The game is the Belthasar Project's C engine, built as a Windows program (Belthasar.exe + SDL2.dll) with the same
// party code as the browser build (the bot's games/belthasar/belthasar/native/: data-free like belthasar.wasm, no byte
// of the cartridge in it). The app downloads it from the bot (manifest.json: version, and each file's size and
// sha256) into %APPDATA%\armeniabot Activities\native\belthasar\engine\<version>, so a new engine on the bot reaches
// the PC the next time the game starts.
//
// Everything around the game stays the bot's own Belthasar page, in a window of the app's (belthasar-preload.js): the
// lobby, your ct_assets.dat (kept in that window's storage, as in the browser), the party link, the party's options,
// the saves (the party's and your own, both on the bot). Where the page would start belthasar.wasm, it asks the app
// instead (window.armeniaNativeGame): the app writes the page's files into the game's folder, starts the program on a
// line of its own (127.0.0.1, a key), hands it the start's options, and from then on passes the party's frames down
// and what the game says (its presses, hashes, saves, achievements, who walks) back up to the page, which does with
// them what it always did. The page window hides while you play and comes back if the game can't start.
//
// The line (src/native_host.c in the engine): [u32 length][u8 type][payload], little-endian.
//   app -> game: F flag (i32, i32), P frames (i32 first + 9-byte records), G go, Q quit
//   game -> app: K key, S press (f64 frame, u16 pad, f64 have, f64 next), H hash (f64, f64), R who walks (i32 x 7),
//                A achievement (i32 x 3), V saved (f64 frame, u32 + save, u32 + bags), I counters (f64 x 16), M faces
const fs = require('fs');
const path = require('path');
const net = require('net');
const crypto = require('crypto');
const { spawn } = require('child_process');

const GAME = 'belthasar';
// the files the page may hand the game (its own names: the page's FS paths without the leading /)
const FILES = new Set(['ct_assets.dat', 'ct_mapedits.dat', 'ct_settings.ini', 'ct_sram.srm', 'ct_bags.dat', 'ct_names.txt']);
const ENGINE_FILE = /^[A-Za-z0-9_-]{1,40}\.(exe|dll)$/;
const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex');

// ---- the line's messages -----------------------------------------------------------------------------------------
function msg(type, body) {
  const b = body || Buffer.alloc(0);
  const h = Buffer.alloc(5);
  h.writeUInt32LE(1 + b.length, 0);
  h[4] = type.charCodeAt(0);
  return Buffer.concat([h, b]);
}
function lineReader(onMsg) {
  let buf = Buffer.alloc(0);
  return chunk => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    while (buf.length >= 5) {
      const n = buf.readUInt32LE(0);
      if (n < 1 || n > 64 * 1024 * 1024) throw new Error('bad message length');
      if (buf.length < 4 + n) break;
      onMsg(String.fromCharCode(buf[4]), buf.subarray(5, 4 + n));
      buf = buf.subarray(4 + n);
    }
  };
}
// what the game says, as the page's events
function decode(t, b) {
  switch (t) {
    case 'S': return b.length >= 26 ? { t, frame: b.readDoubleLE(0), pad: b.readUInt16LE(8), have: b.readDoubleLE(10), next: b.readDoubleLE(18) } : null;
    case 'H': return b.length >= 16 ? { t, frame: b.readDoubleLE(0), hash: b.readDoubleLE(8) } : null;
    case 'R': return b.length >= 28 ? { t, v: Array.from({ length: 7 }, (_, i) => b.readInt32LE(4 * i)) } : null;
    case 'A': return b.length >= 12 ? { t, id: b.readInt32LE(0), who: b.readInt32LE(4), quiet: b.readInt32LE(8) } : null;
    case 'I': return b.length >= 128 ? { t, v: Array.from({ length: 16 }, (_, i) => b.readDoubleLE(8 * i)) } : null;
    case 'M': return b.length >= 80 ? { t, v: Array.from({ length: 20 }, (_, i) => b.readInt32LE(4 * i)) } : null;
    case 'V': {
      if (b.length < 12) return null;
      const frame = b.readDoubleLE(0), sn = b.readUInt32LE(8);
      if (b.length < 12 + sn + 4) return null;
      const sram = new Uint8Array(b.subarray(12, 12 + sn));
      const bn = b.readUInt32LE(12 + sn);
      const bags = new Uint8Array(b.subarray(16 + sn, 16 + sn + bn));
      return { t, frame, sram, bags };
    }
    default: return null;
  }
}
// the page's start arguments, as the program's (the page's /ct_assets.dat is the game folder's ct_assets.dat)
function cleanArgs(args) {
  const out = [];
  for (const a of Array.isArray(args) ? args.slice(0, 16) : []) {
    const s = String(a).replace(/^\/(?=ct_)/, '');
    if (!/^[A-Za-z0-9_.,=;:-]{1,80}$/.test(s) || s.includes('..')) continue;
    out.push(s);
  }
  return out.length ? out : ['--assets', 'ct_assets.dat', '--boot'];
}

function createBelthasar(opts) {
  const { server, fetch, dataDir, emit = () => {}, log = console } = opts;
  let session = null;
  const logFile = path.join(dataDir, 'belthasar-native.log');
  function gameLog(line) {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      if (fs.existsSync(logFile) && fs.statSync(logFile).size > 2 * 1024 * 1024) fs.renameSync(logFile, logFile + '.old');
      fs.appendFileSync(logFile, `${new Date().toISOString().slice(11, 23)} ${line}\n`);
    } catch { /* fine */ }
  }

  // ---- the engine: the bot's Windows build, kept per version (ARMENIABOT_CT_ENGINE: a build somewhere else, for tests)
  async function engine(progress) {
    const own = opts.runtime && opts.runtime();                  // (a build somewhere else: { exe, args })
    if (own && own.exe) return own;
    const base = `${server}/ct/native/`;
    const r = await fetch(`${base}manifest.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!r.ok) throw new Error(r.status === 404 ? 'The bot has no PC version of Chrono Trigger yet (its Belthasar update isn\'t installed).' : `The bot answered ${r.status} for the PC version.`);
    const m = await r.json();
    const version = String(m && m.version || '');
    const files = Array.isArray(m && m.files) ? m.files : [];
    if (!/^[A-Za-z0-9_.-]{1,40}$/.test(version) || !files.length || !files.every(f => f && ENGINE_FILE.test(String(f.name)) && /^[0-9a-f]{64}$/.test(String(f.sha256)) && f.size > 0 && f.size < 64 * 1024 * 1024)) {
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
    return { exe: path.join(dir, exe.name), args: [] };
  }

  function launch() {
    if (session && !session.over) { session.front(); return { ok: true, already: true }; }
    session = createSession();
    session.open();
    return { ok: true };
  }

  function createSession() {
    const S = { over: false, proc: null, srv: null, conn: null, queue: [], key: crypto.randomBytes(16).toString('hex'), run: 0, view: 'page', crashed: false, started: false };
    let page = null;
    const toPage = ev => { if (page && !page.isDestroyed()) page.send('belthasar:ev', ev); };
    const state = (st, extra) => emit({ type: 'state', game: GAME, state: st, ...extra });
    function sendGame(buf) { if (S.conn && !S.conn.destroyed) S.conn.write(buf); else S.queue.push(buf); }

    S.open = () => {
      page = opts.openPage(`${server}/ct/?native=1`, {
        closed: () => { if (!S.over) end('page'); },
        // the page loaded again (a new party adventure, Menu, a lost rollback): the game it ran goes with the old page
        reloaded: () => { if (S.proc) { gameLog('[page] the page loaded again: the game it started closes'); stopGame(); } S.queue = []; setView('page'); }
      });
      state('starting', { note: 'Opening Chrono Trigger…' });
    };
    S.owns = sender => !!(page && !page.isDestroyed() && page.owns(sender));
    S.ipc = (ch, a, b) => {
      if (ch === 'start') { start(a || {}).catch(err => { log.error && log.error('[belthasar] start failed:', err && err.stack || err); gameLog(`[start] failed: ${err.message || err}`); toPage({ t: 'fail', text: err.message || String(err) }); }); return null; }
      if (ch === 'push') {
        const first = Number(a), recs = b instanceof Uint8Array ? Buffer.from(b.buffer, b.byteOffset, b.byteLength) : null;
        if (!Number.isInteger(first) || first < 0 || !recs || recs.length % 9) return null;
        const head = Buffer.alloc(4); head.writeInt32LE(first, 0);
        sendGame(msg('P', Buffer.concat([head, recs])));
        return null;
      }
      if (ch === 'flag') { const x = Buffer.alloc(8); x.writeInt32LE(Number(a) | 0, 0); x.writeInt32LE(Number(b) | 0, 4); sendGame(msg('F', x)); return null; }
      if (ch === 'view') { setView(String(a)); return null; }
      if (ch === 'close') { end('close'); return null; }
      return null;
    };
    function setView(v) {
      S.view = v === 'game' ? 'game' : 'page';
      if (!page || page.isDestroyed()) return;
      if (S.view === 'game' && S.proc) page.hide(); else page.show();
    }

    // the running game (if any) closes; resolves once it is gone
    function stopGame() {
      const p = S.proc;
      S.proc = null;
      if (S.conn) { try { S.conn.write(msg('Q')); } catch { /* gone */ } S.conn.destroy(); S.conn = null; }
      if (!p || p.exitCode !== null) return Promise.resolve();
      return new Promise(resolve => {
        const t = setTimeout(() => { try { p.kill(); } catch { /* gone */ } resolve(); }, 3000);
        p.once('exit', () => { clearTimeout(t); resolve(); });
      });
    }
    async function start(o) {
      const runId = ++S.run;
      if (S.proc) await stopGame();
      const status = (text, frac) => { toPage({ t: 'status', text, frac: frac == null ? null : 0.15 + 0.15 * frac }); state('starting', { note: text }); };
      const rt = await engine(status);
      if (S.over || runId !== S.run) return;
      // the game's folder: the page's files, and nothing left from an earlier start (no save = a new game)
      const dir = path.join(dataDir, 'run');
      fs.mkdirSync(dir, { recursive: true });
      const given = o.files && typeof o.files === 'object' ? o.files : {};
      for (const name of FILES) {
        const to = path.join(dir, name);
        const v = given[name];
        if (name === 'ct_assets.dat') {
          // (kept between starts: written again only when it is another file)
          const sha = /^[0-9a-f]{64}$/.test(String(o.assetsSha || '')) ? String(o.assetsSha) : '';
          let have = '';
          try { have = fs.readFileSync(to + '.sha', 'utf8'); } catch { /* none */ }
          if (v && (!sha || have !== sha || !fs.existsSync(to))) {
            fs.writeFileSync(to, Buffer.from(v instanceof ArrayBuffer ? new Uint8Array(v) : v));
            fs.writeFileSync(to + '.sha', sha);
          }
          continue;
        }
        if (v) fs.writeFileSync(to, Buffer.from(v instanceof ArrayBuffer ? new Uint8Array(v) : v));
        else { try { fs.unlinkSync(to); } catch { /* none */ } }
      }
      if (!fs.existsSync(path.join(dir, 'ct_assets.dat'))) throw new Error('The game data (ct_assets.dat) didn\'t reach the game.');
      await listen();
      if (S.over || runId !== S.run) return;
      // the start's options first, then go (the frames wait in the queue behind them)
      const flags = Array.isArray(o.flags) ? o.flags.slice(0, 200) : [];
      const pre = flags.map(([w, v]) => { const x = Buffer.alloc(8); x.writeInt32LE(Number(w) | 0, 0); x.writeInt32LE(Number(v) | 0, 4); return msg('F', x); });
      S.queue.unshift(...pre, msg('G'));
      const args = cleanArgs(o.args);
      const env = { ...process.env, CT_BRIDGE: `${S.srv.address().port}:${S.key}`, CT_SETTINGS: path.join(dir, 'ct_settings.ini') };
      gameLog(`---- start ${new Date().toISOString()} ${path.basename(path.dirname(rt.exe))} ${args.join(' ')}${o.net ? ' (party)' : ' (alone)'}`);
      if (S.over || runId !== S.run) return;
      const proc = spawn(rt.exe, [...(rt.args || []), ...args], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false });
      S.proc = proc;
      const out = d => String(d).split(/\r?\n/).filter(Boolean).forEach(l => { gameLog(`[out] ${l}`); toPage({ t: 'line', text: l }); });
      proc.stdout.on('data', out);
      proc.stderr.on('data', out);
      proc.on('error', err => { if (S.proc === proc) { toPage({ t: 'fail', text: `The PC version wouldn't start: ${err.message}` }); S.proc = null; setView('page'); } });
      proc.on('exit', (code, sig) => {
        gameLog(`---- the game ended (${code === null ? sig : code})`);
        if (S.proc !== proc) return;
        S.proc = null;
        S.crashed = code !== 0 && code !== null;
        if (S.crashed) emit({ type: 'crash', game: GAME, message: `The game stopped (code ${code}).` });
        toPage({ t: 'end', code: code === null ? -1 : code, crashed: S.crashed });
        // (the page leaves the party and closes the window; if it doesn't in 5 s, the app does)
        setTimeout(() => { if (!S.over && !S.proc && S.view === 'game') end('exit', code); }, 5000).unref();
      });
      state('running');
    }
    function listen() {
      if (S.srv) return Promise.resolve();
      return new Promise((resolve, reject) => {
        S.srv = net.createServer(sock => {
          sock.setNoDelay(true);
          let hello = false;
          const onData = lineReader((t, b) => {
            if (!hello) {
              if (t !== 'K' || b.toString('utf8') !== S.key) { sock.destroy(); return; }
              hello = true;
              if (S.conn && S.conn !== sock) S.conn.destroy();
              S.conn = sock;
              gameLog('[line] the game is in');
              for (const q of S.queue.splice(0)) sock.write(q);
              return;
            }
            if (sock !== S.conn) return;
            const ev = decode(t, b);
            if (!ev) return;
            if (ev.t === 'A' && ev.id) gameLog(`[ach] CT${ev.id}`);
            if (ev.t === 'V') gameLog(`[save] at frame ${ev.frame}`);
            toPage(ev);
          });
          sock.on('data', chunk => { try { onData(chunk); } catch (err) { log.warn && log.warn('[belthasar] line:', err.message); sock.destroy(); } });
          sock.on('error', () => {});
          sock.on('close', () => { if (S.conn === sock) S.conn = null; });
        });
        S.srv.on('error', reject);
        S.srv.listen(0, '127.0.0.1', resolve);
      });
    }

    function end(why, code) {
      if (S.over) return;
      S.over = true;
      gameLog(`[end] ${why}`);
      const p = S.proc;
      if (p && p.exitCode === null) {
        try { if (S.conn) S.conn.write(msg('Q')); } catch { /* gone */ }
        setTimeout(() => { try { if (p.exitCode === null) p.kill(); } catch { /* gone */ } }, 3000).unref();
      }
      try { if (page && !page.isDestroyed()) page.close(); } catch { /* gone */ }
      try { if (S.srv) S.srv.close(); } catch { /* fine */ }
      if (why === 'close') emit({ type: 'close', game: GAME });
      emit({ type: 'ended', game: GAME, code: code === undefined ? 0 : code, crashed: S.crashed });
    }
    S.front = () => { if (S.view === 'game' && S.proc) { /* the game's own window: Windows brings it up from the taskbar */ } else if (page && !page.isDestroyed()) page.show(); };
    S.stop = () => end('stop');
    return S;
  }

  return {
    launch,
    running: () => !!(session && !session.over),
    front: () => { if (session && !session.over) session.front(); },
    write: () => {},
    stop: () => { if (session && !session.over) session.stop(); },
    toast: () => {},
    owns: sender => !!(session && !session.over && session.owns(sender)),
    ipc: (ch, ...a) => (session && !session.over ? session.ipc(ch, ...a) : null),
    logFile
  };
}

module.exports = { createBelthasar, msg, lineReader, decode, cleanArgs, FILES };
