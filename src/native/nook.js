'use strict';
// Animal Crossing as a native Windows game (2026-12-09).
//
// The game is the same Nookery (the PC port of the Animal Crossing decompilation) the web plays, built for Windows
// instead of the browser: the very same source, with the browser's town link swapped for a line to this app
// (native/nook-src: the patch and its build, .github/workflows/nook-native.yml). It ships inside the app
// (resources\native\nook\Nookery.exe); it reads the player's own disc image straight from the ROMs folder (any format
// the port reads: .iso, .gcm, .nkit.iso, .rvz, .ciso...). The disc never goes anywhere.
//
// Everything around the game stays the bot's own Animal Crossing page, unchanged in what it does: the towns, the
// bot link (who's in, the ground changes, the train), the town saves, "My own town" (on the bot too now), HD pictures,
// achievements. It runs in a window of its own (nook-preload.js) that talks to the game through this file instead
// of the browser build's memory:
//   - the page's files: /nook/... = the game's own folder (%APPDATA%\armeniabot Activities\native\nook\user: its
//     saves, config.json, HD pictures), /keep/... = what the page keeps between plays (in a browser: OPFS)
//   - the town line: the page's messages for the game (B frames), the game's for the bot (S), the game's events (E),
//     "a save was written" (D), the town's clock (C), the volumes (W / V), a remerge of the town save (M)
//   - the tags over the other players' heads: their names and Discord pictures (P), drawn by the game itself
//   - HD pictures: the pack's list from the page; an empty placeholder per picture, filled from the bot the first
//     time the game asks (T) and kept on this PC
//   - the windows: the page's shows while its menu (or a message) is up; while you play it hides
const fs = require('fs');
const path = require('path');
const net = require('net');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const { frame, reader } = require('./crystal');

const GAME = 'nook';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const DISC_EXT = /\.(iso|gcm|nkit|img|rvz|wia|ciso|gcz|wbfs|tgc|nfs)$/i;
const PLAIN_EXT = /\.(iso|gcm|nkit|img)$/i;

// a plain GameCube disc image's header: is it Animal Crossing (USA, revision 0)?
function readDiscHead(file) {
  let fd = null;
  try {
    fd = fs.openSync(file, 'r');
    const head = Buffer.alloc(0x60);
    if (fs.readSync(fd, head, 0, 0x60, 0) < 0x60) return { ok: false, why: 'That file is too small to be a disc image.' };
    if (head.readUInt32BE(0x1c) !== 0xc2339f3d) return { ok: false, why: 'That is not a GameCube disc image (.iso, .gcm, .nkit.iso or .rvz).' };
    const id = head.toString('latin1', 0, 6);
    const title = head.toString('latin1', 0x20, 0x60).replace(/\0.*$/s, '').trim();
    if (id !== 'GAFE01') return { ok: false, why: `That disc is ${id} ("${title}"). The game needs Animal Crossing for North America (GAFE01).` };
    if (head[6] !== 0 || head[7] !== 0) return { ok: false, why: `That is revision ${head[7]} of the disc; the game plays revision 0 (the first release).` };
    return { ok: true, title: title || 'Animal Crossing' };
  } catch (err) {
    return { ok: false, why: `Couldn't read it (${err.code || err.message}).` };
  } finally {
    if (fd !== null) try { fs.closeSync(fd); } catch { /* fine */ }
  }
}

// one path under a root, or null (no .., no drive letters)
function inside(root, rel) {
  const parts = String(rel || '').replace(/\\/g, '/').split('/').filter(p => p && p !== '.');
  if (parts.some(p => p === '..' || /[:*?"<>|\0]/.test(p))) return null;
  return parts.length ? path.join(root, ...parts) : root;
}

function createNook(opts) {
  const { server, fetch, dataDir, emit = () => {}, log = console } = opts;
  const userDir = path.join(dataDir, 'user');
  const keepDir = path.join(dataDir, 'keep');
  const discFile = path.join(dataDir, 'disc.json');
  const logFile = path.join(dataDir, 'nook-native.log');
  let session = null;

  function gameLog(line) {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      if (fs.existsSync(logFile) && fs.statSync(logFile).size > 2 * 1024 * 1024) fs.renameSync(logFile, logFile + '.old');
      fs.appendFileSync(logFile, `${new Date().toISOString().slice(11, 23)} ${line}\n`);
    } catch { /* fine */ }
  }

  // ---- the disc ---------------------------------------------------------------------------------------------------
  // a compressed image (.rvz, .ciso...): the game itself says whether it plays it (Nookery --check-disc)
  function checkWithGame(file) {
    const rt = opts.runtime();
    if (!rt || !rt.exe || !fs.existsSync(rt.exe)) return Promise.resolve({ ok: false, why: 'The game is missing from this app.' });
    return new Promise(resolve => {
      execFile(rt.exe, [...(rt.args || []), '--check-disc', file], { timeout: 30000, windowsHide: true, cwd: path.dirname(rt.exe) }, (err, out) => {
        if (String(out || '').trim().split(/\r?\n/).pop() === 'ok') resolve({ ok: true, title: 'Animal Crossing' });
        else resolve({ ok: false, why: err && err.killed ? 'Checking the disc took too long.' : 'That is not an Animal Crossing (USA) disc the game can play (it needs North America, the first release).' });
      });
    });
  }
  async function checkDisc(file) {
    let st;
    try { st = fs.statSync(file); } catch { return { ok: false, why: 'That file is gone.' }; }
    if (!st.isFile()) return { ok: false, why: 'That is not a file.' };
    if (st.size < 8 * 1024 * 1024) return { ok: false, why: 'That file is too small to be a disc image.' };
    const head = readDiscHead(file);
    if (head.ok || PLAIN_EXT.test(file)) return head.ok ? { ...head, size: st.size } : head;
    const r = await checkWithGame(file);
    return r.ok ? { ...r, size: st.size } : r;
  }
  const discInfo = d => ({ name: path.basename(d.path), title: d.title, size: d.size, made: d.made, inRoms: path.dirname(d.path) === path.resolve(opts.roms.folder) });
  // the disc this PC plays: the one picked before (if it's still there and the same), else the first in the ROMs folder
  async function disc() {
    try {
      const d = JSON.parse(fs.readFileSync(discFile, 'utf8'));
      const st = fs.statSync(d.path);
      if (st.isFile() && st.size === d.size && Math.floor(st.mtimeMs) === d.mtime) return discInfo(d);
    } catch { /* none, or moved */ }
    let names = [];
    try { names = fs.readdirSync(opts.roms.folder); } catch { names = []; }
    // (plain images first: they need no check by the game)
    names = names.filter(n => DISC_EXT.test(n)).sort((a, b) => Number(!PLAIN_EXT.test(a)) - Number(!PLAIN_EXT.test(b)));
    for (const n of names) {
      const full = path.resolve(opts.roms.folder, n);
      const r = await checkDisc(full);
      if (r.ok) return keepDisc(full, r);
    }
    return null;
  }
  function keepDisc(full, r) {
    const st = fs.statSync(full);
    const d = { path: full, size: st.size, mtime: Math.floor(st.mtimeMs), title: r.title, made: Date.now() };
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(discFile, JSON.stringify(d));
    gameLog(`[disc] ${full} (${st.size} bytes)`);
    return discInfo(d);
  }
  async function pickDisc() {
    const file = await opts.pickDisc();
    if (!file) return { ok: false, canceled: true };
    const r = await checkDisc(file);
    if (!r.ok) { gameLog(`[disc] ${file}: ${r.why}`); return { ok: false, why: r.why }; }
    return { ok: true, disc: keepDisc(path.resolve(file), r) };
  }
  function forgetDisc() { try { fs.unlinkSync(discFile); } catch { /* none */ } return true; }
  function discPath() { try { return JSON.parse(fs.readFileSync(discFile, 'utf8')).path; } catch { return null; } }

  // ---- HD pictures: an empty placeholder per picture of the pack; the game asks for each the first time ---------------
  const texDir = path.join(userDir, 'texture_pack');
  const texOff = path.join(userDir, 'texture_pack.off');
  const texMark = dir => path.join(dir, '.armeniabot-hd.json');
  let hdPack = null;   // { version, index: Map(rel -> i) }
  async function hd({ version, files, on }) {
    const ver = String(version || '');
    const list = Array.isArray(files) ? files.map(f => String(Array.isArray(f) ? f[0] : f)) : [];
    const readMark = dir => { try { return JSON.parse(fs.readFileSync(texMark(dir), 'utf8')); } catch { return null; } };
    if (!on || !ver || !list.length) {
      // off: the pack steps aside (kept, for when it's on again); the game makes itself an empty texture_pack
      hdPack = null;
      if (readMark(texDir)) { fs.rmSync(texOff, { recursive: true, force: true }); fs.renameSync(texDir, texOff); }
      gameLog('[hd] off');
      return { ok: true, on: false };
    }
    if (!readMark(texDir) && readMark(texOff)) { fs.rmSync(texDir, { recursive: true, force: true }); fs.renameSync(texOff, texDir); }
    const mark = readMark(texDir);
    if (!mark || mark.version !== ver || mark.count !== list.length) {
      // a new pack version (or none yet): the old pictures go, the new list's placeholders come
      fs.rmSync(texDir, { recursive: true, force: true });
      fs.mkdirSync(texDir, { recursive: true });
      const made = new Set();
      let n = 0;
      for (const rel of list) {
        const full = inside(texDir, rel);
        if (!full || full === texDir) continue;
        const dir = path.dirname(full);
        if (!made.has(dir)) { fs.mkdirSync(dir, { recursive: true }); made.add(dir); }
        fs.writeFileSync(full, '');
        if (++n % 500 === 0) await sleep(0);
      }
      fs.writeFileSync(texMark(texDir), JSON.stringify({ version: ver, count: list.length }));
      gameLog(`[hd] v${ver}: ${n} placeholders`);
    }
    hdPack = { version: ver, index: new Map(list.map((rel, i) => [rel.replace(/\\/g, '/'), i])) };
    return { ok: true, on: true };
  }

  function launch() {
    if (session && !session.over) { session.front(); return { ok: true, already: true }; }
    const rt = opts.runtime();
    if (!rt || !rt.exe || !fs.existsSync(rt.exe)) throw new Error('Animal Crossing is missing from this app. Reinstall the app, or play the web version.');
    session = createSession(rt);
    session.open();
    return { ok: true };
  }

  function createSession(rt) {
    const S = { over: false, proc: null, srv: null, conn: null, view: 'page', closing: false, quitAsked: false, ended: false };
    let page = null;
    const key = crypto.randomBytes(16).toString('hex');
    const queue = [];                 // what the page has for the game before it's on the line
    const town = { on: 0, seat: -1, need: 0 };
    let myName = '', clock = null, volume = null;
    const people = new Map();         // seat -> frame body (name\nrgba)
    const remerges = new Map();       // request -> resolve
    let remergeNext = 1;

    const state = (st, extra) => emit({ type: 'state', game: GAME, state: st, ...extra });
    const toPage = ev => { if (page && !page.isDestroyed()) page.send('nook:ev', ev); };
    const online = () => !!(S.conn && !S.conn.destroyed && S.hello);
    function send(op, name, data) {
      if (online()) S.conn.write(frame(op, name, data));
      else if (op === 'B') {
        // (positions can go; ground changes never: the game's own rule)
        if (queue.length > 3000) { const i = queue.findIndex(q => q.op === 'B' && q.data[0] === 1); if (i >= 0) queue.splice(i, 1); }
        if (queue.length < 20000) queue.push({ op, name, data });
      }
    }

    // ---- the page's files
    function where(p) {
      p = String(p || '').replace(/\\/g, '/');
      if (p === '/nook' || p.startsWith('/nook/')) return inside(userDir, p.slice(5));
      if (p === '/keep' || p.startsWith('/keep/')) return inside(keepDir, p.slice(5));
      return null;
    }
    function fsOp(op, a, b) {
      const w = where(a);
      if (!w) return { error: 'EACCES' };
      try {
        if (op === 'read') return { value: fs.readFileSync(w) };
        if (op === 'write') { fs.mkdirSync(path.dirname(w), { recursive: true }); fs.writeFileSync(w + '.part', Buffer.from(b || [])); fs.renameSync(w + '.part', w); return { value: true }; }
        if (op === 'unlink') { fs.unlinkSync(w); return { value: true }; }
        if (op === 'readdir') return { value: ['.', '..', ...fs.readdirSync(w).filter(n => !n.endsWith('.part'))] };
        if (op === 'mkdir') { fs.mkdirSync(w, { recursive: true }); return { value: true }; }
        if (op === 'stat') { const st = fs.statSync(w); return { value: { mode: st.isDirectory() ? 0o040755 : 0o100644, size: st.size, mtime: Math.floor(st.mtimeMs) } }; }
      } catch (err) {
        return { error: err && err.code === 'ENOENT' ? 'ENOENT' : 'EIO' };
      }
      return { error: 'EINVAL' };
    }

    // ---- the page window
    S.open = () => {
      page = opts.openPage(`${server}/nook/?native=1`, { closed: () => { if (!S.over) end('page'); } });
      state('starting', { note: 'Opening Animal Crossing…' });
      gameLog(`---- page ${new Date().toISOString()}`);
    };
    S.owns = sender => !!(page && !page.isDestroyed() && page.owns(sender));
    S.ipc = (ch, ...a) => {
      switch (ch) {
        case 'fs': return fsOp(...a);
        case 'disc': return disc();
        case 'pickDisc': return pickDisc();
        case 'forgetDisc': return forgetDisc();
        case 'prepare': return prepare(String(a[0]));
        case 'hd': return hd(a[0] || {});
        case 'start': return start(a[0] || {});
        case 'net': { const u8 = Buffer.from(a[0] || []); if (u8.length) send('B', '', u8); return null; }
        case 'state': {
          const [on, seat, need] = a;
          town.on = on ? 1 : 0; town.seat = Number.isInteger(seat) ? seat : -1; town.need = need ? 1 : 0;
          send('O', '', `${town.on} ${town.seat} ${town.need}`);
          return null;
        }
        case 'clock': clock = Math.round(Number(a[0]) || 0); send('C', '', String(clock)); return null;
        case 'volume': volume = a.slice(0, 3).map(v => Math.max(0, Math.min(100, Math.round(Number(v) || 0)))).join(' '); send('W', '', volume); return null;
        case 'toast': if (S.view === 'game') send('U', '', String(a[0] || '').slice(0, 300)); return null;
        case 'people': setPeople(a[0]); return null;
        case 'remerge': return remerge(String(a[0] || ''));
        case 'view': setView(String(a[0])); return null;
        case 'line': gameLog(String(a[0] || '').slice(0, 2000)); return null;
        case 'close': closeAll(); return null;
        default: return null;
      }
    };
    function setView(v) {
      S.view = v === 'game' ? 'game' : 'page';
      if (!page || page.isDestroyed()) return;
      if (S.view === 'game' && S.proc) { page.hide(); send('F', '', ''); }
      else page.show();
      state('running');
    }

    // ---- the start
    function prepare(mode) {
      // the saves the page brings in, and nothing else: the game's own folder keeps its settings and the HD pictures
      for (const d of ['save', 'town']) fs.rmSync(path.join(userDir, d), { recursive: true, force: true });
      for (const d of ['save/card_a', 'save/card_b', 'town']) fs.mkdirSync(path.join(userDir, d), { recursive: true });
      gameLog(`[start] ${mode}`);
      return true;
    }
    async function start({ name }) {
      if (S.proc || S.starting) return { ok: true, already: true };
      const discAt = discPath();
      if (!discAt || !fs.existsSync(discAt)) return { error: 'Your disc is gone from where it was: pick it again.' };
      myName = String(name || '').slice(0, 64);
      S.starting = true;
      try { if (!S.srv) await listen(); } finally { S.starting = false; }
      if (S.over) return { error: 'closed' };
      const env = { ...process.env, ARMENIABOT_BRIDGE_PORT: String(S.srv.address().port), ARMENIABOT_BRIDGE_KEY: key,
        ARMENIABOT_NOOK_LATEST: path.join(userDir, 'town', 'latest.gci') };
      const args = [...(rt.args || []), '--disc', discAt, '--user-dir', userDir];
      gameLog(`---- start ${new Date().toISOString()} ${rt.exe} ${args.join(' ')}`);
      const proc = spawn(rt.exe, args, { cwd: path.dirname(rt.exe), env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false });
      S.proc = proc;
      const out = d => String(d).split(/\r?\n/).filter(Boolean).forEach(l => gameLog(`[out] ${l}`));
      proc.stdout.on('data', out);
      proc.stderr.on('data', out);
      proc.on('error', err => { if (S.proc === proc) { S.proc = null; gameLog(`[start] ${err.message}`); toPage({ type: 'ended', code: -1, crashed: true, message: `The game wouldn't start: ${err.message}` }); } });
      proc.on('exit', (code, sig) => {
        gameLog(`---- the game ended (${code === null ? sig : code})`);
        if (S.proc !== proc) return;
        S.proc = null;
        S.conn = null;
        for (const r of remerges.values()) r(-1);
        remerges.clear();
        const crashed = !S.closing && !S.quitAsked && code !== 0;
        if (S.closing) return;
        // the page sends the last save to the bot, then closes everything (or says what went wrong); 30 s at most
        toPage({ type: 'ended', code: code === null ? -1 : code, crashed });
        if (crashed) emit({ type: 'crash', game: GAME, message: `Animal Crossing stopped (${code === null ? sig : code}).` });
        if (!crashed) setTimeout(() => { if (!S.over && !S.proc) end('exit', code); }, 30000).unref();
        if (page && !page.isDestroyed()) page.show();
      });
      state('running');
      return { ok: true };
    }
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
              S.hello = true;
              connected();
              return;
            }
            if (sock !== S.conn) return;
            fromGame(op, name, data);
          });
          sock.on('data', chunk => { try { onData(chunk); } catch (err) { log.warn && log.warn('[nook] line:', err.message); sock.destroy(); } });
          sock.on('error', () => {});
          sock.on('close', () => { if (S.conn === sock) S.conn = null; });
        });
        S.srv.on('error', reject);
        S.srv.listen(0, '127.0.0.1', resolve);
      });
    }
    function connected() {
      gameLog('[line] the game is in');
      if (myName) send('N', '', myName);
      send('O', '', `${town.on} ${town.seat} ${town.need}`);
      if (clock !== null) send('C', '', String(clock));
      if (volume !== null) send('W', '', volume);
      for (const [seat, body] of people) send('P', String(seat), body);
      while (queue.length) { const q = queue.shift(); send(q.op, q.name, q.data); }
      if (S.view === 'game') send('F', '', '');
    }

    // ---- what the game says
    function fromGame(op, name, data) {
      if (op === 'S') toPage({ type: 'net', data: new Uint8Array(data) });
      else if (op === 'E') toPage({ type: 'event', json: data.toString('utf8') });
      else if (op === 'D') toPage({ type: 'dirty' });
      else if (op === 'L') { const t = data.toString('utf8'); gameLog(`[game] ${t}`); toPage({ type: 'line', text: t }); }
      else if (op === 'V') toPage({ type: 'volume', value: Number(data.toString('utf8')) | 0 });
      else if (op === 'M') { const r = remerges.get(Number(name)); remerges.delete(Number(name)); if (r) r(Number(data.toString('utf8')) | 0); }
      else if (op === 'T') texture(name, data.toString('utf8'));
      else if (op === 'Q') { S.quitAsked = true; gameLog('[end] the game\'s window was closed'); }
    }
    function remerge(p) {
      const full = where(p);
      if (!full || !online()) return Promise.resolve(-1);
      const id = remergeNext++;
      return new Promise(resolve => {
        remerges.set(id, resolve);
        send('M', String(id), full);
        setTimeout(() => { if (remerges.delete(id)) resolve(-1); }, 15000).unref();
      });
    }

    // an HD picture the game wants: from the bot, onto this PC, for good
    const texBusy = [];
    let texRunning = 0, texGot = 0, texFailed = 0;
    function texture(id, p) {
      texBusy.push({ id, p });
      pumpTex();
    }
    function pumpTex() {
      while (texRunning < 6 && texBusy.length) {
        const { id, p } = texBusy.shift();
        texRunning++;
        oneTex(p).then(ok => { if (ok) texGot++; else texFailed++; send('t', id, ok ? '1' : '0'); })
          .finally(() => { texRunning--; pumpTex(); });
      }
    }
    async function oneTex(p) {
      const full = path.resolve(p);
      const root = path.resolve(texDir) + path.sep;
      if (!hdPack || !full.startsWith(root)) return false;
      const rel = full.slice(root.length).replace(/\\/g, '/');
      const i = hdPack.index.get(rel);
      if (i === undefined) return false;
      try {
        const r = await fetch(`${server}/nook/hd/f/${i}?v=${encodeURIComponent(hdPack.version)}`);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const buf = Buffer.from(await r.arrayBuffer());
        if (buf.length < 2) throw new Error('empty');
        fs.writeFileSync(full + '.part', buf);
        fs.renameSync(full + '.part', full);
        return true;
      } catch (err) {
        if (texFailed < 20) gameLog(`[hd] ${rel}: ${err.message}`);
        return false;
      }
    }
    S.texTimer = setInterval(() => { if (texGot || texFailed) gameLog(`[hd] ${texGot} pictures in, ${texFailed} failed, ${texBusy.length + texRunning} waiting`); }, 60000);
    S.texTimer.unref();

    // ---- the other players: their names and Discord pictures for the tags over their heads
    const avatars = new Map();   // id -> Promise<rgba | null>
    function avatar(id) {
      if (!avatars.has(id)) {
        avatars.set(id, fetch(`${server}/avatars/${encodeURIComponent(id)}.png`)
          .then(r => (r.ok ? r.arrayBuffer() : null))
          .then(b => (b && opts.toRgba32 ? opts.toRgba32(Buffer.from(b)) : null))
          .catch(() => null));
      }
      return avatars.get(id);
    }
    function setPeople(list) {
      const seen = new Set();
      for (const p of Array.isArray(list) ? list.slice(0, 16) : []) {
        const seat = Number(p && p.seat);
        if (!Number.isInteger(seat) || seat < 0 || seat > 255) continue;
        const name = String(p.name || '').replace(/[\r\n]/g, ' ').slice(0, 40);
        const id = /^\d{5,25}$/.test(String(p.id || '')) ? String(p.id) : '';
        seen.add(seat);
        const prev = people.get(seat);
        const plain = Buffer.from(name + '\n');
        if (!prev || !prev.subarray(0, plain.length).equals(plain)) { people.set(seat, plain); send('P', String(seat), plain); }
        if (id) avatar(id).then(rgba => {
          if (!rgba || !people.has(seat) || !people.get(seat).subarray(0, plain.length).equals(plain)) return;
          const body = Buffer.concat([plain, rgba]);
          if (people.get(seat).equals(body)) return;
          people.set(seat, body);
          send('P', String(seat), body);
        });
      }
      for (const seat of [...people.keys()]) if (!seen.has(seat)) { people.delete(seat); send('P', String(seat), ''); }
    }

    // ---- the end
    function closeAll() {
      if (S.closing) return;
      S.closing = true;
      send('X', '', '');
      const p = S.proc;
      setTimeout(() => { try { if (p && p.exitCode === null) p.kill(); } catch { /* gone */ } }, 8000).unref();
      end('close');
    }
    function end(why, code) {
      if (S.over) return;
      S.over = true;
      gameLog(`[end] ${why}`);
      clearInterval(S.texTimer);
      try { if (S.proc && S.proc.exitCode === null) { send('X', '', ''); const p = S.proc; setTimeout(() => { try { if (p.exitCode === null) p.kill(); } catch { /* gone */ } }, 8000).unref(); } } catch { /* gone */ }
      try { if (page && !page.isDestroyed()) page.close(); } catch { /* gone */ }
      try { if (S.srv) S.srv.close(); } catch { /* fine */ }
      if (why === 'close') emit({ type: 'close', game: GAME });
      emit({ type: 'ended', game: GAME, code: code === undefined ? 0 : code, crashed: false });
    }
    S.front = () => { if (S.view === 'game' && S.proc) send('F', '', ''); else if (page && !page.isDestroyed()) page.show(); };
    // (the app is closing: the game closes itself, then the page sends the last save to the bot, as when its window is
    // closed; 8 s at most. Ending both at once lost what was played since the last autosave)
    S.stop = () => {
      if (S.over || S.stopAsked) return;
      if (!S.proc || !online()) { end('stop'); return; }
      S.stopAsked = true;
      S.quitAsked = true;
      gameLog('[end] the app is closing: saving');
      send('X', '', '');
      setTimeout(() => end('stop'), 8000).unref();
    };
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

module.exports = { createNook, readDiscHead, inside };
