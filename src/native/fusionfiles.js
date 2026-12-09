'use strict';
// Pokémon Infinite Fusion's files on this PC (app build 24, 2026-12-09).
//
// Infinite Fusion is a Windows game already: the free fan game (github.com/infinitefusion/infinitefusion-e18, by
// Chardub and team) ships its own engine (Game.exe, mkxp-z, with Ruby 3.1). The native port plays that real engine
// with the game's real files, so nothing of the game ships in the app. The bot's /pif/manifest.json says which
// version of the game everyone plays (a commit of that GitHub) and lists every file with its size (2.4 GB, about
// 28,600 files). The app downloads each file from the game's own GitHub at exactly that version (the bot gets its
// copy the same way), and the newer custom sprites the bot keeps (the manifest's "over") from the bot. A file that is
// already here with the right size isn't downloaded again, so a stopped download goes on where it stopped and a new
// game version only brings the files that changed.
//
// You can also point the app at your own Infinite Fusion folder (the same version): the files that match are copied
// from there instead of downloaded.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SOURCE = 'https://raw.githubusercontent.com/infinitefusion/infinitefusion-e18';
// the engine's own files beside the game's (not in the bot's manifest: the browser has its own engine); the git
// blob ids of the version the port was made with (any other version is still taken, by its size and GitHub's word)
const ENGINE = [
  { path: 'Game.exe', size: 18518103, blob: '53b2c5ef54dbcfa13e4c7d74d844dd6dc8b9a330' },
  { path: 'x64-msvcrt-ruby310.dll', size: 9267848, blob: '95d8bc31821cf1f44e4eb3bbb3869c157eae58e0' },
  { path: 'zlib1.dll', size: 120302, blob: '7e5b7d1d87815c2208093abfa812dbd5a2259c97' }
];
const PARALLEL = 8;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const gitBlob = buf => crypto.createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex');

// a path from the manifest, safe to put under the game folder ('Graphics/x.png' -> ok; '../x', 'C:/x' -> null)
function safeGamePath(rel) {
  rel = String(rel || '');
  if (!rel || rel.length > 400 || rel.includes('\\') || rel.includes('\0') || /^[/~]|^[A-Za-z]:/.test(rel)) return null;
  const parts = rel.split('/');
  if (parts.some(p => !p || p === '.' || p === '..' || /[<>:"|?*]/.test(p) || /[. ]$/.test(p) && p !== '.nomedia')) return null;
  return rel;
}

function sizeOf(full) {
  try { const st = fs.statSync(full); return st.isFile() ? st.size : -1; } catch { return -1; }
}

// the list to have: [{ path, size, url, from }] for the manifest's version
function wanted(manifest, base) {
  const commit = String(manifest && manifest.commit || '');
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error('The bot\'s Infinite Fusion manifest has no game version.');
  const files = manifest.files && typeof manifest.files === 'object' ? manifest.files : null;
  if (!files) throw new Error('The bot\'s Infinite Fusion manifest lists no files.');
  const over = manifest.over && typeof manifest.over === 'object' ? manifest.over : {};
  const out = [];
  const url = rel => `${SOURCE}/${commit}/${rel.split('/').map(encodeURIComponent).join('/')}`;
  for (const [rel0, size] of Object.entries(files)) {
    const rel = safeGamePath(rel0);
    if (!rel || !Number.isInteger(size) || size < 0) continue;
    if (over[rel0]) out.push({ path: rel, size, over: String(over[rel0]), url: `${base}files/${commit.slice(0, 12)}/${rel.split('/').map(encodeURIComponent).join('/')}?s=${encodeURIComponent(over[rel0])}` });
    else out.push({ path: rel, size, url: url(rel) });
  }
  for (const e of ENGINE) out.push({ path: e.path, size: e.size, blob: e.blob, url: url(e.path), engine: true });
  return { commit, list: out };
}

// what this PC's folder already has: game.json { commit, over: { path: token } } (a newer sprite's token: the size
// alone can't tell two versions of one sprite sheet apart)
function readState(dir) {
  try { const s = JSON.parse(fs.readFileSync(path.join(dir, 'armenia-files.json'), 'utf8')); return s && typeof s === 'object' ? s : {}; } catch { return {}; }
}
function writeState(dir, s) {
  try { fs.writeFileSync(path.join(dir, 'armenia-files.json.part'), JSON.stringify(s)); fs.renameSync(path.join(dir, 'armenia-files.json.part'), path.join(dir, 'armenia-files.json')); } catch { /* next time */ }
}

// the files still missing (or the wrong size, or an older custom sprite)
function missing(dir, list, state) {
  const over = (state && state.over) || {};
  return list.filter(f => sizeOf(path.join(dir, f.path)) !== f.size || (f.over && over[f.path] !== f.over));
}

async function downloadOne(fetch, f, to, { signal } = {}) {
  const r = await fetch(f.url, { signal, headers: { 'User-Agent': 'armeniabot-activities-app' } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length !== f.size) throw new Error(`got ${buf.length} bytes, not ${f.size}`);
  if (f.blob && gitBlob(buf) !== f.blob && f.engine && process.env.ARMENIABOT_FUSION_ANY_ENGINE !== '1') {
    // (the version this port was made with: anything else is a newer engine of the game's; GitHub's word is taken,
    // but say so in the log)
    f.note = `${f.path} is not the engine version this app was made with`;
  }
  fs.mkdirSync(path.dirname(to), { recursive: true });
  const tmp = `${to}.part`;
  fs.writeFileSync(tmp, buf);
  fs.renameSync(tmp, to);
  return buf.length;
}

// copy what matches from the player's own Infinite Fusion folder (same version: same size)
function copyFrom(folder, dir, todo, progress = () => {}) {
  let copied = 0, bytes = 0;
  const left = [];
  for (const f of todo) {
    if (f.over) { left.push(f); continue; }           // (the bot's newer sprites are never in a game folder)
    const src = path.join(folder, ...f.path.split('/'));
    if (sizeOf(src) !== f.size) { left.push(f); continue; }
    try {
      const to = path.join(dir, ...f.path.split('/'));
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(src, to + '.part');
      fs.renameSync(to + '.part', to);
      copied++; bytes += f.size;
      if (copied % 200 === 0) progress({ copied, bytes });
    } catch { left.push(f); }
  }
  progress({ copied, bytes });
  return { copied, bytes, left };
}

// does this folder look like an Infinite Fusion game folder?
function isGameFolder(folder) {
  return sizeOf(path.join(folder, 'Game.ini')) > 0 && fs.existsSync(path.join(folder, 'Data')) && fs.existsSync(path.join(folder, 'Graphics'));
}

// Get the game folder ready: everything the manifest lists, plus the engine. progress({ step, done, total, files,
// left }) while downloading. Gives { dir, commit, fetched, notes }.
async function prepareFusion({ manifest, base, fetch, dir, copyFolder = null, log = console, progress = () => {}, parallel = PARALLEL, freeSpace = null }) {
  const { commit, list } = wanted(manifest, base);
  fs.mkdirSync(dir, { recursive: true });
  const state = readState(dir);
  // the sprites the bot no longer has a newer copy of: back to the game's own (the file goes, so it downloads again)
  const mOver = manifest.over && typeof manifest.over === 'object' ? manifest.over : {};
  for (const p of Object.keys(state.over || {})) {
    if (mOver[p]) continue;
    const rel = safeGamePath(p);
    if (rel) { try { fs.unlinkSync(path.join(dir, ...rel.split('/'))); } catch { /* gone already */ } }
    delete state.over[p];
  }
  let todo = missing(dir, list, state);
  const total = list.reduce((a, f) => a + f.size, 0);
  const notes = [];
  if (copyFolder && todo.length) {
    progress({ step: 'copy', done: 0, total, files: 0, left: todo.length });
    const c = copyFrom(copyFolder, dir, todo, p => progress({ step: 'copy', done: p.bytes, total, files: p.copied, left: todo.length - p.copied }));
    if (c.copied) notes.push(`copied ${c.copied} files from ${copyFolder}`);
    todo = c.left;
  }
  const need = todo.reduce((a, f) => a + f.size, 0);
  if (todo.length && typeof freeSpace === 'function') {
    let free = null;
    try { free = await freeSpace(dir); } catch { free = null; }
    if (free !== null && free < need + 200 * 1024 * 1024) {
      throw new Error(`Infinite Fusion needs ${(need / 1e9).toFixed(1)} GB more on this PC's drive, and it has ${(free / 1e9).toFixed(1)} GB free.`);
    }
  }
  const have = total - need;
  let done = 0, files = 0, failed = [];
  const over = Object.assign({}, state.over || {});
  // (the newer sprites first: they're few; then the biggest files spread over the workers)
  const queue = todo.slice().sort((a, b) => (b.over ? 1 : 0) - (a.over ? 1 : 0) || b.size - a.size);
  let lastTell = 0;
  const tell = force => {
    const now = Date.now();
    if (!force && now - lastTell < 250) return;
    lastTell = now;
    progress({ step: 'download', done: have + done, total, files, left: todo.length - files });
  };
  async function worker() {
    for (;;) {
      const f = queue.shift();
      if (!f) return;
      const to = path.join(dir, ...f.path.split('/'));
      let ok = false;
      for (let attempt = 0; attempt < 5 && !ok; attempt++) {
        try { await downloadOne(fetch, f, to); ok = true; } catch (err) {
          if (attempt === 4) { failed.push(`${f.path}: ${err.message}`); break; }
          await sleep(600 * (attempt + 1));
        }
      }
      if (ok) {
        if (f.note) notes.push(f.note);
        if (f.over) over[f.path] = f.over;
        done += f.size; files++;
        if (files % 100 === 0) writeState(dir, { commit, over });
        tell(false);
      }
    }
  }
  if (todo.length) {
    log.info && log.info(`[fusion] ${todo.length} files to download (${(need / 1e6).toFixed(0)} MB)`);
    tell(true);
    await Promise.all(Array.from({ length: Math.min(parallel, todo.length) }, worker));
  }
  writeState(dir, { commit, over, at: Date.now() });
  if (todo.length) tell(true);
  if (failed.length) throw new Error(`${failed.length} game files couldn't be downloaded (${failed[0]}). Start the game again to try again.`);
  return { dir, commit, fetched: files, notes };
}

module.exports = { prepareFusion, wanted, missing, copyFrom, isGameFolder, safeGamePath, gitBlob, ENGINE, SOURCE };
