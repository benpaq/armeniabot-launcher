'use strict';
// The game engines the PC ports run on (2026-12-11, benpaq: "can we reduce the size of the installer"): LÖVE, Ruffle,
// Quest 64's emulator, Animal Crossing's, Mario Kart 64's and KH's programs are no longer inside the installer.
// Each one is a zip on the public releases repo (tag engine-<name>-<version>, made by scripts/engines.js when it
// changes), and the app downloads it the first time a game that needs it is installed or started, into
// <userData>/engines/<name>/<version>/. src/engines.json (written at build time) says which version this app build
// was tested with: its url, size and sha256, so the download is checked like any other.
//
// Where an engine is found, first to last:
//   - the app runs from its source (npm start): the repo's own native/<src> folder, as before
//   - an older app layout that still has it in resources\native\<src>
//   - the downloaded copy for this build's version
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// name -> where it lives in the repo's native/ folder, which files of it go in the zip, the files it can't be without
// (scripts/engines.js leaves an engine out when one is missing), and the games that use it
const ENGINES = {
  love: { src: 'love', title: 'LÖVE', include: /^[^/]+\.(exe|dll)$|^license\.txt$/i, needs: ['love.exe'], games: ['crystal', 'creator', 'boundless', 'drop'] },
  ruffle: { src: 'ruffle', title: 'Ruffle', include: /^ruffle\.exe$|^LICENSE\.md$/, needs: ['ruffle.exe'], games: ['waddle'] },
  q64: { src: 'quest64', title: 'Quest 64\'s emulator', include: /^bin\/[^/]+\.dll$|^angle\/[^/]+\.dll$|^angle\/LICENSE$/i, needs: ['bin/q64host.dll', 'angle/libEGL.dll'], games: ['quest64'] },
  nook: { src: 'nook', title: 'Animal Crossing\'s program', include: /./, needs: ['nook-native.json'], games: ['nook'] },
  mk64: { src: 'mk64', title: 'Mario Kart 64\'s program', include: /./, needs: ['manifest.json'], games: ['mk64'] },
  // (Mario Kart: Double Dash!!: not a program but the game's source, which kart.js builds on the PC from the player's own
  // disc; a new version here makes the next start build again)
  kart: { src: 'kart', title: 'Mario Kart: Double Dash!!\'s source', include: /^(?!\.git\/)/, needs: ['CMakeLists.txt', 'armeniabot-port.json'], games: ['kart'] },
  kh: { src: 'kh/bin', title: 'KH 358/2 Days\'s program', include: /^[^/]+\.(exe|dll)$|^LICENSE[^/]*$|^THIRD_PARTY_NOTICES\.md$|^default_settings\.ini$/, needs: ['khdays-native.exe'], games: ['kh'] },
  // The Sims 2 (2026-12-14, sims2.js): the game is compiled on the player's PC from their disc, so it needs a C++
  // compiler (llvm-mingw for Windows, trimmed: native/sims2-src/build.sh) and the runtime + recompiler (built by
  // .github/workflows/sims2-native.yml from native/sims2-src). Neither holds anything of the game.
  mingw: { src: 'mingw', title: 'The compiler for The Sims 2', include: /./, needs: ['mingw.json', 'bin/clang.exe', 'bin/ld.lld.exe'], games: ['sims2'] },
  sims2: { src: 'sims2', title: 'The Sims 2\'s PC runtime', include: /./, needs: ['sims2-native.json', 'lib/libsims2rt.a', 'recomp/xbe_recomp.exe'], games: ['sims2'] }
};
// (2026-12-16, the Steam Deck build) what each engine is on Linux: its own files, or null where there is no Linux
// version (those games then play their WEB version in the Linux app). LÖVE is LÖVE 11.5's own Linux AppImage,
// unpacked (scripts/fetch-love.js); Ruffle its Linux build (scripts/fetch-ruffle.js); Quest 64's emulator built for
// Linux (native/quest64/src/build-linux.sh).
const LINUX = {
  love: { include: /^(AppRun|bin\/love|lib\/.+|share\/.+|license\.txt)$/, needs: ['AppRun', 'bin/love'] },
  ruffle: { include: /^ruffle$|^LICENSE\.md$/, needs: ['ruffle'] },
  q64: { include: /^bin\/[^/]+\.so$/, needs: ['bin/libq64host.so', 'bin/mupen64plus_next_libretro.so'] },
  nook: null, mk64: null, kart: null, kh: null, mingw: null, sims2: null
};
// an engine's files on this kind of computer ('win32' or 'linux'): { src, title, include, needs, games }, or null
function spec(name, platform = process.platform) {
  const e = ENGINES[name];
  if (!e) return null;
  if (platform !== 'linux') return e;
  const l = LINUX[name];
  return l ? { ...e, ...l } : null;
}
const VERSION = /^[a-f0-9]{12}$/;
const URL_OK = /^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1)[:/])/;

// the engines a game needs
function forGame(id) { return Object.keys(ENGINES).filter(n => ENGINES[n].games.includes(id)); }

// the manifest built into the app, cleaned: name -> { version, url, size, sha256 }
function cleanManifest(raw) {
  const out = {};
  const e = raw && typeof raw === 'object' ? raw.engines || raw : {};
  for (const [name, m] of Object.entries(e || {})) {
    if (!ENGINES[name] || !m || typeof m !== 'object') continue;
    if (!VERSION.test(String(m.version)) || !URL_OK.test(String(m.url || '')) || !(Number(m.size) > 0) || !/^[a-f0-9]{64}$/.test(String(m.sha256 || ''))) continue;
    out[name] = { version: String(m.version), url: String(m.url), size: Number(m.size), sha256: String(m.sha256) };
  }
  return out;
}

// a path inside an engine zip, made safe: no .., no drive letters, forward slashes
function safeRel(name) {
  const parts = String(name).replace(/\\/g, '/').split('/').filter(p => p && p !== '.');
  if (!parts.length || parts.some(p => p === '..' || /[:*?"<>|]/.test(p))) return null;
  return parts.join('/');
}

function unzip(zipPath, dest) {
  const yauzl = require('yauzl');
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true }, (err, zip) => {
      if (err) return reject(err);
      let n = 0;
      zip.on('error', reject);
      zip.on('end', () => resolve(n));
      zip.on('entry', entry => {
        const rel = safeRel(entry.fileName);
        if (!rel || /\/$/.test(entry.fileName)) { zip.readEntry(); return; }
        const full = path.join(dest, rel);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        zip.openReadStream(entry, (e2, rs) => {
          if (e2) return reject(e2);
          const ws = fs.createWriteStream(full);
          rs.on('error', reject);
          ws.on('error', reject);
          // (Linux: every file may be a program or a library; zips keep no modes, so they are all made runnable)
          ws.on('finish', () => { if (process.platform !== 'win32') { try { fs.chmodSync(full, 0o755); } catch { /* fine */ } } n++; zip.readEntry(); });
          rs.pipe(ws);
        });
      });
      zip.readEntry();
    });
  });
}

// app: Electron's app (isPackaged); repoNative: the repo's native/ folder (npm start); resources: resources\native
function createEngines({ dir, net, manifest, packaged, repoNative, resourcesNative, log = console, onChange = () => {} }) {
  const wanted = cleanManifest(manifest);
  const work = {};        // name -> { progress 0..1, error, promise }
  const done = name => path.join(dir, name, wanted[name] ? wanted[name].version : '-', '.complete');

  // the folder the engine is in, or '' when it isn't on this PC (yet)
  function where(name) {
    const e = ENGINES[name];
    if (!e) return '';
    if (!packaged) return path.join(repoNative, e.src);
    const old = path.join(resourcesNative, e.src);
    if (fs.existsSync(old) && fs.readdirSync(old).length) return old;
    if (wanted[name] && fs.existsSync(done(name))) return path.join(dir, name, wanted[name].version);
    return '';
  }
  // where it will be once downloaded (so callers can be handed a path before the download is done)
  function dirOf(name) {
    const w = where(name);
    if (w) return w;
    return wanted[name] ? path.join(dir, name, wanted[name].version) : path.join(resourcesNative, ENGINES[name] ? ENGINES[name].src : name);
  }
  const ready = name => !!where(name);
  // on this PC, or this build knows where to get it
  const possible = name => ready(name) || !!wanted[name];

  async function download(name, to) {
    const m = wanted[name];
    const r = await net.fetch(m.url);
    if (!r.ok || !r.body) throw new Error(`Download failed (${r.status})`);
    const hash = crypto.createHash('sha256');
    const out = fs.createWriteStream(to);
    let got = 0, last = 0;
    const reader = r.body.getReader();
    try {
      for (;;) {
        const { done: end, value } = await reader.read();
        if (end) break;
        hash.update(value);
        got += value.length;
        if (!out.write(value)) await new Promise(res => out.once('drain', res));
        const p = Math.min(0.95, (got / m.size) * 0.95);
        if (p - last >= 0.01) { last = p; work[name].progress = p; onChange(name); }
      }
    } finally {
      await new Promise(res => out.end(res));
    }
    if (got !== m.size) throw new Error('The download was not complete. Try again.');
    if (hash.digest('hex') !== m.sha256) throw new Error('The download was damaged. Try again.');
  }

  async function fetchOne(name) {
    const m = wanted[name];
    const root = path.join(dir, name);
    const dest = path.join(root, m.version);
    const tmp = path.join(root, `${m.version}.download`);
    fs.mkdirSync(root, { recursive: true });
    try {
      if (log.info) log.info('[engines] downloading', name, m.version, m.size, 'bytes');
      await download(name, tmp);
      fs.rmSync(dest, { recursive: true, force: true });
      await unzip(tmp, dest);
      fs.writeFileSync(path.join(dest, '.complete'), m.sha256);
      // older versions of this engine aren't needed by this build
      for (const v of fs.readdirSync(root)) if (v !== m.version) fs.rmSync(path.join(root, v), { recursive: true, force: true });
      delete work[name];
    } catch (err) {
      log.error('[engines]', name, err.message);
      work[name] = { progress: 0, error: err.message || 'Download failed' };
      fs.rmSync(dest, { recursive: true, force: true });
      throw err;
    } finally {
      fs.rmSync(tmp, { force: true });
      onChange(name);
    }
  }

  // make sure an engine is on this PC (one download at a time per engine; a second ask waits for the first)
  function ensure(name) {
    if (ready(name)) return Promise.resolve(dirOf(name));
    if (!wanted[name]) return Promise.reject(new Error(`This app has no ${ENGINES[name] ? ENGINES[name].title : name}.`));
    if (work[name] && work[name].promise) return work[name].promise;
    work[name] = { progress: 0, error: '' };
    onChange(name);
    const p = fetchOne(name).then(() => dirOf(name));
    work[name].promise = p;
    p.catch(() => {});
    return p;
  }
  // every engine a game needs
  async function ensureFor(id) { for (const n of forGame(id)) await ensure(n); }

  // the library's view of a game's engines: busy (downloading), progress 0..1, error
  function stateFor(id) {
    const names = forGame(id).filter(n => !ready(n));
    if (!names.length) return { busy: false, progress: 0, error: '' };
    const ws = names.map(n => work[n]).filter(Boolean);
    const err = ws.find(w => w.error);
    if (err) return { busy: false, progress: 0, error: err.error };
    const busy = ws.some(w => !w.error);
    return { busy, progress: busy ? ws.reduce((a, w) => a + (w.progress || 0), 0) / names.length : 0, error: '' };
  }

  return { where, dirOf, ready, possible, ensure, ensureFor, stateFor, forGame, manifest: () => wanted };
}

module.exports = { ENGINES, LINUX, spec, forGame, cleanManifest, createEngines, safeRel, unzip };
