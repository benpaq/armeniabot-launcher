'use strict';
// Pokémon Boundless as a native Windows game (2026-12-07; benpaq picked "Full port in steps").
//
// The game is the same Lua game as on the web (gen1recomp's Gen 3 engine; Boundless's stitched world of ROM hacks),
// run by LÖVE 11.5 itself instead of love.js: smoother, and no browser. Its file (game.data) comes from the bot every
// start (gamefiles.js), so the PC always plays the build the web does.
//
// Everything around the game stays the bot's own Boundless page, unchanged in what it does: the lobby (your saves,
// New game, the ROM steps, the trash), LOOK, RULES, Showdown's battle rules, the save on the bot, co-op. It runs in a
// window of its own (boundless-preload.js) that talks to the game through this file instead of love.js's memory:
//   - the page's files: /tmp/<name> (what the page and the game hand each other: the "box", sent over the local
//     line to the game's in-memory /tmp, native/common/native/vfs.lua) and the save folder (the page's
//     /home/web_user/love/g3link = this PC's %APPDATA%\LOVE\armeniabot-boundless-<Discord id>)
//   - the start: the page loads (or reloads, as it does on the web for a restart or a trip into another game) and
//     asks for the game: the game's files are made ready, LÖVE starts (or starts again), takes the page's files and
//     goes once the page says so. The game's pcgweb: links go to the page as on the web (window.open)
//   - the windows: the page's shows while the lobby, a card or its loading screen is up; while you play it hides
//     and the game's comes forward. The page's buttons over the game (SAVES, LOOK, RULES) are drawn by the game's
//     window (native_buttons) and pressed in the page
//   - ROMs: the lobby's steps take the ROMs folder's copies by their SHA-1 (a .gba, or a .zip with it inside)
//   - cries: fetched from the bot into the save folder (the page did it through love.js's memory)
const fs = require('fs');
const path = require('path');
const net = require('net');
const zlib = require('zlib');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { prepareGame, safeRel } = require('./gamefiles');
const { frame, reader } = require('./crystal');

const GAME = 'boundless';
const SAVE_PREFIX = '/home/web_user/love/g3link';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const sha1 = buf => crypto.createHash('sha1').update(buf).digest('hex');

// ---- ROMs folder: every .gba (or .gba in a .zip) by its SHA-1 -----------------------------------------------------
// (synchronous on purpose: the page's lobby asks while it draws a step, like it reads love.js's memory)
function zipEntries(buf) {
  const out = [];
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) return out;
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count && p + 46 <= buf.length && buf.readUInt32LE(p) === 0x02014b50; n++) {
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), size = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32), at = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    out.push({ name, method, csize, size, at });
    p += 46 + nlen + xlen + clen;
  }
  return out;
}
function zipRead(buf, e) {
  if (buf.readUInt32LE(e.at) !== 0x04034b50) return null;
  const start = e.at + 30 + buf.readUInt16LE(e.at + 26) + buf.readUInt16LE(e.at + 28);
  const raw = buf.subarray(start, start + e.csize);
  if (e.method === 0) return Buffer.from(raw);
  if (e.method === 8) { try { return zlib.inflateRawSync(raw, { maxOutputLength: e.size + 16 }); } catch { return null; } }
  return null;
}
const GBA = /\.gba$/i;
const ROM_MIN = 1024 * 1024, ROM_MAX = 40 * 1024 * 1024;
function romIndex(folder, cacheFile) {
  let cache = {};
  try { cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8')) || {}; } catch { cache = {}; }
  const next = {}, bySha = {};
  let names = [];
  try { names = fs.readdirSync(folder); } catch { names = []; }
  for (const name of names) {
    const full = path.join(folder, name);
    let st;
    try { st = fs.statSync(full); } catch { continue; }
    if (!st.isFile()) continue;
    const isZip = /\.zip$/i.test(name);
    if (!(GBA.test(name) && st.size >= ROM_MIN && st.size <= ROM_MAX) && !(isZip && st.size <= 64 * 1024 * 1024)) continue;
    const key = `${name}|${st.size}|${Math.floor(st.mtimeMs)}`;
    let found = cache[key];
    if (!found) {
      found = [];
      try {
        const buf = fs.readFileSync(full);
        if (isZip) {
          for (const e of zipEntries(buf)) {
            if (!GBA.test(e.name) || e.size < ROM_MIN || e.size > ROM_MAX) continue;
            const b = zipRead(buf, e);
            if (b && b.length === e.size) found.push({ sha: sha1(b), inner: e.name });
          }
        } else found.push({ sha: sha1(buf) });
      } catch { found = []; }
    }
    next[key] = found;
    for (const f of found) if (!bySha[f.sha]) bySha[f.sha] = { name, inner: f.inner || null };
  }
  try { fs.mkdirSync(path.dirname(cacheFile), { recursive: true }); fs.writeFileSync(cacheFile, JSON.stringify(next)); } catch { /* next time */ }
  return bySha;
}
function romRead(folder, hit) {
  const buf = fs.readFileSync(path.join(folder, hit.name));
  if (!hit.inner) return buf;
  const e = zipEntries(buf).find(x => x.name === hit.inner);
  return e ? zipRead(buf, e) : null;
}

function createBoundless(opts) {
  const { server, fetch, dataDir, shimDir, emit = () => {}, log = console } = opts;
  let session = null;

  const logFile = path.join(dataDir, 'boundless-native.log');
  function gameLog(line) {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      if (fs.existsSync(logFile) && fs.statSync(logFile).size > 2 * 1024 * 1024) fs.renameSync(logFile, logFile + '.old');
      fs.appendFileSync(logFile, `${new Date().toISOString().slice(11, 23)} ${line}\n`);
    } catch { /* fine */ }
  }

  function launch({ ticket }) {
    if (session && !session.over) { session.front(); return { ok: true, already: true }; }
    if (!/^(\d{5,25})\./.test(String(ticket || ''))) throw new Error('No pass for Pokémon Boundless from the bot.');
    const rt = opts.runtime();
    if (!rt || !rt.exe || !fs.existsSync(rt.exe)) throw new Error('The native engine is missing from this app. Reinstall the app, or play the web version.');
    session = createSession({ ticket: String(ticket), rt });
    session.open();
    return { ok: true };
  }

  function createSession({ ticket, rt }) {
    const uid = /^(\d+)\./.exec(ticket)[1];
    const base = `${server}/boundless/`;
    const identity = `armeniabot-boundless-${uid}`;
    const saveDir = path.join(opts.saveRoot(), identity);
    const S = { over: false, proc: null, srv: null, conn: null, waitingGo: false, goWanted: false, view: 'page', quitAt: 0, closing: false, run: 0, starting: null };
    const box = new Map();
    let page = null;

    const state = (st, extra) => emit({ type: 'state', game: GAME, state: st, ...extra });
    // (while the game isn't reading, paused or the PC asleep, only the newest copy of each file waits: sending every
    // copy piled up gigabytes for the game to work through when it woke, and the system killed it)
    const waiting = new Map();           // what -> frame, in the order of their last change
    function send(op, name, data) {
      const c = S.conn;
      if (!c || c.destroyed) return;
      const fr = frame(op, name, data);
      if (waiting.size || c.writableLength > 256 * 1024) {
        if (!waiting.size) c.once('drain', () => {
          if (S.conn !== c || c.destroyed) { waiting.clear(); return; }
          const all = Array.from(waiting.values());
          waiting.clear();
          for (const f of all) c.write(f);
        });
        const what = op === 'W' || op === 'D' ? '/' + name : op + (name || '');
        waiting.delete(what);
        waiting.set(what, fr);
        return;
      }
      c.write(fr);
    }
    function put(name, data) {
      const b = Buffer.isBuffer(data) ? data : Buffer.from(data);
      box.set(name, b);
      send('W', name, b);
    }
    function drop(name) { box.delete(name); send('D', name, ''); }
    const say = (op, how) => send(op, how || '', '');
    const toPage = (ch, ...a) => { if (page && !page.isDestroyed()) page.send(ch, ...a); };

    // ---- the page's files
    // (the game names some files by LÖVE's real save folder, e.g. the LOOK pictures: the same folder)
    const realSave = saveDir.replace(/\\/g, '/').replace(/\/+$/, '');
    const same = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
    function where(p) {
      p = String(p || '').replace(/\\/g, '/');
      if (same(p.slice(0, realSave.length), realSave) && (p.length === realSave.length || p[realSave.length] === '/')) p = SAVE_PREFIX + p.slice(realSave.length);
      if (p.startsWith('/tmp/')) { const rel = safeRel(p.slice(5)); return rel ? { box: rel } : null; }
      if (p === '/tmp') return { dir: true };
      if (p === SAVE_PREFIX) return { disk: saveDir };
      if (p.startsWith(SAVE_PREFIX + '/')) { const rel = safeRel(p.slice(SAVE_PREFIX.length + 1)); return rel ? { disk: path.join(saveDir, rel) } : null; }
      return null;
    }
    function fsOp(op, a, b) {
      const w = where(a);
      if (!w) return { error: 'EACCES' };
      try {
        if (op === 'read') {
          if (w.box) return box.has(w.box) ? { value: box.get(w.box) } : { error: 'ENOENT' };
          if (w.disk) return { value: fs.readFileSync(w.disk) };
          return { error: 'EISDIR' };
        }
        if (op === 'write') {
          const data = Buffer.from(b || []);
          if (w.box) { put(w.box, data); return { value: true }; }
          if (w.disk) {
            fs.mkdirSync(path.dirname(w.disk), { recursive: true });
            // (whole or not at all: the app or the PC stopping in the middle left half a save)
            try { fs.writeFileSync(w.disk + '.part', data); fs.renameSync(w.disk + '.part', w.disk); } catch {
              fs.writeFileSync(w.disk, data);              // (the game has the old one open)
              try { fs.unlinkSync(w.disk + '.part'); } catch { /* none */ }
            }
            return { value: true };
          }
          return { error: 'EISDIR' };
        }
        if (op === 'unlink') {
          if (w.box) { if (!box.has(w.box)) return { error: 'ENOENT' }; drop(w.box); return { value: true }; }
          if (w.disk) { fs.unlinkSync(w.disk); return { value: true }; }
          return { error: 'EISDIR' };
        }
        if (op === 'readdir') {
          if (w.dir) return { value: ['.', '..', ...new Set([...box.keys()].map(k => k.split('/')[0]))] };
          if (w.box) { const pre = w.box + '/'; const kids = [...box.keys()].filter(k => k.startsWith(pre)).map(k => k.slice(pre.length).split('/')[0]); if (!kids.length) return { error: 'ENOENT' }; return { value: ['.', '..', ...new Set(kids)] }; }
          return { value: ['.', '..', ...fs.readdirSync(w.disk).filter(n => !n.endsWith('.part'))] };
        }
        if (op === 'mkdir') { if (w.disk) fs.mkdirSync(w.disk, { recursive: true }); return { value: true }; }
        if (op === 'rename') {
          const to = where(b);
          if (!to) return { error: 'EACCES' };
          if (w.box && to.box) { if (!box.has(w.box)) return { error: 'ENOENT' }; const d = box.get(w.box); drop(w.box); put(to.box, d); return { value: true }; }
          if (w.disk && to.disk) { fs.mkdirSync(path.dirname(to.disk), { recursive: true }); fs.renameSync(w.disk, to.disk); return { value: true }; }
          return { error: 'EXDEV' };
        }
        if (op === 'stat') {
          if (w.box) return box.has(w.box) ? { value: { mode: 0o100644, size: box.get(w.box).length, mtime: new Date() } } : { error: 'ENOENT' };
          if (w.dir) return { value: { mode: 0o040755, size: 0, mtime: new Date() } };
          const st = fs.statSync(w.disk);
          return { value: { mode: st.isDirectory() ? 0o040755 : 0o100644, size: st.size, mtime: st.mtime } };
        }
      } catch (err) {
        return { error: err && err.code === 'ENOENT' ? 'ENOENT' : 'EIO' };
      }
      return { error: 'EINVAL' };
    }

    // ---- ROMs
    let roms = null;
    function rom(sha) {
      if (!/^[0-9a-f]{40}$/.test(String(sha))) return null;
      if (!roms || !roms[sha]) roms = romIndex(opts.roms.folder, path.join(dataDir, 'rom-index.json'));
      const hit = roms[sha];
      if (!hit) return null;
      try {
        const b = romRead(opts.roms.folder, hit);
        if (b && sha1(b) === sha) { gameLog(`[rom] ${hit.name}${hit.inner ? ' > ' + hit.inner : ''} for ${sha.slice(0, 8)}`); return b; }
      } catch { /* moved */ }
      roms = null;
      return null;
    }

    // ---- the page window
    S.open = () => {
      page = opts.openPage(`${base}?t=${encodeURIComponent(ticket)}&native=1`, {
        closed: () => { if (!S.over) end('page'); }
      });
      state('starting', { note: 'Opening Pokémon Boundless…' });
      try { romIndex(opts.roms.folder, path.join(dataDir, 'rom-index.json')); } catch { /* when asked */ }
    };
    S.owns = sender => !!(page && !page.isDestroyed() && page.owns(sender));
    S.ipc = (ch, ...a) => {
      if (ch === 'fs') return fsOp(...a);
      if (ch === 'rom') return rom(a[0]);
      if (ch === 'start') { pageStart().catch(err => { log.error('[boundless] start failed:', err && err.stack || err); toPage('boundless:fail', err.message || String(err)); }); return null; }
      if (ch === 'go') { S.goWanted = true; if (S.conn && S.waitingGo) sendGo(); return null; }
      if (ch === 'view') { setView(String(a[0])); return null; }
      if (ch === 'buttons') { put('native_buttons', String(a[0] || '')); return null; }
      if (ch === 'close') { closeAll(); return null; }
      return null;
    };
    function setView(v) {
      S.view = v;
      if (!page || page.isDestroyed()) return;
      if (v === 'game') { page.hide(); say('F', 'front'); return; }
      page.show(v === 'card');
      if (v === 'page' && S.conn) say('F', 'hide');
    }

    // ---- the start (every page load)
    let lastBuild = null;
    async function pageStart() {
      S.run++;
      const run = S.run;
      box.clear();
      S.goWanted = false;
      gameLog(`---- page start ${run}`);
      let lastNote = '';
      const prep = await prepareGame({ base, fetch, cacheDir: dataDir, shimDir, log,
        progress: p => {
          const note = p.step === 'download' ? `Downloading the game… ${Math.round(p.done / 1048576)} / ${Math.round(p.total / 1048576)} MB` : p.step === 'unpack' ? 'Unpacking the game…' : 'Getting the game files from the bot…';
          if (note !== lastNote) { lastNote = note; toPage('boundless:status', note, p.total ? p.done / p.total : null); state('starting', { note }); }
        } });
      if (S.over || run !== S.run) return;
      toPage('boundless:status', 'Starting…', 1);
      if (!S.srv) await listen();
      const fresh = lastBuild !== prep.dir;
      lastBuild = prep.dir;
      // (the game started again by itself, e.g. stepping into another game, and is already back:
      // never restart it a second time. The page's go may have come in while the files were checked,
      // then the game already has it; a second restart left a game waiting for a go that never came)
      const selfBack = !fresh && S.conn && S.selfRestartAt && Date.now() - S.selfRestartAt < 30000 && S.connAt >= S.selfRestartAt;
      if (selfBack) { S.selfRestartAt = 0; gameLog('[start] the game came back by itself'); if (S.goWanted && S.waitingGo) sendGo(); return; }
      if (S.conn && S.waitingGo && !fresh) return;                         // (the game started again by itself: it waits for go)
      // (it is starting again by itself and hasn't called back yet: it will, and then waits for go)
      // (also when the old game's line hasn't closed yet: a quick reload can come before the new one calls back)
      if (!fresh && (!S.conn || !(S.connAt >= S.selfRestartAt)) && S.proc && S.proc.exitCode === null && S.selfRestartAt && Date.now() - S.selfRestartAt < 30000) { gameLog('[start] the game is coming back'); return; }
      if (S.proc && S.proc.exitCode === null) {
        if (S.conn && !fresh) { gameLog('[start] the game starts again'); S.waitingGo = false; say('X', 'restart'); return; }
        // (a new build on the bot, or the game isn't talking: a new one)
        const old = S.proc;
        S.replacing = old;
        try { say('X'); } catch { /* gone */ }
        await Promise.race([new Promise(r => old.once('exit', r)), sleep(4000)]);
        try { if (old.exitCode === null) old.kill(); } catch { /* gone */ }
      }
      if (S.over || run !== S.run) return;
      spawnGame(prep.dir);
    }
    const key = crypto.randomBytes(16).toString('hex');
    function listen() {
      return new Promise((resolve, reject) => {
        S.srv = net.createServer(sock => {
          sock.setNoDelay(true);
          let hello = false;
          const onData = reader((op, name, data) => {
            if (!hello) {
              if (op !== 'H' || data.toString('utf8') !== key) { sock.destroy(); return; }
              hello = true;
              if (S.conn && S.conn !== sock) S.conn.destroy();
              S.conn = sock;
              waiting.clear();
              connected();
              return;
            }
            if (sock !== S.conn) return;
            fromGame(op, name, data);
          });
          sock.on('data', chunk => { try { onData(chunk); } catch (err) { log.warn('[boundless] line:', err.message); sock.destroy(); } });
          sock.on('error', () => {});
          sock.on('close', () => { if (S.conn === sock) { S.conn = null; S.waitingGo = false; } });
        });
        S.srv.on('error', reject);
        S.srv.listen(0, '127.0.0.1', resolve);
      });
    }
    function spawnGame(dir) {
      const env = { ...process.env, ARMENIABOT_BRIDGE_PORT: String(S.srv.address().port), ARMENIABOT_BRIDGE_KEY: key, ARMENIABOT_GAME_IDENTITY: identity };
      const args = [...(rt.args || []), dir];
      log.info && log.info('[boundless] starting', rt.exe, args.join(' '));
      gameLog(`---- start ${new Date().toISOString()} ${path.basename(dir)}`);
      const proc = spawn(rt.exe, args, { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false });
      S.proc = proc;
      const out = d => String(d).split(/\r?\n/).filter(Boolean).forEach(l => { if (!heard.delete(l)) gameLog(`[out] ${l}`); });
      proc.stdout.on('data', out);
      proc.stderr.on('data', out);
      proc.on('error', err => { if (S.proc === proc) { toPage('boundless:fail', `The native engine wouldn't start: ${err.message}`); end('error'); } });
      proc.on('exit', (code, sig) => {
        gameLog(`---- the game ended (${code === null ? sig : code})`);
        if (S.proc !== proc || S.replacing === proc) return;
        S.proc = null;
        // (the page is still writing the save back: it closes everything when it's done, or in 15 s at most)
        if (S.pageSaving && !crashed) { setTimeout(() => end('exit', code), 15000).unref(); return; }
        // (the game's window closed, START > QUIT, or a crash: the session ends; a restart the page asked for
        // happens inside the same process)
        end(crashed ? 'crash' : 'exit', code);
      });
      state('running');
    }
    function connected() {
      S.waitingGo = true;
      S.connAt = Date.now();
      gameLog('[line] the game is in');
      say('F', S.view === 'game' ? 'front' : 'hide');   // (build 36: the lobby first, then the game)
      if (S.goWanted) sendGo();
    }
    function sendGo() {
      for (const [name, data] of box) send('W', name, data);
      say('G');
      S.waitingGo = false;
      S.goWanted = false;
      gameLog('[line] go');
    }

    // ---- what the game says
    const heard = new Set();
    let crashed = false;
    function fromGame(op, name, data) {
      if (op === 'W') {
        box.set(name, Buffer.from(data));
        // Poképile from the in-game PC (pokepile.lua): the library opens it, as it does for the web page's frame
        if (name === 'coop_pile') {
          const m = /^(open|closed) (\d+)/.exec(data.toString('utf8'));
          if (m && `${m[1]} ${m[2]}` !== S.lastPile) { S.lastPile = `${m[1]} ${m[2]}`; emit({ type: 'pile', game: GAME, what: m[1], nonce: m[2] }); }
        }
      }
      else if (op === 'D') box.delete(name);
      else if (op === 'U') link(data.toString('utf8'));
      else if (op === 'Q') {
        // the game starts again by itself (its lobby, after a game is set up): the page saves and reloads, as on
        // the web (where love.js's main loop ending said pcgweb:quit; here that link can be lost with the old game)
        const how = data.toString('utf8');
        if (how === 'restart') { S.selfRestartAt = Date.now(); gameLog('[restart] the game starts again by itself'); toPage('boundless:link', 'pcgweb:quit'); }
        else {
          S.quitAt = Date.now();
          // its window was closed: the page writes the save back to the bot first (as START > QUIT does), then closes
          if (how !== 'app' && !S.closing && page && !page.isDestroyed()) { S.pageSaving = true; gameLog('[end] the game was closed: saving'); toPage('boundless:link', 'pcgweb:close'); }
        }
      }
      else if (op === 'L') {
        const t = data.toString('utf8');
        gameLog(t);
        heard.add(t);
        if (heard.size > 400) heard.delete(heard.values().next().value);
      } else if (op === 'E') {
        const t = data.toString('utf8');
        gameLog(`[error] ${t}`);
        if (!crashed) { crashed = true; emit({ type: 'crash', game: GAME, message: t.split('\n')[0].slice(0, 300) }); }
      }
    }
    function link(url) {
      if (url.startsWith('native:btn?')) {
        const id = new URLSearchParams(url.slice(url.indexOf('?') + 1)).get('id');
        if (/^[a-z-]{1,20}$/.test(id || '')) { gameLog(`[button] ${id}`); toPage('boundless:button', id); }
        return;
      }
      if (!url.startsWith('pcgweb:')) return;
      if (url.startsWith('pcgweb:cry')) { fetchCry(new URLSearchParams(url.slice(url.indexOf('?') + 1))); return; }
      // the game's window was closed (or the game quit): the end, not a restart
      if (url.startsWith('pcgweb:quit') && S.quitAt && Date.now() - S.quitAt < 4000) { gameLog('[end] the game was closed'); return; }
      if (url.startsWith('pcgweb:quit') && S.selfRestartAt && Date.now() - S.selfRestartAt < 4000) return;     // (already told)
      toPage('boundless:link', url);
    }
    // a newer Pokémon's own cry, from the bot, into the save folder (the page's fetchCry)
    const cryWanted = new Set();
    function fetchCry(q) {
      const kind = q.get('kind'), k = q.get('key'), to = path.resolve(String(q.get('to') || ''));
      if (!/^(gba|legacy|latest)$/.test(kind || '') || !/^[a-z0-9_]+$/.test(k || '')) return;
      const low = s => (process.platform === 'win32' ? s.toLowerCase() : s);   // (C:\Users\... in either case)
      if (!low(to).startsWith(low(path.resolve(saveDir) + path.sep)) || cryWanted.has(to)) return;
      cryWanted.add(to);
      fetch(`${base}cries/${kind}/${k}`).then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.arrayBuffer(); })
        .then(buf => { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.writeFileSync(to + '.part', Buffer.from(buf)); fs.renameSync(to + '.part', to); })
        .catch(err => gameLog(`[cry] ${kind}/${k}: ${err.message}`));
    }

    // ---- the end
    function closeAll() {
      if (S.closing) return;
      S.closing = true;
      say('X');
      const p = S.proc;
      setTimeout(() => { try { if (p && p.exitCode === null) p.kill(); } catch { /* gone */ } }, 5000).unref();
      end('close');
    }
    function end(why, code) {
      if (S.over) return;
      S.over = true;
      gameLog(`[end] ${why}`);
      try { if (S.proc && S.proc.exitCode === null) { say('X'); const p = S.proc; setTimeout(() => { try { if (p.exitCode === null) p.kill(); } catch { /* gone */ } }, 5000).unref(); } } catch { /* gone */ }
      try { if (page && !page.isDestroyed()) page.close(); } catch { /* gone */ }
      try { if (S.srv) S.srv.close(); } catch { /* fine */ }
      if (why === 'close') emit({ type: 'close', game: GAME });
      emit({ type: 'ended', game: GAME, code: code === undefined ? 0 : code, crashed });
    }
    S.front = () => { if (S.view === 'game') say('F', 'front'); else if (page && !page.isDestroyed()) page.show(false); };
    // (the app is closing: the page writes the save back to the bot first, as START > QUIT does; 7 s at most)
    S.stop = () => {
      if (S.over || S.stopAsked) return;
      if (!S.proc || S.waitingGo || !page || page.isDestroyed()) { end('stop'); return; }
      S.stopAsked = true;
      gameLog('[end] the app is closing: saving');
      toPage('boundless:link', 'pcgweb:close');
      setTimeout(() => end('stop'), 7000).unref();
    };
    S.toast = () => {};
    S.write = (name, text) => put(name, String(text));
    return S;
  }

  return {
    launch,
    running: () => !!(session && !session.over),
    info: () => (session && !session.over ? { state: 'running' } : null),
    front: () => { if (session && !session.over) session.front(); },
    // (the library hands the game a file: only Poképile's answer)
    write: (name, text) => { if (session && !session.over && name === 'coop_pileback') session.write(name, text); },
    stop: () => { if (session && !session.over) session.stop(); },
    toast: () => {},
    // the page window's calls (host.js routes them here when they come from that window)
    owns: sender => !!(session && !session.over && session.owns(sender)),
    ipc: (ch, ...a) => (session && !session.over ? session.ipc(ch, ...a) : null),
    logFile
  };
}

module.exports = { createBoundless, romIndex, romRead, zipEntries, zipRead, SAVE_PREFIX };
