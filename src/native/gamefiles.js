'use strict';
// A native game's files, straight from the bot (Procedural Crystal, 2026-12-06).
//
// The web page's loader (game.js on the bot) lists the game's packages and their versions: engine.data, media.data,
// game.data, each "<name>?v=<sha256 of it, first 20 hex>". The app reads that same list, downloads any package it
// doesn't have yet (checked against its version), and unpacks them into a plain folder the native engine (LÖVE)
// runs. So the PC always plays the very build the bot serves to Discord and the web: a new Crystal build on the bot
// reaches the PC the next time the game starts, with nothing to publish for the app (benpaq's rule: every update
// goes to both). Only the packages that changed are downloaded again.
//
// The app's own files for the game (the native layer: conf.lua, web_env.lua, native/) go on top; the web build's
// conf.lua stays beside them as conf_web.lua and still runs.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PKG_NAME = /^[a-z0-9_-]{1,40}\.data$/;
const UUID = /^[0-9a-f]{20}$/;

// the PACKAGES list in game.js: [{ name, uuid, size, files: [[path, start, end], ...] }]
function parsePackages(js) {
  const m = /var PACKAGES = (\[.*?\]);\n/s.exec(String(js || ''));
  if (!m) throw new Error('The bot\'s game.js has no package list.');
  const list = JSON.parse(m[1]);
  if (!Array.isArray(list) || !list.length) throw new Error('The bot\'s game.js lists no packages.');
  for (const p of list) {
    if (!p || !PKG_NAME.test(String(p.name)) || !UUID.test(String(p.uuid)) || !(p.size > 0) || !Array.isArray(p.files)) {
      throw new Error('The bot\'s game.js has a package this app doesn\'t understand.');
    }
    for (const f of p.files) {
      if (!Array.isArray(f) || f.length < 3 || !safeRel(f[0]) || !(f[1] >= 0) || !(f[2] >= f[1]) || f[2] > p.size) {
        throw new Error(`Package ${p.name} lists a file this app won't unpack.`);
      }
    }
  }
  return list;
}

// a path from a package, made safe: no .., no drive letters
function safeRel(name) {
  const parts = String(name).replace(/\\/g, '/').split('/').filter(p => p && p !== '.');
  if (!parts.length || parts.some(p => p === '..' || /[:*?"<>|\0]/.test(p))) return null;
  return parts.join('/');
}

const sha20 = buf => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 20);

// copy a folder's files (the native layer) over another
function copyTree(from, to) {
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, e.name), b = path.join(to, e.name);
    if (e.isDirectory()) { fs.mkdirSync(b, { recursive: true }); copyTree(a, b); } else fs.copyFileSync(a, b);
  }
}
function treeStamp(dir) {
  const h = crypto.createHash('sha256');
  const walk = d => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((x, y) => x.name.localeCompare(y.name))) {
      const full = path.join(d, e.name);
      h.update(path.relative(dir, full));
      if (e.isDirectory()) walk(full); else h.update(fs.readFileSync(full));
    }
  };
  walk(dir);
  return h.digest('hex').slice(0, 12);
}

// base: the game's address on the bot, ending in / (https://play.armeniabot.com/crystal/)
// cacheDir: where packages and the unpacked game live (<userData>/native/crystal)
// shimDir: the app's native layer for this game
// progress({ step, done, total }): for the library's tile
async function prepareGame({ base, fetch, cacheDir, shimDir, log = console, progress = () => {} }) {
  progress({ step: 'list', done: 0, total: 0 });
  const r = await fetch(`${base}game.js`, { cache: 'no-store', headers: { 'Cache-Control': 'no-cache' } });
  if (!r.ok) throw new Error(`Couldn't get the game's file list from the bot (${r.status}).`);
  const list = parsePackages(await r.text());
  const pkgDir = path.join(cacheDir, 'packages');
  fs.mkdirSync(pkgDir, { recursive: true });
  const total = list.reduce((n, p) => n + p.size, 0);
  let done = 0;
  const blobs = {};
  for (const p of list) {
    const file = path.join(pkgDir, `${p.name}-${p.uuid}`);
    let buf = null;
    try { buf = fs.readFileSync(file); if (buf.length !== p.size || sha20(buf) !== p.uuid) buf = null; } catch { buf = null; }
    if (!buf) {
      const got = await fetch(`${base}${p.name}?v=${p.uuid}`);
      if (!got.ok) throw new Error(`Couldn't download ${p.name} from the bot (${got.status}).`);
      // (streamed, so the tile can count it)
      const parts = [];
      let n = 0;
      if (got.body && got.body.getReader) {
        const rd = got.body.getReader();
        for (;;) {
          const { done: end, value } = await rd.read();
          if (end) break;
          parts.push(Buffer.from(value));
          n += value.length;
          progress({ step: 'download', done: done + Math.min(n, p.size), total });
        }
        buf = Buffer.concat(parts);
      } else buf = Buffer.from(await got.arrayBuffer());
      if (buf.length !== p.size || sha20(buf) !== p.uuid) throw new Error(`${p.name} from the bot was damaged on the way. Try again.`);
      fs.writeFileSync(file + '.part', buf);
      fs.renameSync(file + '.part', file);
      log.info && log.info('[native] downloaded', p.name, p.uuid, buf.length);
    }
    blobs[p.name] = buf;
    done += p.size;
    progress({ step: 'download', done, total });
  }
  // the unpacked game: one folder per set of package versions + native layer
  const stamp = crypto.createHash('sha256').update(list.map(p => `${p.name}:${p.uuid}`).join('|') + '|' + treeStamp(shimDir)).digest('hex').slice(0, 16);
  const runRoot = path.join(cacheDir, 'run');
  const runDir = path.join(runRoot, stamp);
  if (!fs.existsSync(path.join(runDir, '.ready'))) {
    progress({ step: 'unpack', done: total, total });
    const tmp = `${runDir}.part`;
    fs.rmSync(tmp, { recursive: true, force: true });
    for (const p of list) {
      const buf = blobs[p.name];
      for (const [name, a, b] of p.files) {
        const full = path.join(tmp, safeRel(name));
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, buf.subarray(a, b));
      }
    }
    // the web build's own start stays, as conf_web.lua; the native layer's goes in its place
    if (fs.existsSync(path.join(tmp, 'conf.lua'))) fs.renameSync(path.join(tmp, 'conf.lua'), path.join(tmp, 'conf_web.lua'));
    copyTree(shimDir, tmp);
    fs.writeFileSync(path.join(tmp, '.ready'), JSON.stringify({ at: new Date().toISOString(), packages: list.map(p => `${p.name}?v=${p.uuid}`) }));
    fs.rmSync(runDir, { recursive: true, force: true });
    fs.renameSync(tmp, runDir);
  }
  // older builds go (the folder in use, and the packages it came from, stay)
  const keep = new Set(list.map(p => `${p.name}-${p.uuid}`));
  for (const f of fs.readdirSync(pkgDir)) if (!keep.has(f)) { try { fs.rmSync(path.join(pkgDir, f), { force: true }); } catch { /* in use */ } }
  for (const d of fs.readdirSync(runRoot)) if (d !== stamp) { try { fs.rmSync(path.join(runRoot, d), { recursive: true, force: true }); } catch { /* in use */ } }
  return { dir: runDir, packages: list.map(p => ({ name: p.name, uuid: p.uuid, size: p.size })) };
}

module.exports = { prepareGame, parsePackages, safeRel, sha20 };
