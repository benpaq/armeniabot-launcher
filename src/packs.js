'use strict';
// Games on this PC: which games are ready in the app, and the ones the player installed.
//
// The list of games ready in the app is packs.json in the public releases repo (fetched when the app opens, so a
// game can be switched on or updated without a new app build); src/ported.json is the copy built into the app, for
// when GitHub can't be reached. Each entry:
//   "daily":  { "builtin": true }                       nothing to download: the library itself runs it, always there
//   "rogue":  { "builtin": true, "online": true }       nothing to download either, but the player adds it (INSTALL) or
//               takes it off (Uninstall) themselves; it plays straight from the bot. ("builtin" too, so app builds from
//               before "online" existed still show it as playable.)
//   "kart":   { "version": 3, "prefix": "/kart/", "url": "https://.../kart-pack-3.zip", "size": 123, "sha256": "...",
//               "title": "Mario Kart Double Dash", "rom": true }
// A pack is a zip of the game's page folder, the same files the bot serves under `prefix` (never a ROM). Installing
// downloads it (checked against size + sha256) into <userData>/games/<id>/<version>/; from then on the window gets that
// game's files from the PC instead of the bot (see serve() in main.js), except its .html pages, which always come
// from the bot so they stay current. Uninstalling deletes the folder. Saves are on the bot either way.
// A game the app has a native port of (native/host.js: Procedural Crystal, 2026-12-06) says native: true in its state,
// and the library starts that instead of the web page; "native": false on its packs.json entry switches the port off
// for everyone (the browser version plays again) without a new app build.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ID = /^[a-z0-9][a-z0-9-]{0,15}$/;

function cleanCatalog(raw) {
  const out = {};
  const games = raw && typeof raw === 'object' ? raw.games || {} : {};
  for (const [id, g] of Object.entries(games)) {
    if (!ID.test(id) || !g || typeof g !== 'object') continue;
    if (g.online) { out[id] = { id, online: true, title: String(g.title || ''), rom: !!g.rom, nativeOff: g.native === false }; continue; }
    if (g.builtin) { out[id] = { id, builtin: true, title: String(g.title || ''), nativeOff: g.native === false }; continue; }
    const version = Number(g.version);
    const prefix = String(g.prefix || '');
    if (!Number.isInteger(version) || version < 1 || !/^\/[a-z0-9][a-z0-9_-]*\/$/i.test(prefix)) continue;
    if (!/^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1)[:/])/.test(String(g.url || '')) || !(Number(g.size) > 0) || !/^[a-f0-9]{64}$/.test(String(g.sha256 || ''))) continue;
    out[id] = { id, version, prefix, url: String(g.url), size: Number(g.size), sha256: String(g.sha256), title: String(g.title || ''), rom: !!g.rom };
  }
  return out;
}

// a path inside a pack, made safe: no .., no drive letters, forward slashes
function safeRel(name) {
  const parts = String(name).replace(/\\/g, '/').split('/').filter(p => p && p !== '.');
  if (!parts.length || parts.some(p => p === '..' || /[:*?"<>|]/.test(p))) return null;
  return parts.join('/');
}

// (2026-12-11) prepare(id): download the engine a native port needs (native/engines.js), started by INSTALL;
// engine(id): how that download is going { busy, progress, error }, shown on the game like a pack's install
function createPacks({ dir, net, bundled, catalogUrl, log = console, onChange = () => {}, native = () => false, nativeNote = () => '', prepare = null, engine = () => null }) {
  const root = path.join(dir, 'games');
  const statePath = path.join(root, 'installed.json');
  fs.mkdirSync(root, { recursive: true });
  let catalog = cleanCatalog(bundled);
  let installed = {};
  try { installed = JSON.parse(fs.readFileSync(statePath, 'utf8')) || {}; } catch { installed = {}; }
  const work = {};        // id -> { progress 0..1, error }

  // the last catalog fetched, so a later start without internet still knows it
  const cachePath = path.join(root, 'packs-cache.json');
  try { const c = cleanCatalog(JSON.parse(fs.readFileSync(cachePath, 'utf8'))); if (Object.keys(c).length) catalog = { ...catalog, ...c }; } catch { /* none yet */ }

  function saveInstalled() {
    fs.writeFileSync(statePath + '.tmp', JSON.stringify(installed, null, 1));
    fs.renameSync(statePath + '.tmp', statePath);
  }

  async function refresh() {
    if (!catalogUrl) return catalog;
    try {
      const r = await net.fetch(`${catalogUrl}?t=${Date.now()}`, { headers: { 'Cache-Control': 'no-cache' } });
      if (!r.ok) throw new Error(`packs.json: ${r.status}`);
      const raw = await r.json();
      const next = cleanCatalog(raw);
      catalog = { ...cleanCatalog(bundled), ...next };
      fs.writeFileSync(cachePath, JSON.stringify(raw));
      onChange();
    } catch (err) { log.error('[packs]', err.message); }
    return catalog;
  }

  const isNative = (id, g) => { try { return !!native(id, g); } catch { return false; } };
  // (a port's own words for the library's PORT line, when "its own Windows program, not a browser" isn't right: PokéRogue)
  const withNote = (id, s) => { if (s.native) { let n = ''; try { n = String(nativeNote(id) || ''); } catch { /* none */ } if (n) s.nativeNote = n; } return s; };
  function state(id) {
    const g = catalog[id];
    if (!g) return { ported: false };
    if (g.builtin) return withNote(id, { ported: true, builtin: true, installed: true, native: isNative(id, g) });
    if (g.online) {
      const nat = isNative(id, g);
      let e = null;
      if (nat) { try { e = engine(id); } catch { e = null; } }
      return withNote(id, { ported: true, builtin: false, online: true, size: 0, version: 0, rom: g.rom, installed: !!installed[id], installedVersion: 0, update: false,
        busy: !!(e && e.busy), progress: e && e.busy ? Number(e.progress) || 0 : 0, error: e && e.error ? String(e.error) : '', native: nat });
    }
    const have = installed[id];
    const w = work[id];
    return {
      ported: true, builtin: false, size: g.size, version: g.version, rom: g.rom,
      installed: !!have, installedVersion: have ? have.version : 0, update: !!have && have.version < g.version,
      busy: !!(w && !w.error), progress: w ? w.progress : 0, error: w && w.error ? w.error : ''
    };
  }
  function all() { return Object.fromEntries(Object.keys(catalog).map(id => [id, state(id)])); }

  async function download(g, to) {
    const r = await net.fetch(g.url);
    if (!r.ok || !r.body) throw new Error(`Download failed (${r.status})`);
    const hash = crypto.createHash('sha256');
    const out = fs.createWriteStream(to);
    let got = 0, last = 0;
    const reader = r.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        hash.update(value);
        got += value.length;
        if (!out.write(value)) await new Promise(res => out.once('drain', res));
        const p = Math.min(0.95, (got / g.size) * 0.95);
        if (p - last >= 0.01) { last = p; work[g.id].progress = p; onChange(); }
      }
    } finally {
      await new Promise(res => out.end(res));
    }
    if (got !== g.size) throw new Error('The download was not complete. Try again.');
    if (hash.digest('hex') !== g.sha256) throw new Error('The download was damaged. Try again.');
  }

  function unzip(zipPath, dest) {
    const yauzl = require('yauzl');
    return new Promise((resolve, reject) => {
      yauzl.open(zipPath, { lazyEntries: true }, (err, zip) => {
        if (err) return reject(err);
        const files = [];
        zip.on('error', reject);
        zip.on('end', () => resolve(files));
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
            ws.on('finish', () => { files.push(rel); zip.readEntry(); });
            rs.pipe(ws);
          });
        });
        zip.readEntry();
      });
    });
  }

  async function install(id) {
    const g = catalog[id];
    if (!g || g.builtin) return state(id);
    if (g.online) {                                          // nothing to fetch: just on this PC's list now
      installed[id] = { online: true, at: Date.now() };
      saveInstalled();
      onChange();
      // (2026-12-11) a PC port: its engine downloads now, in the background (the game shows how far, like a pack)
      if (prepare && isNative(id, g)) Promise.resolve().then(() => prepare(id)).catch(err => log.error('[packs] engine for', id, err && err.message));
      return state(id);
    }
    if (work[id] && !work[id].error) return state(id);     // already going
    work[id] = { progress: 0, error: '' };
    onChange();
    const tmp = path.join(root, `${id}-${g.version}.download`);
    const dest = path.join(root, id, String(g.version));
    try {
      await download(g, tmp);
      fs.rmSync(dest, { recursive: true, force: true });
      const files = await unzip(tmp, dest);
      const old = installed[id];
      installed[id] = { version: g.version, prefix: g.prefix, files: files.length, at: Date.now() };
      saveInstalled();
      if (old && old.version !== g.version) fs.rmSync(path.join(root, id, String(old.version)), { recursive: true, force: true });
      delete work[id];
    } catch (err) {
      log.error('[packs] install', id, err.message);
      work[id] = { progress: 0, error: err.message || 'Install failed' };
      fs.rmSync(dest, { recursive: true, force: true });
    } finally {
      fs.rmSync(tmp, { force: true });
      onChange();
    }
    return state(id);
  }

  function uninstall(id) {
    if (!installed[id]) return state(id);
    delete installed[id];
    saveInstalled();
    fs.rmSync(path.join(root, id), { recursive: true, force: true });
    delete work[id];
    onChange();
    return state(id);
  }

  // (build 22) a game whose packs.json entry is still a downloadable pack (a game that became "online" later, like
  // Kart DD, may still have an old pack on this PC: it isn't used any more, the bot's files are)
  const packGame = id => { const g = catalog[id]; return !!(g && !g.builtin && !g.online && g.prefix); };
  // whether the window needs the app to serve any files at all (main.js serve(): only then does it step in between the
  // page and the bot)
  function serving() { return Object.entries(installed).some(([id, have]) => have && have.prefix && packGame(id)); }

  // The file on this PC for a path the window asked for, or null (then it comes from the bot).
  // Pages (.html) always come from the bot, so the bot's own scripts in them stay current.
  function fileFor(pathname) {
    let p;
    try { p = decodeURIComponent(pathname); } catch { return null; }
    if (/\.html?$/i.test(p) || p.endsWith('/')) return null;
    for (const [id, have] of Object.entries(installed)) {
      if (!have || !have.prefix || !p.startsWith(have.prefix) || !packGame(id)) continue;   // online games have no files here
      const rel = safeRel(p.slice(have.prefix.length));
      if (!rel) return null;
      const full = path.join(root, id, String(have.version), rel);
      try { if (fs.statSync(full).isFile()) return full; } catch { /* not in the pack */ }
      return null;
    }
    return null;
  }

  return { refresh, state, all, install, uninstall, fileFor, serving, has: id => !!catalog[id], catalog: () => catalog };
}

module.exports = { createPacks, cleanCatalog, safeRel };
