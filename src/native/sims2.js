'use strict';
// The Sims 2 as a native Windows game (2026-12-14; benpaq: "let's do both for #2").
//
// The Sims 2 Activity is a static recompilation of the original Xbox game (XboxXBERecomp): the game's program turned
// into C++ and built with a runtime that stands in for the Xbox. The browser gets that built for WebAssembly from the
// bot. The recompiler's runtime has a real Windows side too (Direct3D 12, XAudio2), so the app plays it as a Windows
// program. But the C++ the recompiler writes is the game's own code, so no copy of it can be put online: like the
// web build, each player's copy is made from their own disc, here on their own PC, once:
//
//   1. the disc: the ROMs folder's Sims 2 disc image (.iso / .xiso), or one picked; default.xbe is read from it and
//      checked (SHA-1 16f9e41c...: The Sims 2, USA)
//   2. the recompiler (xbe_recomp.exe) writes the game's code into work\generated\game
//   3. a free C++ compiler (LLVM for Windows, llvm-mingw) compiles it, the parts at once on the PC's cores
//   4. it is linked with the runtime (libsims2rt.a, made from native/sims2-src by sims2-native.yml) into Sims2.exe
//
// The compiler and the runtime are two engines the app downloads the first time (engines.js: 'mingw', 'sims2'). When
// either changes in an app update, the next start makes the player's copy again by itself, before the game opens
// (benpaq 2026-12-14: "do what the Double Dash port is doing"): the disc it found before, and only what changed:
// a new runtime is a new link (seconds), a new recompiler writes the code again but only the parts whose code is
// different are compiled again (each part's object file is kept with a key of its code, the headers and the flags).
//
// The game runs from %APPDATA%\armeniabot Activities\native\sims2\run (Sims2.exe, hdd\ = the Xbox's hard disk, logs\).
// The saves (hdd\E: the game's and the dashboard's save data) go to the bot at the end of each session and every
// few minutes while it runs, and come back from it at the start when the bot's copy is newer (GET/POST
// /api/sims2/pcsave): the same saves on every PC. A bot without that route keeps them on this PC.
//
// Everything about it shows in the app's own small window (sims2.html, sims2-preload.js): finding the disc, the
// build's progress, playing, saving. The browser version (together, visits, CURSED mode's picture effects) stays the
// library's Sims 2 page: SETTINGS > "sims2Browser" / the WEB badge.
const fs = require('fs');
const path = require('path');
const os = require('os');
const zlib = require('zlib');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { createSims2Ach } = require('./sims2ach');

const GAME = 'sims2';
const XBE_SHA1 = '16f9e41ce26c315a758f25d43ba1fa9d3809d1ad';
const SECTOR = 2048;
const MAGIC = 'MICROSOFT*XBOX*MEDIA';
const DISC_NAME = /\.(iso|xiso|img|bin)$/i;
const SYNC_EVERY = 3 * 60 * 1000;
const WATCH_EVERY = 1000;   // (achievements: the game writes what it reads to run\s2watch.txt once a second; sims2ach.js)
const MAX_SAVES = 96 * 1024 * 1024;

const sha1 = buf => crypto.createHash('sha1').update(buf).digest('hex');

// ---- the disc: default.xbe from an original Xbox disc image (XDVDFS; a plain .xiso, or a full dump with the game's
// part at 0x18300000). Throws an error for the player when it isn't The Sims 2 (USA).
function readXbe(file, want = XBE_SHA1) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const read = (at, n) => { const b = Buffer.alloc(n); const got = fs.readSync(fd, b, 0, n, at); return got === n ? b : b.subarray(0, got); };
    let base = -1;
    for (const b of [0, 0x18300000]) if (size >= b + 0x10000 + SECTOR && read(b + 0x10000, 20).toString('latin1') === MAGIC) { base = b; break; }
    if (base < 0) throw new Error(`${path.basename(file)} isn't an original Xbox disc image. If it's a .7z or .zip, unzip it first.`);
    const vd = read(base + 0x10000, SECTOR);
    const rootSector = vd.readUInt32LE(20), rootSize = vd.readUInt32LE(24);
    if (!rootSize || rootSize > 16 * 1024 * 1024) throw new Error(`${path.basename(file)} looks damaged (its file table can't be read).`);
    const table = read(base + rootSector * SECTOR, Math.ceil(rootSize / SECTOR) * SECTOR);
    let found = null;
    const seen = new Set();
    (function visit(off) {
      if (found || off + 14 > rootSize || seen.has(off) || table.readUInt16LE(off) === 0xFFFF) return;
      seen.add(off);
      const name = table.toString('latin1', off + 14, off + 14 + table[off + 13]);
      if (name.toLowerCase() === 'default.xbe' && !(table[off + 12] & 0x10)) { found = { sector: table.readUInt32LE(off + 4), size: table.readUInt32LE(off + 8) }; return; }
      const left = table.readUInt16LE(off) * 4, right = table.readUInt16LE(off + 2) * 4;
      if (left) visit(left);
      if (right) visit(right);
    })(0);
    if (!found || found.size > 64 * 1024 * 1024) throw new Error(`There's no game program (default.xbe) on ${path.basename(file)}.`);
    const xbe = read(base + found.sector * SECTOR, found.size);
    const sha = sha1(xbe);
    if (sha !== want) throw new Error(`${path.basename(file)} isn't The Sims 2 for the original Xbox (USA), the release this port is made for.`);
    return xbe;
  } finally { fs.closeSync(fd); }
}

// the ROMs folder's Sims 2 disc: names that say Sims first, then any disc image big enough to be one
function findDisc(folder, want = XBE_SHA1) {
  let names = [];
  try { names = fs.readdirSync(folder); } catch { return null; }
  const score = n => (/sims\s*2/i.test(n) ? 2 : /sims/i.test(n) ? 1 : 0);
  names = names.filter(n => DISC_NAME.test(n)).sort((a, b) => score(b) - score(a));
  for (const n of names) {
    const full = path.join(folder, n);
    try {
      if (!fs.statSync(full).isFile() || fs.statSync(full).size < 64 * 1024 * 1024) continue;
      readXbe(full, want);
      return full;
    } catch { /* not this one */ }
  }
  return null;
}

// a key of a folder's files (names and contents), or of some files
function filesKey(root, filter = () => true) {
  const h = crypto.createHash('sha256');
  const walk = rel => {
    let list = [];
    try { list = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch { return; }
    list.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const d of list) {
      const r = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) walk(r);
      else if (d.isFile() && filter(r)) h.update(`${r}\0`).update(fs.readFileSync(path.join(root, r))).update('\n');
    }
  };
  walk('');
  return h.digest('hex').slice(0, 24);
}
const keyOf = (...parts) => crypto.createHash('sha256').update(parts.map(p => (typeof p === 'string' ? p : JSON.stringify(p))).join('\0')).digest('hex').slice(0, 24);
const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 1)); };

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const d of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, d.name), b = path.join(to, d.name);
    if (d.isDirectory()) copyDir(a, b); else if (d.isFile()) fs.copyFileSync(a, b);
  }
}

// ---- the saves: every file under a folder as { rel: base64 }, and back
function readTree(root) {
  const files = {};
  let total = 0;
  const walk = rel => {
    let list = [];
    try { list = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch { return; }
    for (const d of list) {
      const r = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) walk(r);
      else if (d.isFile()) {
        const b = fs.readFileSync(path.join(root, r));
        total += b.length;
        if (total > MAX_SAVES) throw new Error('the saves are too big to send');
        files[r] = b.toString('base64');
      }
    }
  };
  walk('');
  return files;
}
function treeKey(files) {
  const h = crypto.createHash('sha256');
  for (const r of Object.keys(files).sort()) h.update(`${r}\0${files[r]}\n`);
  return h.digest('hex').slice(0, 24);
}
const SAFE_REL = /^(?!.*(^|\/)\.\.?(\/|$))[^\\:*?"<>|\0]{1,240}$/;
function writeTree(root, files) {
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(root, { recursive: true });
  for (const [r, b64] of Object.entries(files || {})) {
    if (!SAFE_REL.test(r) || typeof b64 !== 'string') continue;
    const full = path.join(root, ...r.split('/'));
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, Buffer.from(b64, 'base64'));
  }
}
function newestIn(root) {
  let t = 0;
  const walk = dir => {
    let list = [];
    try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const d of list) {
      const f = path.join(dir, d.name);
      if (d.isDirectory()) walk(f); else { try { t = Math.max(t, fs.statSync(f).mtimeMs); } catch { /* gone */ } }
    }
  };
  walk(root);
  return Math.round(t);
}

// opts: server, fetch, dataDir, engineDir(name) (where the 'sims2' and 'mingw' engines are), roms: { folder },
// pickDisc() -> a path or null, openWindow(hooks) -> the app's Sims 2 window, token() -> the library's sign-in,
// emit, log; for tests: tools() -> { cxx, recomp } (a compiler and a recompiler that run on this computer),
// runtime(exe) -> { exe, args } (a stand-in for the game), cpus, watchEvery (ms between looks at the game's watch file)
function createSims2(opts) {
  const { server, dataDir, emit = () => {}, log = console } = opts;
  const want = opts.xbeSha1 || XBE_SHA1;          // (tests: a stand-in disc)
  const fetch = opts.fetch || globalThis.fetch;
  const workDir = path.join(dataDir, 'work');
  const objDir = path.join(dataDir, 'obj');
  const runDir = path.join(dataDir, 'run');
  const exePath = path.join(runDir, 'Sims2.exe');
  const logFile = path.join(dataDir, 'sims2-native.log');
  const discFile = path.join(dataDir, 'disc.json');
  const savesFile = path.join(dataDir, 'saves.json');
  const savesDir = () => path.join(runDir, 'hdd', 'E');
  const watchFile = path.join(runDir, 's2watch.txt');
  let session = null;

  function gameLog(line) {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      if (fs.existsSync(logFile) && fs.statSync(logFile).size > 2 * 1024 * 1024) fs.renameSync(logFile, logFile + '.old');
      fs.appendFileSync(logFile, `${new Date().toISOString().slice(0, 23)} ${line}\n`);
    } catch { /* fine */ }
  }

  // the two engines: the runtime (+ recompiler) and the compiler
  function tools() {
    const rt = opts.engineDir('sims2');
    const tc = opts.engineDir('mingw');
    const info = readJson(path.join(rt, 'sims2-native.json'));
    const cc = readJson(path.join(tc, 'mingw.json'));
    if (!info || !Array.isArray(info.compile) || !Array.isArray(info.link)) throw new Error('The Sims 2\'s PC files are missing. Restart the app to download them again.');
    if (!cc || typeof cc.cxx !== 'string') throw new Error('The compiler the Sims 2 port needs is missing. Restart the app to download it again.');
    const t = opts.tools ? opts.tools() : {};
    return {
      rt, tc, info, cc,
      cxx: t.cxx || path.join(tc, ...cc.cxx.split('/')),
      recomp: t.recomp || path.join(rt, 'recomp', 'xbe_recomp.exe'),
      compile: t.compile || info.compile,
      link: t.link || info.link
    };
  }

  // what the player's copy is made of now: when it differs from build.json, the copy is made again (only what changed)
  function buildKey(T, disc) {
    return keyOf(filesKey(T.rt), T.cc, T.compile, T.link, opts.tools ? JSON.stringify([T.cxx, T.recomp]) : '', want, disc ? 'disc' : '');
  }
  function upToDate() {
    try {
      const T = tools();
      const b = readJson(path.join(dataDir, 'build.json'));
      return !!(b && b.key === buildKey(T, true) && fs.existsSync(exePath));
    } catch { return false; }
  }

  // ---- running a program, its output to the log; a cancel kills it
  function run(S, cmd, args0, cwd) {
    const [exe, ...pre] = [].concat(cmd);
    const args = [...pre, ...args0];
    return new Promise((resolve, reject) => {
      let p;
      try { p = spawn(exe, args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); } catch (err) { reject(err); return; }
      S.kids.add(p);
      let tail = '';
      const out = d => { tail = (tail + d).slice(-4000); };
      p.stdout.on('data', out);
      p.stderr.on('data', out);
      p.on('error', err => { S.kids.delete(p); reject(err); });
      p.on('exit', code => {
        S.kids.delete(p);
        if (S.cancelled) return reject(new Error('cancelled'));
        if (code === 0) resolve(tail);
        else { const e = new Error(`${path.basename(exe)} stopped (${code})`); e.tail = tail; reject(e); }
      });
    });
  }

  // ---- making the player's copy (steps 1-4 above), only what changed since the last time
  async function build(S, disc) {
    const T = tools();
    const key = buildKey(T, true);
    const was = readJson(path.join(dataDir, 'build.json'));
    if (was && was.key === key && fs.existsSync(exePath)) return { built: false };
    const t0 = Date.now();
    gameLog(`[build] start (${was ? 'an update changed the game\'s code' : 'first build'})`);
    S.status(was ? 'Updating your copy of the game' : 'Making your copy of the game', 'Reading the game from your disc', 0.02);

    // 2. the game's code, written again only when the recompiler, its tables or the disc changed
    const gen = path.join(workDir, 'generated', 'game');
    const recompDir = path.join(T.rt, 'recomp');
    const genKey = keyOf(filesKey(recompDir), opts.tools ? JSON.stringify(T.recomp) : '', want);
    const genWas = readJson(path.join(workDir, 'gen.json'));
    if (!genWas || genWas.key !== genKey || !fs.existsSync(path.join(gen, 'x86_func_mapping.cpp'))) {
      const xbe = readXbe(disc, want);
      fs.rmSync(path.join(workDir, 'generated'), { recursive: true, force: true });
      fs.mkdirSync(path.join(workDir, 'assets'), { recursive: true });
      fs.writeFileSync(path.join(workDir, 'assets', 'default.xbe'), xbe);
      // (the recompiler only ever sees paths relative to its working folder)
      fs.rmSync(path.join(workDir, 'xdk'), { recursive: true, force: true });
      copyDir(path.join(recompDir, 'xdk'), path.join(workDir, 'xdk'));
      copyDir(path.join(recompDir, 'config'), path.join(workDir, 'config'));
      S.status(null, 'Turning the game\'s Xbox code into C++', 0.06);
      const r0 = Date.now();
      await run(S, T.recomp, ['config/game.toml', '--xdk', 'xdk'], workDir);
      gameLog(`[build] recompiled in ${Date.now() - r0} ms`);
      // (the disc's program isn't needed once its code is written)
      try { fs.rmSync(path.join(workDir, 'assets'), { recursive: true, force: true }); } catch { /* fine */ }
      writeJson(path.join(workDir, 'gen.json'), { key: genKey, at: new Date().toISOString() });
    }

    // 3. compiling: each part again only when its code, the headers or the flags changed
    fs.writeFileSync(path.join(gen, 'xbe_sha1.cpp'), `extern const char kImageSha1[] = "${want}";\n`);
    const include = path.join(T.rt, 'include');
    const headers = keyOf(filesKey(include), filesKey(gen, r => /\.h$/.test(r)), T.compile, T.cc, opts.tools ? JSON.stringify(T.cxx) : '');
    const sources = fs.readdirSync(gen).filter(n => /\.cpp$/.test(n)).sort();
    fs.mkdirSync(objDir, { recursive: true });
    const objsFile = path.join(objDir, 'objs.json');
    const objs = readJson(objsFile) || {};
    const todo = [];
    for (const n of sources) {
      const k = keyOf(headers, crypto.createHash('sha256').update(fs.readFileSync(path.join(gen, n))).digest('hex'));
      const o = path.join(objDir, n.replace(/\.cpp$/, '.o'));
      if (objs[n] !== k || !fs.existsSync(o)) todo.push({ n, k, o });
    }
    for (const n of Object.keys(objs)) if (!sources.includes(n)) { delete objs[n]; try { fs.rmSync(path.join(objDir, n.replace(/\.cpp$/, '.o'))); } catch { /* gone */ } }
    gameLog(`[build] ${todo.length} of ${sources.length} parts to compile`);
    const cpus = opts.cpus || (os.availableParallelism ? os.availableParallelism() : os.cpus().length) || 2;
    // (one part can take ~1.5 GB while it compiles: no more at once than the PC has room for)
    const jobs = Math.max(1, Math.min(cpus > 2 ? cpus - 1 : cpus, Math.floor(os.totalmem() / (1.5 * 1024 * 1024 * 1024)) || 1));
    let done = 0, failed = null;
    const c0 = Date.now();
    const next = async () => {
      while (todo.length && !failed && !S.cancelled) {
        const j = todo.shift();
        try {
          await run(S, T.cxx, [...T.compile, '-I', gen, '-I', include, '-c', path.join(gen, j.n), '-o', j.o + '.tmp'], workDir);
          fs.renameSync(j.o + '.tmp', j.o);
          objs[j.n] = j.k;
          writeJson(objsFile, objs);
        } catch (err) { if (!failed) failed = err; gameLog(`[build] ${j.n}: ${err.message}\n${err.tail || ''}`); }
        done++;
        S.status(null, `Compiling the game: part ${done} of ${done + todo.length}`, 0.12 + 0.8 * done / Math.max(1, done + todo.length));
      }
    };
    if (todo.length) {
      S.status(null, `Compiling the game on ${jobs} core${jobs === 1 ? '' : 's'}`, 0.12);
      await Promise.all(Array.from({ length: jobs }, next));
      if (S.cancelled) throw new Error('cancelled');
      if (failed) throw new Error(`The game's code didn't compile (${failed.message}). The details are in ${path.basename(logFile)}.`);
      gameLog(`[build] compiled in ${Date.now() - c0} ms on ${jobs} cores`);
    }

    // 4. linking with the runtime: Sims2.exe
    S.status(null, 'Putting the game together', 0.94);
    fs.mkdirSync(runDir, { recursive: true });
    const rsp = path.join(objDir, 'link.rsp');
    const q = s => `"${String(s).replace(/\\/g, '/').replace(/"/g, '\\"')}"`;
    fs.writeFileSync(rsp, [...sources.map(n => q(path.join(objDir, n.replace(/\.cpp$/, '.o')))), q(`-L${path.join(T.rt, 'lib')}`), ...T.link.map(q), '-o', q(exePath + '.tmp')].join('\n'));
    await run(S, T.cxx, [`@${rsp}`], workDir);
    fs.rmSync(exePath, { force: true });
    fs.renameSync(exePath + '.tmp', exePath);
    writeJson(path.join(dataDir, 'build.json'), { key, at: new Date().toISOString(), ms: Date.now() - t0, llvmMingw: T.cc.llvmMingw, codeKey: T.info.codeKey });
    gameLog(`[build] done in ${Date.now() - t0} ms`);
    return { built: true, ms: Date.now() - t0 };
  }

  // ---- the saves on the bot
  async function token() { try { return (opts.token && await opts.token()) || ''; } catch { return ''; } }
  async function pullSaves(S) {
    const t = await token();
    if (!t) { S.cloud = 'no sign-in'; return; }
    let r;
    try { r = await fetch(`${server}/api/sims2/pcsave`, { headers: { Authorization: `Bearer ${t}` } }); } catch (err) { S.cloud = 'offline'; gameLog(`[saves] the bot can't be reached: ${err.message}`); return; }
    if (r.status === 404) { S.cloud = 'not on the bot'; gameLog('[saves] the bot has no PC saves route yet: kept on this PC'); return; }
    if (!r.ok) { S.cloud = `error ${r.status}`; gameLog(`[saves] the bot said ${r.status}`); return; }
    const remote = await r.json().catch(() => null);
    S.cloud = 'on';
    if (!remote || !remote.files || !remote.key) { gameLog('[saves] none on the bot yet'); return; }
    const local = readTree(savesDir());
    const localKey = treeKey(local);
    if (localKey === remote.key) { writeJson(savesFile, { key: remote.key, at: remote.at }); return; }
    const last = readJson(savesFile) || {};
    const localChanged = Object.keys(local).length && localKey !== last.key;
    // the bot's copy wins unless this PC has changes it never sent that are newer than the bot's
    if (localChanged && newestIn(savesDir()) > Number(remote.at || 0)) { gameLog('[saves] this PC\'s saves are newer than the bot\'s: kept, sent after the game'); return; }
    if (Object.keys(local).length) {
      const backup = path.join(dataDir, 'saves-backup', new Date().toISOString().replace(/[:.]/g, '-'));
      try { copyDir(savesDir(), backup); } catch { /* fine */ }
      const all = path.join(dataDir, 'saves-backup');
      try { const old = fs.readdirSync(all).sort(); for (const d of old.slice(0, Math.max(0, old.length - 5))) fs.rmSync(path.join(all, d), { recursive: true, force: true }); } catch { /* fine */ }
    }
    writeTree(savesDir(), remote.files);
    writeJson(savesFile, { key: remote.key, at: remote.at });
    gameLog(`[saves] took the bot's (${Object.keys(remote.files).length} files, from ${new Date(Number(remote.at)).toISOString()})`);
  }
  async function pushSaves(S, why) {
    if (S.cloud !== 'on') return false;
    let files;
    try { files = readTree(savesDir()); } catch (err) { gameLog(`[saves] ${err.message}`); return false; }
    const key = treeKey(files);
    const last = readJson(savesFile) || {};
    if (!Object.keys(files).length || key === last.key) return false;
    const t = await token();
    if (!t) return false;
    const at = Date.now();
    try {
      const body = zlib.gzipSync(Buffer.from(JSON.stringify({ at, key, files })));
      const r = await fetch(`${server}/api/sims2/pcsave`, { method: 'POST', headers: { Authorization: `Bearer ${t}`, 'Content-Type': 'application/gzip' }, body });
      if (!r.ok) { gameLog(`[saves] sending (${why}) failed: ${r.status}`); return false; }
      writeJson(savesFile, { key, at });
      gameLog(`[saves] sent to the bot (${why}): ${Object.keys(files).length} files, ${body.length} bytes`);
      return true;
    } catch (err) { gameLog(`[saves] sending (${why}) failed: ${err.message}`); return false; }
  }

  // ---- achievements: the library's own route, as the browser version's page uses it (the bot keeps them and the
  // library shows the pop-up from its next /api/live). Each once a session; a counted one each time.
  async function sendAch(S, body) {
    const t = await token();
    if (!t) return false;
    try {
      const r = await fetch(`${server}/api/ach/unlock`, { method: 'POST', headers: { Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (!r.ok) { gameLog(`[ach] ${body.id}: the bot said ${r.status}`); return false; }
      gameLog(`[ach] ${body.id}${body.goal ? ' +1' : ''}`);
      return true;
    } catch (err) { gameLog(`[ach] ${body.id}: ${err.message}`); return false; }
  }
  function watchAchievements(S) {
    const sent = new Set();
    const ach = createSims2Ach({
      give: id => { if (sent.has(id)) return; sent.add(id); sendAch(S, { type: 'unlock', id }).then(ok => { if (!ok) sent.delete(id); }); },
      count: (id, goal) => { sendAch(S, { type: 'add', id, by: 1, goal }); }
    });
    let savedAt = newestIn(savesDir()), ticks = 0, said = '';
    S.watch = setInterval(() => {
      ticks++;
      let text = '';
      try { text = fs.readFileSync(watchFile, 'utf8'); } catch { /* not yet */ }
      if (text) ach.line(text);
      if (ach.money !== said) { said = ach.money; if (said !== 'unknown') gameLog(`[ach] money ${said === 'ok' ? 'found' : 'not where the browser version has it: no money achievements this time'}`); }
      if (ticks % 60 === 0) ach.minute();
      if (ticks % 5 === 0) { const n = newestIn(savesDir()); if (n > savedAt) { savedAt = n; ach.saved(); } }
    }, opts.watchEvery || WATCH_EVERY);
    return ach;
  }

  // ---- a session: the window, the disc, the build, the game, the saves
  function launch() {
    if (session && !session.over) { session.front(); return { ok: true, already: true }; }
    session = createSession();
    session.go();
    return { ok: true };
  }

  function createSession() {
    const S = { over: false, kids: new Set(), cancelled: false, proc: null, cloud: '', view: {}, timer: null };
    let win = null;
    const state = (st, extra) => emit({ type: 'state', game: GAME, state: st, ...extra });
    S.status = (title, text, frac, more) => {
      if (title) S.view.title = title;
      S.view = { ...S.view, text, frac: frac === undefined ? null : frac, ...more };
      if (win) win.send(S.view);
      state('starting', { note: text });
    };
    S.front = () => { if (win) win.show(); };

    async function discPath(fromPick) {
      if (fromPick) {
        const p = await opts.pickDisc();
        if (!p) return null;
        readXbe(p, want);     // (says why when it isn't the right disc)
        const st = fs.statSync(p);
        writeJson(discFile, { path: p, size: st.size });
        return p;
      }
      const saved = readJson(discFile);
      if (saved && saved.path) {
        try { const st = fs.statSync(saved.path); if (st.isFile() && st.size === saved.size) return saved.path; } catch { /* moved */ }
      }
      const found = findDisc(opts.roms && opts.roms.folder, want);
      if (found) writeJson(discFile, { path: found, size: fs.statSync(found).size });
      return found;
    }

    S.go = async (fromPick) => {
      if (S.busy || S.proc || S.over) return;
      S.busy = true;
      try { await goOnce(fromPick); } finally { S.busy = false; }
    };
    async function goOnce(fromPick) {
      if (!win) {
        win = opts.openWindow({
          closed: () => { win = null; if (!S.proc) end('close'); },
          ask: (what) => {
            if (what === 'pick') S.go(true);
            else if (what === 'retry') S.go(false);
            else if (what === 'cancel') { if (S.proc) return; S.cancelled = true; for (const k of S.kids) { try { k.kill(); } catch { /* gone */ } } end('close'); }
            else if (what === 'logs') opts.openFolder && opts.openFolder(fs.existsSync(path.join(runDir, 'logs')) ? path.join(runDir, 'logs') : dataDir);
          }
        });
      }
      S.view = { title: 'The Sims 2', text: 'Starting…', frac: null };
      state('starting', { note: 'Opening The Sims 2…' });
      try {
        S.status('The Sims 2', 'Looking for your disc', null);
        let disc;
        try { disc = await discPath(fromPick); } catch (err) { S.status('Pick your disc', err.message, null, { pick: true, error: true }); return; }
        if (!disc) {
          S.status('Where\'s your disc?', `Put your The Sims 2 (original Xbox, USA) disc image (.iso) in the ROMs folder, or pick it. The app makes your own PC copy of the game from it, once (a few minutes).`, null, { pick: true });
          return;
        }
        S.view.disc = path.basename(disc);
        const b = await build(S, disc);
        if (S.over) return;
        if (b.built) S.status('The Sims 2', 'Your copy is ready', 1);
        S.status('The Sims 2', 'Getting your saves from the bot', 1);
        await pullSaves(S);
        if (S.over) return;
        start(disc);
      } catch (err) {
        if (S.over || err.message === 'cancelled') return;
        gameLog(`[error] ${err.stack || err.message}`);
        S.status('Something went wrong', err.message, null, { error: true, retry: true, pick: /disc/i.test(err.message) });
      }
    }

    function start(disc) {
      const env = { ...process.env, SIMS2_DISC: disc, SIMS2_QUIET: '1', SIMS2_WATCH: path.basename(watchFile) };   // (beside it: the game runs in runDir; a name, so no path in a code page)
      try { fs.rmSync(watchFile, { force: true }); } catch { /* fine */ }
      const c = opts.runtime ? opts.runtime(exePath) : { exe: exePath, args: [] };
      gameLog(`---- start ${new Date().toISOString()} (saves: ${S.cloud || 'this PC'})`);
      let p;
      try { p = spawn(c.exe, c.args || [], { cwd: runDir, env, stdio: 'ignore', windowsHide: false }); } catch (err) { S.status('The game didn\'t start', err.message, null, { error: true }); return; }
      S.proc = p;
      S.status('Playing The Sims 2', S.cloud === 'on' ? 'Your saves go to the bot when you quit.' : 'Your saves are kept on this PC.', null, { playing: true });
      state('running', { note: 'Playing on PC' });
      if (win) win.hide();
      S.timer = setInterval(() => { pushSaves(S, 'while playing'); }, SYNC_EVERY);
      watchAchievements(S);
      p.on('error', err => { gameLog(`[start] ${err.message}`); S.proc = null; S.status('The game didn\'t start', err.message, null, { error: true }); if (win) win.show(); });
      p.on('exit', async (code, sig) => {
        S.proc = null;
        clearInterval(S.timer); clearInterval(S.watch);
        gameLog(`---- the game ended (${code === null ? sig : code})`);
        S.code = code;
        if (code === 2) { if (win) win.show(); S.status('Where\'s your disc?', 'The game couldn\'t read your disc image. Pick it again.', null, { pick: true, error: true }); try { fs.rmSync(discFile); } catch { /* fine */ } return; }
        if (code !== 0 && code !== null) S.crashed = true;
        if (win) { win.show(); S.status('The Sims 2', S.cloud === 'on' ? 'Sending your saves to the bot' : 'Saved on this PC', 1, { playing: false }); }
        await pushSaves(S, 'game closed');
        end(S.crashed ? 'crash' : 'exit');
      });
    }

    function end(why) {
      if (S.over) return;
      S.over = true;
      clearInterval(S.timer); clearInterval(S.watch);
      gameLog(`[end] ${why}`);
      if (S.proc) { try { S.proc.kill(); } catch { /* gone */ } }
      if (win) { const w = win; win = null; try { w.close(); } catch { /* gone */ } }
      if (why === 'close') emit({ type: 'close', game: GAME });
      if (S.crashed) emit({ type: 'crash', game: GAME, message: `The game stopped (code ${S.code}). Its log is in ${path.join(runDir, 'logs')}.` });
      emit({ type: 'ended', game: GAME, code: S.code == null ? 0 : S.code, crashed: !!S.crashed });
    }
    // (the app quits: the saves go up first, then the game closes)
    S.stop = async () => { if (S.proc) { await pushSaves(S, 'app closing'); try { S.proc.kill(); } catch { /* gone */ } } end('stop'); };
    S.owns = sender => !!(win && win.owns(sender));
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
    upToDate,
    logFile,
    dirs: { work: workDir, obj: objDir, run: runDir }
  };
}

module.exports = { createSims2, readXbe, findDisc, readTree, writeTree, treeKey, filesKey, XBE_SHA1, GAME };
