'use strict';
// Mario Kart: Double Dash!! as a native Windows game (2026-12-14; benpaq: "let's do both for #2").
//
// The game is Project Tandem (a static recompilation of the USA disc, MIT), the same source as the browser build the
// Mario Kart page plays (the build kit's), with one switch more: GCN_PAGE_HOST. The recompiler turns the player's own
// disc into C, so the game can't be handed out: like the build kit, this PC builds its own copy from its own disc, once,
// with a compiler the app downloads (LLVM-MinGW, CMake, Ninja, Python: official releases, each checked by its sha256).
// The source comes with the app as the "kart" engine (native/kart, engines.js). When a newer app brings newer source,
// the next start of Mario Kart builds again, and only what changed is compiled again (benpaq: "make this automatic
// when they open if there's been an update").
//
// Everything around the game stays the bot's own Mario Kart page (the lobby, the room, the custom tracks, the
// pictures, the saves on the bot), in a window of the app's (kart-preload.js). The game's online half (web.h: the
// room service, the race relay, starting over, the page's hooks) goes over a local line to that page, which does it
// with its own fetch and WebSocket, exactly as for mkdd.wasm (gcn-recomp/runtime/web/page_host.cpp, the page's
// native.js). So a PC and a browser race in the same rooms: the build has the browser build's online id
// (MKDD_COMPAT_ID, native/kart/armeniabot-port.json) and computes the same race.
//
//   - the line (MKDD_BRIDGE=<port>:<key>): [u32 length][u8 type][payload]; this file checks the key and carries the
//     rest to the page and back as it is ('S' 'O' 'W' 'X' 'G' 'L' from the game, 's' 'r' 'm' 'q' to it)
//   - the page's files for the game (avatars/<id>.rgba, custom-track.pack): the game's folder on this PC
//     (%APPDATA%\armeniabot Activities\native\kart\run, MKDD_PAGE_FILES; the game runs there, so saves\ is there too)
//   - the disc: the ROMs folder's Mario Kart: Double Dash!! (USA, GM4E01; .iso, .gcm or .ciso), or one picked; it
//     never goes anywhere
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');

const GAME = 'kart';
const DISC_ID = 'GM4E01';
const DISC_EXT = /\.(iso|gcm|ciso)$/i;
const OTHER_DISC = /\.(rvz|wia|gcz|wbfs|nkit|tgc|nfs)$/i;
const DISC_SIZE = 1459978240;   // a full plain GameCube disc

// The compiler and its tools: the same versions as the build kit (and Project Tandem's own Windows package). The app
// downloads each once into the build folder; a version change here downloads the new one.
const TOOLS = {
  python: {
    title: 'Python', version: '3.13.3',
    url: 'https://storage.googleapis.com/webassembly/emscripten-releases-builds/deps/python-3.13.3-0-win-amd64.zip',
    size: 29736374, sha256: '6fe7a540c6b8b185780467cf7495e884ee62316ec4abb19e1c735b8a77c62465', top: '', exe: 'python.exe'
  },
  llvm: {
    title: 'the compiler (LLVM-MinGW)', version: '20250528',
    url: 'https://github.com/mstorsjo/llvm-mingw/releases/download/20250528/llvm-mingw-20250528-ucrt-x86_64.zip',
    size: 152403389, sha256: 'cd7813524da5e5cc747d47fbb483a45d39cdf7e0d8e44a60d17d6dd819290359', top: 'llvm-mingw-20250528-ucrt-x86_64', exe: 'bin/x86_64-w64-mingw32-clang++.exe'
  },
  cmake: {
    title: 'CMake', version: '3.31.6',
    url: 'https://github.com/Kitware/CMake/releases/download/v3.31.6/cmake-3.31.6-windows-x86_64.zip',
    size: 46473549, sha256: 'd163cd3ab4959b0a53fa8988f2ddbd2e6c501658201e6a154386bad9dbe4f836', top: 'cmake-3.31.6-windows-x86_64', exe: 'bin/cmake.exe'
  },
  ninja: {
    title: 'Ninja', version: '1.12.1',
    url: 'https://github.com/ninja-build/ninja/releases/download/v1.12.1/ninja-win.zip',
    size: 275425, sha256: 'f550fec705b6d6ff58f2db3c374c2277a37691678d6aba463adcbb129108467a', top: '', exe: 'ninja.exe'
  }
};

// a disc image's first bytes: is it Mario Kart: Double Dash!! (USA)? (a .ciso keeps the disc's first block at 0x8000)
function readDiscHead(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const head = Buffer.alloc(0x8060);
    const n = fs.readSync(fd, head, 0, head.length, 0);
    let at = 0;
    if (n >= 8 && head.toString('latin1', 0, 4) === 'CISO') at = 0x8000;
    if (n < at + 0x60) return { ok: false, why: 'That file is too small to be a disc image.' };
    if (head.readUInt32BE(at + 0x1c) !== 0xc2339f3d) return { ok: false, why: 'That is not a GameCube disc image (.iso, .gcm or .ciso).' };
    const id = head.toString('latin1', at, at + 6);
    const title = head.toString('latin1', at + 0x20, at + 0x60).replace(/\0.*$/s, '').trim();
    if (id !== DISC_ID) return { ok: false, why: `That disc is ${id} ("${title}"). The game needs Mario Kart: Double Dash!! for North America (${DISC_ID}).` };
    return { ok: true, id, title, compressed: at > 0 };
  } catch (err) {
    return { ok: false, why: `That file can't be read (${err.code || err.message}).` };
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch { /* fine */ }
  }
}

// the ROMs folder's Mario Kart: Double Dash!! (the likeliest names first)
function findDisc(folder) {
  let names = [];
  try { names = fs.readdirSync(folder); } catch { return null; }
  const score = n => (/double\s*dash|mario\s*kart|mkdd|gm4e/i.test(n) ? 2 : 0) + (/usa|\(u\)|ntsc/i.test(n) ? 1 : 0);
  names = names.filter(n => DISC_EXT.test(n)).sort((a, b) => score(b) - score(a));
  for (const name of names) {
    const full = path.join(folder, name);
    let st;
    try { st = fs.statSync(full); } catch { continue; }
    if (!st.isFile() || st.size < 8 * 1024 * 1024) continue;
    const r = readDiscHead(full);
    if (r.ok) return { path: full, name, size: st.size, mtime: Math.floor(st.mtimeMs), title: r.title };
  }
  return null;
}

// a path inside the game's folder, made safe (no .., no drive letters)
function safeRel(name) {
  const parts = String(name || '').replace(/\\/g, '/').split('/').filter(p => p && p !== '.');
  if (!parts.length || parts.some(p => p === '..' || /[:*?"<>|]/.test(p))) return null;
  return parts.join('/');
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

// The game's environment: what the page set (the game's own settings only, never the PC's), and what this PC adds.
const GAME_VAR = /^(GCN|MKDD|SDL)_[A-Z0-9_]{1,60}$/;
const APP_VARS = new Set(['MKDD_BRIDGE', 'MKDD_PAGE_FILES', 'GCN_GAME_IMAGE', 'MKDD_MENU_ART', 'MKDD_MENU_KART_ASSET', 'GCN_DISC_OVERLAY']);
function gameEnv(base, vars, { bridge, runDir, disc, gameDir }) {
  const env = {};
  // the PC's own environment, without any game settings left over in it
  for (const [k, v] of Object.entries(base || {})) if (!GAME_VAR.test(k)) env[k] = v;
  for (const [k, v] of Object.entries(vars || {})) {
    if (!GAME_VAR.test(k) || APP_VARS.has(k)) continue;
    const s = String(v);
    if (s.length > 4096 || /[\0\r\n]/.test(s)) continue;
    env[k] = s;
  }
  env.MKDD_BRIDGE = bridge;
  env.MKDD_PAGE_FILES = runDir;
  env.GCN_GAME_IMAGE = disc;
  env.MKDD_MENU_ART = path.join(gameDir, 'assets', 'classic');
  env.MKDD_MENU_KART_ASSET = path.join(gameDir, 'assets', 'menu-kart.gctex');
  // a custom track's pack, which the page put in the game's folder
  if (vars && vars.GCN_DISC_OVERLAY) {
    const rel = safeRel(vars.GCN_DISC_OVERLAY);
    if (rel) env.GCN_DISC_OVERLAY = path.join(runDir, rel);
  }
  // a rollback race: the game goes back in time with its own stacks and the pages it wrote (Windows' write watch), as
  // Project Tandem's own rollback races do; the browser build does this its own way
  if (env.MKDD_WEB_ROLLBACK === '1') { env.GCN_OWNED_STACKS = '1'; env.GCN_WRITE_WATCH = '1'; }
  return env;
}

// Where the compiler works: no spaces in the path (compilers and CMake dislike them), and not under the app's own
// folder (an update replaces that). %LOCALAPPDATA%\armeniabot-kart, else C:\armeniabot-kart, as the build kit does.
function workDir(env = process.env) {
  if (env.ARMENIABOT_KART_WORK) return env.ARMENIABOT_KART_WORK;
  const local = env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, 'armeniabot-kart') : '';
  if (local && !/\s/.test(local) && /^[\x20-\x7e]+$/.test(local)) return local;
  return process.platform === 'win32' ? 'C:\\armeniabot-kart' : path.join(os.homedir(), 'armeniabot-kart');
}

// how many files the compiler builds at once: each can take 1-2 GB on the big generated files
function jobsFor(cpus = os.cpus().length, mem = os.totalmem()) {
  return Math.max(1, Math.min(16, cpus || 1, Math.floor(mem / (1.5 * 1024 * 1024 * 1024)) || 1));
}

// the files of a folder, relative, with forward slashes
function listFiles(dir, rel = '', out = []) {
  let entries = [];
  try { entries = fs.readdirSync(path.join(dir, rel), { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) listFiles(dir, r, out);
    else if (e.isFile()) out.push(r);
  }
  return out;
}
const fileHash = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

// The source into the build folder: only files that changed are written (the rest keep their times, so the compiler
// only redoes what changed), and files the new source doesn't have go.
function syncSource(from, to) {
  const want = new Set(listFiles(from));
  let copied = 0, removed = 0;
  for (const rel of want) {
    const a = path.join(from, rel), b = path.join(to, rel);
    let same = false;
    try { same = fs.statSync(a).size === fs.statSync(b).size && fileHash(a) === fileHash(b); } catch { /* new */ }
    if (same) continue;
    fs.mkdirSync(path.dirname(b), { recursive: true });
    fs.copyFileSync(a, b);
    copied++;
  }
  for (const rel of listFiles(to)) {
    if (!want.has(rel)) { try { fs.unlinkSync(path.join(to, rel)); removed++; } catch { /* in use */ } }
  }
  return { copied, removed, total: want.size };
}

// the compile's progress: Ninja's "[12/361] Building CXX object ..."
function ninjaProgress(line) {
  const m = /^\[(\d+)\/(\d+)\]/.exec(String(line));
  return m ? { done: +m[1], total: +m[2] } : null;
}

function createKart(opts) {
  const { dataDir, emit = () => {}, log = console } = opts;
  const fetch = opts.fetch || globalThis.fetch;
  const work = opts.workDir || workDir();
  const toolsDir = path.join(work, 'tools');
  const srcDir = path.join(work, 'source');
  const buildDir = path.join(work, 'build');
  const gameRoot = path.join(dataDir, 'game');
  const runDir = path.join(dataDir, 'run');
  const discFile = path.join(dataDir, 'disc.json');
  const builtFile = path.join(gameRoot, 'built.json');
  const logFile = path.join(dataDir, 'kart-native.log');
  const buildLog = path.join(dataDir, 'kart-build.log');
  let session = null;
  let building = null;   // { promise, state: { step, text, frac }, proc, cancelled }
  const hashed = {};     // (the source's version when run from the repo: its hash, once)

  function gameLog(line, file = logFile) {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      if (fs.existsSync(file) && fs.statSync(file).size > 4 * 1024 * 1024) fs.renameSync(file, file + '.old');
      fs.appendFileSync(file, `${new Date().toISOString().slice(11, 23)} ${line}\n`);
    } catch { /* fine */ }
  }

  // ---- the source (the "kart" engine): its folder and its version -------------------------------------------------
  function source() {
    const dir = opts.sourceDir && opts.sourceDir();
    if (!dir || !fs.existsSync(path.join(dir, 'CMakeLists.txt'))) return null;
    let port = {};
    try { port = JSON.parse(fs.readFileSync(path.join(dir, 'armeniabot-port.json'), 'utf8')); } catch { /* none */ }
    const compat = String(port.compat || '');
    if (!/^[0-9a-f]{16}$/.test(compat)) return null;
    // the source's version: the engine's (its folder name), or, run from the repo, the hash of what's in it
    let version = opts.sourceVersion ? opts.sourceVersion() : '';
    if (!version) {
      if (!hashed[dir]) {
        const h = crypto.createHash('sha256');
        for (const rel of listFiles(dir).sort()) { h.update(rel + '\0'); h.update(fs.readFileSync(path.join(dir, rel))); }
        hashed[dir] = h.digest('hex').slice(0, 12);
      }
      version = hashed[dir];
    }
    return { dir, compat, version, port };
  }

  // ---- the disc -------------------------------------------------------------------------------------------------
  function keepDisc(full) {
    const st = fs.statSync(full);
    const r = readDiscHead(full);
    if (!r.ok) return r;
    const d = { path: path.resolve(full), name: path.basename(full), size: st.size, mtime: Math.floor(st.mtimeMs), title: r.title };
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(discFile, JSON.stringify(d));
    gameLog(`[disc] ${d.path} (${d.size} bytes)`);
    return { ok: true, disc: d };
  }
  // the disc this PC plays: the one picked before (if it's still there), else the ROMs folder's
  function disc() {
    try {
      const d = JSON.parse(fs.readFileSync(discFile, 'utf8'));
      const st = fs.statSync(d.path);
      if (st.isFile() && st.size === d.size) return { ...d, mtime: Math.floor(st.mtimeMs) };
    } catch { /* none, or gone */ }
    const found = opts.roms && findDisc(opts.roms.folder);
    if (found) { const r = keepDisc(found.path); if (r.ok) return r.disc; }
    return null;
  }
  async function pickDisc() {
    const file = opts.pickDisc ? await opts.pickDisc() : null;
    if (!file) return { ok: false, cancelled: true };
    if (OTHER_DISC.test(file)) return { ok: false, why: 'That kind of disc image isn\'t supported: use a plain .iso (Dolphin: right-click the game > Convert File > ISO).' };
    const r = keepDisc(file);
    if (!r.ok) gameLog(`[disc] ${file}: ${r.why}`);
    return r.ok ? { ok: true, disc: discInfo(r.disc) } : r;
  }
  const discInfo = d => (d ? { id: DISC_ID, name: d.name, size: d.size, title: d.title || '' } : null);

  // ---- what's built ---------------------------------------------------------------------------------------------
  function built() {
    try {
      const b = JSON.parse(fs.readFileSync(builtFile, 'utf8'));
      if (b && b.exe && fs.existsSync(path.join(gameRoot, b.exe))) return b;
    } catch { /* not built */ }
    return null;
  }
  // what the page shows: the copy (built, and is it the newest), the disc, a build going on
  function status() {
    const src = source();
    const b = built();
    const d = disc();
    const why = !src ? 'This app has no Mario Kart source yet.' : !d ? 'disc' : !b ? 'new' : b.version !== src.version ? 'update' : b.disc !== `${d.size}:${d.name}` ? 'disc-changed' : '';
    return {
      platform: process.platform,
      build: b ? { at: b.at, compat: b.compat, version: b.version, minutes: b.minutes || 0 } : null,
      disc: discInfo(d),
      compat: b ? b.compat : src ? src.compat : '',
      needs: why,                       // '' = ready to play; 'new' / 'update' / 'disc-changed' = build now; 'disc' = no disc
      building: building ? building.state : null,
      log: buildLog
    };
  }

  // ---- the tools: downloaded once (checked by sha256), unpacked into tools\<name>-<version> -----------------------
  async function download(url, to, size, sha256, onBytes) {
    const r = await fetch(url);
    if (!r.ok || !r.body) throw new Error(`Downloading ${path.basename(url)} failed (${r.status}).`);
    const hash = crypto.createHash('sha256');
    const out = fs.createWriteStream(to);
    let got = 0;
    const reader = r.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (building && building.cancelled) throw new Error('cancelled');
        hash.update(value);
        got += value.length;
        if (!out.write(value)) await new Promise(res => out.once('drain', res));
        onBytes(got);
      }
    } finally {
      await new Promise(res => out.end(res));
    }
    if (got !== size || hash.digest('hex') !== sha256) throw new Error(`${path.basename(url)} came down damaged. Try again.`);
  }
  const toolDir = name => path.join(toolsDir, `${name}-${TOOLS[name].version}`);
  async function tools(progress) {
    const names = Object.keys(TOOLS);
    const missing = names.filter(n => !fs.existsSync(path.join(toolDir(n), '.complete')));
    const total = missing.reduce((a, n) => a + TOOLS[n].size, 0);
    let before = 0;
    for (const name of missing) {
      const t = TOOLS[name];
      const zip = path.join(toolsDir, `${name}.zip.part`);
      const tmp = path.join(toolsDir, `${name}.unpacking`);
      fs.mkdirSync(toolsDir, { recursive: true });
      gameLog(`[tools] downloading ${t.url}`, buildLog);
      await download(t.url, zip, t.size, t.sha256, got => progress(`Downloading ${t.title}… ${Math.round((before + got) / 1048576)} / ${Math.round(total / 1048576)} MB`, (before + got) / total));
      before += t.size;
      progress(`Unpacking ${t.title}…`, before / total);
      fs.rmSync(tmp, { recursive: true, force: true });
      await opts.unzip(zip, tmp);
      const inner = t.top ? path.join(tmp, t.top) : tmp;
      if (!fs.existsSync(path.join(inner, t.exe))) throw new Error(`${t.title} came down without ${t.exe}.`);
      fs.rmSync(toolDir(name), { recursive: true, force: true });
      fs.renameSync(inner, toolDir(name));
      fs.rmSync(tmp, { recursive: true, force: true });
      fs.rmSync(zip, { force: true });
      fs.writeFileSync(path.join(toolDir(name), '.complete'), t.sha256);
    }
    // older versions go
    try {
      const keep = new Set(names.map(n => path.basename(toolDir(n))));
      for (const e of fs.readdirSync(toolsDir)) if (!keep.has(e) && !/\.part$/.test(e)) fs.rmSync(path.join(toolsDir, e), { recursive: true, force: true });
    } catch { /* fine */ }
    return {
      python: path.join(toolDir('python'), TOOLS.python.exe),
      llvm: path.join(toolDir('llvm'), 'bin'),
      cmake: path.join(toolDir('cmake'), TOOLS.cmake.exe),
      ninja: path.join(toolDir('ninja'), TOOLS.ninja.exe)
    };
  }

  // a tool run, its output into the build log (and each line to onLine)
  function run(exe, args, { env, onLine }) {
    return new Promise((resolve, reject) => {
      gameLog(`> ${path.basename(exe)} ${args.join(' ')}`, buildLog);
      const p = spawn(exe, args, { cwd: work, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      if (building) building.proc = p;
      let rest = '', tail = [];
      const take = d => {
        rest += String(d);
        let i;
        while ((i = rest.search(/\r?\n/)) >= 0) {
          const l = rest.slice(0, i);
          rest = rest.slice(rest[i] === '\r' ? i + 2 : i + 1);
          gameLog(l, buildLog);
          tail.push(l); if (tail.length > 40) tail.shift();
          if (onLine) onLine(l);
        }
      };
      p.stdout.on('data', take);
      p.stderr.on('data', take);
      p.on('error', reject);
      p.on('close', code => {
        if (building) building.proc = null;
        if (code === 0) resolve();
        else {
          const err = new Error(building && building.cancelled ? 'cancelled' : `${path.basename(exe)} failed (exit ${code}).`);
          err.tail = tail.filter(l => /error|fatal|failed/i.test(l)).slice(-6).join('\n') || tail.slice(-6).join('\n');
          reject(err);
        }
      });
    });
  }

  // ---- the build ------------------------------------------------------------------------------------------------
  // steps (share of the bar): tools 0-15, source 15-17, configure (the recompiler reads the disc) 17-30, compile 30-99
  function build({ fakeGen = opts.fakeGen } = {}) {
    if (building) return building.promise;
    const state = { step: 'tools', text: 'Getting ready…', frac: 0, error: '' };
    building = { state, proc: null, cancelled: false, promise: null };
    const say = (step, text, frac) => {
      Object.assign(state, { step, text, frac: Math.max(0, Math.min(1, frac)) });
      if (session) session.tell('build', state);
    };
    const began = Date.now();
    building.promise = (async () => {
      const src = source();
      if (!src) throw new Error('This app has no Mario Kart source yet.');
      const d = disc() || (fakeGen ? { path: '', size: 0, name: 'stand-in' } : null);
      if (!d) throw new Error('Put your Mario Kart: Double Dash!! (USA) disc image in the ROMs folder, or pick it.');
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(buildLog, `build ${new Date().toISOString()} source ${src.version} compat ${src.compat}\n`);
      const t = opts.tools ? opts.tools() : await tools((text, f) => say('tools', text, 0.15 * f));
      say('source', 'Copying the game\'s source…', 0.15);
      const s = syncSource(src.dir, srcDir);
      gameLog(`[source] ${s.copied} files changed, ${s.removed} gone, ${s.total} in all`, buildLog);
      // the compiler's environment: its own tools only (like Project Tandem's own setup: nothing of a Visual Studio
      // install or the PC's PATH can change the build)
      const env = {};
      for (const [k, v] of Object.entries(process.env)) {
        if (/^(INCLUDE|LIB|LIBPATH|CL|_CL_|CFLAGS|CXXFLAGS|LDFLAGS|CPATH|C_INCLUDE_PATH|CPLUS_INCLUDE_PATH|VCINSTALLDIR|VSINSTALLDIR|WindowsSdkDir|WindowsSDKVersion|VCToolsInstallDir|UniversalCRTSdkDir|UCRTVersion|PATH|Path|PYTHONHOME|PYTHONPATH)$/i.test(k)) continue;
        env[k] = v;
      }
      const sys = process.env.SystemRoot || 'C:\\Windows';
      env.PATH = process.platform === 'win32' ? [t.llvm, path.join(sys, 'System32'), sys].join(';') : [t.llvm, '/usr/bin', '/bin'].join(':');
      const exe = process.platform === 'win32' ? '.exe' : '';
      const args = ['-S', srcDir, '-B', buildDir, '-G', 'Ninja', '-DCMAKE_BUILD_TYPE=Release',
        `-DCMAKE_MAKE_PROGRAM=${t.ninja}`,
        `-DCMAKE_C_COMPILER=${path.join(t.llvm, (opts.cc || 'x86_64-w64-mingw32-clang') + exe)}`,
        `-DCMAKE_CXX_COMPILER=${path.join(t.llvm, (opts.cxx || 'x86_64-w64-mingw32-clang++') + exe)}`,
        ...(opts.toolchainArgs || ['-DCMAKE_EXE_LINKER_FLAGS=-static']),
        `-DPython3_EXECUTABLE=${t.python}`,
        fakeGen ? `-DGCN_FAKE_GEN=${fakeGen}` : `-DGAME_ISO=${d.path}`, ...(fakeGen ? [] : ['-DGCN_FAKE_GEN=']),
        '-DGCN_OPENXR=OFF', '-DMKDD_EOS=OFF', '-DGCN_INPUT_TESTS=OFF', '-DGCN_NET_TESTS=OFF', '-DMKDD_ONLINE_TESTS=OFF',
        '-DGCN_PAGE_HOST=ON', `-DMKDD_COMPAT_ID=${src.compat}`];
      say('configure', fakeGen ? 'Setting up the build…' : 'Reading your disc and turning the game into C (a few minutes the first time)…', 0.17);
      await run(t.cmake, args, { env });
      say('compile', 'Compiling…', 0.3);
      let first = -1;
      await run(t.cmake, ['--build', buildDir, '--target', 'mkdd', '--parallel', String(opts.jobs || jobsFor())], {
        env,
        onLine: l => {
          const p = ninjaProgress(l);
          if (!p) return;
          if (first < 0) first = p.done - 1;   // (what's left to do this time)
          const f = p.total - first > 0 ? (p.done - first) / (p.total - first) : 1;
          say('compile', `Compiling… ${p.done} / ${p.total}`, 0.3 + 0.69 * f);
        }
      });
      // the finished game, with its menu art, into the app's own folder (so a build that fails later never takes away
      // the one that works)
      say('finish', 'Almost there…', 0.99);
      const out = path.join(buildDir, 'mkdd' + (process.platform === 'win32' ? '.exe' : ''));
      if (!fs.existsSync(out)) throw new Error('The build finished but the game is missing.');
      const dest = path.join(gameRoot, src.version);
      fs.rmSync(dest + '.new', { recursive: true, force: true });
      fs.mkdirSync(path.join(dest + '.new', 'assets'), { recursive: true });
      fs.copyFileSync(out, path.join(dest + '.new', path.basename(out)));
      fs.cpSync(path.join(srcDir, 'distribution', 'assets'), path.join(dest + '.new', 'assets'), { recursive: true });
      fs.rmSync(dest, { recursive: true, force: true });
      fs.renameSync(dest + '.new', dest);
      const minutes = Math.round((Date.now() - began) / 60000);
      const b = { version: src.version, compat: src.compat, exe: path.join(src.version, path.basename(out)), disc: `${d.size}:${d.name}`, at: Date.now(), minutes, fake: !!fakeGen };
      fs.writeFileSync(builtFile, JSON.stringify(b));
      // older copies go (not the one just made)
      try { for (const e of fs.readdirSync(gameRoot)) if (e !== src.version && e !== 'built.json') fs.rmSync(path.join(gameRoot, e), { recursive: true, force: true }); } catch { /* in use: next time */ }
      gameLog(`[build] done in ${minutes} min: ${b.exe}`, buildLog);
      gameLog(`[build] done in ${minutes} min (${src.version})`);
      return b;
    })();
    building.promise.then(
      () => { building = null; if (session) session.tell('build', { step: 'done', text: 'Your PC copy is ready.', frac: 1, error: '' }); },
      err => {
        const cancelled = building && building.cancelled;
        building = null;
        gameLog(`[build] ${cancelled ? 'cancelled' : 'failed'}: ${err.message}${err.tail ? '\n' + err.tail : ''}`);
        gameLog(`[build] ${cancelled ? 'cancelled' : 'failed'}: ${err.message}`, buildLog);
        if (session) session.tell('build', { step: 'failed', text: cancelled ? 'Stopped.' : err.message, frac: 0, error: err.tail || err.message });
      });
    return building.promise;
  }
  function cancelBuild() {
    if (!building) return;
    building.cancelled = true;
    const p = building.proc;
    if (!p || p.exitCode !== null) return;
    // the whole tree (Ninja's compilers too)
    if (process.platform === 'win32') execFile('taskkill', ['/pid', String(p.pid), '/T', '/F'], () => {});
    else try { p.kill(); } catch { /* gone */ }
  }

  // ---- a session: the page window and the game it starts -------------------------------------------------------
  function launch({ ticket }) {
    if (session && !session.over) { session.front(); return { ok: true, already: true }; }
    const token = String(ticket || '');
    if (token.length > 4096) throw new Error('That sign-in is too long.');
    session = createSession({ token });
    session.open();
    return { ok: true };
  }

  function createSession({ token }) {
    const S = { over: false, proc: null, srv: null, conn: null, quitting: null, relaunching: false };
    let page = null;
    const toPage = (ch, ...a) => { if (page && !page.isDestroyed()) page.send(ch, ...a); };
    const state = (st, extra) => emit({ type: 'state', game: GAME, state: st, ...extra });
    const key = crypto.randomBytes(16).toString('hex');
    S.tell = (what, ...a) => toPage('kart:said', what, ...a);

    // the page's files for the game: <run>/<name>
    function fsOp(op, p, data) {
      const rel = safeRel(p);
      if (!rel) return { error: 'EACCES' };
      const full = path.join(runDir, rel);
      try {
        if (op === 'read') return { value: new Uint8Array(fs.readFileSync(full)) };
        if (op === 'stat') { const st = fs.statSync(full); return { value: { size: st.size, mtime: Math.floor(st.mtimeMs) } }; }
        if (op === 'write') {
          fs.mkdirSync(path.dirname(full), { recursive: true });
          fs.writeFileSync(full + '.part', Buffer.from(data || []));
          fs.renameSync(full + '.part', full);
          return { value: true };
        }
        if (op === 'unlink') { fs.unlinkSync(full); return { value: true }; }
      } catch (err) {
        return { error: err && err.code === 'ENOENT' ? 'ENOENT' : 'EIO' };
      }
      return { error: 'EINVAL' };
    }

    S.open = () => {
      page = opts.openPage(`${opts.server}/kart/?native=1`, { closed: () => { if (!S.over) end('page'); } });
      state('running');
      gameLog(`---- open ${new Date().toISOString()}`);
    };
    S.owns = sender => !!(page && !page.isDestroyed() && page.owns(sender));
    S.ipc = (ch, ...a) => {
      switch (ch) {
        case 'info': return { token, ...status() };
        case 'status': return status();
        case 'fs': return fsOp(...a);
        case 'pickDisc': return pickDisc();
        case 'build': build().catch(() => { /* told to the page */ }); return status();
        case 'cancel': cancelBuild(); return null;
        case 'start': return startGame(a[0] || {});
        case 'toGame': { const [t, bytes] = a; if (S.conn && /^[srmq]$/.test(String(t))) S.conn.write(msg(String(t), bytes ? Buffer.from(bytes) : null)); return null; }
        case 'stop': stopGame('page'); return null;
        case 'show': showPage(); return null;
        case 'openLog': if (opts.openPath) opts.openPath(a[0] === 'build' ? buildLog : logFile); return null;
        case 'page-gone': stopGame('page'); return null;
        case 'close': end('close'); return null;
        default: return null;
      }
    };

    // ---- the game
    async function startGame(vars) {
      stopGame('again');
      if (S.quitting) await S.quitting;
      if (S.over) return { error: 'closed' };
      S.stopping = false;
      const b = built();
      const d = disc();
      if (!b || !d) return { error: 'Your PC copy isn\'t built yet.' };
      if (!S.srv) await listen();
      fs.mkdirSync(runDir, { recursive: true });
      const gameDir = path.join(gameRoot, path.dirname(b.exe));
      const env = gameEnv(process.env, vars, { bridge: `${S.srv.address().port}:${key}`, runDir, disc: d.path, gameDir });
      const exe = opts.runner ? opts.runner(path.join(gameRoot, b.exe)) : { exe: path.join(gameRoot, b.exe), args: [] };
      gameLog(`---- start ${vars.MKDD_NET_ROOM_ID ? 'race ' + vars.MKDD_NET_ROOM_ID + (env.MKDD_WEB_ROLLBACK ? ' (rollback)' : ' (lockstep)') : vars.MKDD_ONLINE_MENU ? 'online menus' : 'alone'}`);
      const proc = spawn(exe.exe, [...(exe.args || []), '--no-input-log', ...(opts.gameArgs || [])], { cwd: runDir, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false });
      S.proc = proc;
      S.relaunching = false;
      let last = '', same = 0;
      const out = dd => String(dd).split(/\r?\n/).filter(Boolean).forEach(l => {
        if (l === last) { same++; return; }
        if (same) { gameLog(`[out] (the line above ${same} more times)`); same = 0; }
        last = l;
        gameLog(`[out] ${l}`);
        toPage('kart:said', 'print', l.slice(0, 500));
      });
      proc.stdout.on('data', out);
      proc.stderr.on('data', out);
      proc.on('error', err => { gameLog(`[start] ${err.message}`); if (S.proc === proc) { S.proc = null; toPage('kart:said', 'ended', 'crash', err.message); showPage(); } });
      proc.on('exit', (code, sig) => {
        gameLog(`---- the game ended (${code === null ? sig : code})`);
        if (S.proc !== proc) return;
        S.proc = null;
        S.conn = null;
        // starting over (into a race, back to the room): the page starts the next one, its window stays where it is
        if (S.relaunching) { S.relaunching = false; S.stopping = false; toPage('kart:said', 'ended', 'relaunch'); return; }
        const how = S.stopping ? 'stopped' : code === 0 ? 'closed' : 'crash';
        S.stopping = false;
        if (how === 'crash') emit({ type: 'crash', game: GAME, message: `Mario Kart stopped (${code === null ? sig : code}).` });
        toPage('kart:said', 'ended', how, code);
        showPage();
      });
      return { ok: true };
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
              gameLog('[line] the game is in');
              toPage('kart:said', 'connected');
              // the game's own window is the one to look at now (the page comes back when it ends)
              if (page && !page.isDestroyed()) page.hide();
              return;
            }
            if (sock !== S.conn) return;
            if (t === 'L') S.relaunching = true;
            if ('SOWXGL'.includes(t)) toPage('kart:game', t, new Uint8Array(body));
          });
          sock.on('data', chunk => { try { onData(chunk); } catch (err) { if (log.warn) log.warn('[kart] line:', err.message); sock.destroy(); } });
          sock.on('error', () => {});
          sock.on('close', () => { if (S.conn === sock) S.conn = null; });
        });
        S.srv.on('error', reject);
        S.srv.listen(0, '127.0.0.1', resolve);
      });
    }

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
    stop: () => { if (session && !session.over) session.stop(); cancelBuild(); },
    owns: sender => !!(session && !session.over && session.owns(sender)),
    ipc: (ch, ...a) => (session && !session.over ? session.ipc(ch, ...a) : null),
    // (for tests: a build without a page)
    build, status, cancelBuild,
    logFile
  };
}

module.exports = { createKart, readDiscHead, findDisc, gameEnv, workDir, jobsFor, syncSource, ninjaProgress, msg, lineReader, safeRel, TOOLS, DISC_ID };
