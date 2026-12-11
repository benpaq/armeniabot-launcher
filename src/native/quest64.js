'use strict';
// Quest 64 as a native Windows game (2026-12-09).
//
// On the web, Quest 64 is the bot's page (games/quest64/quest64/web: the party lobby, the HUD, the fun spells, cars and
// ragdolls, the lockstep netcode with rollback) on EmulatorJS's WebAssembly build of the mupen64plus-next N64 core. Here
// the same core (same source, same rollback and resize changes: native/quest64/src/core.patch) is built as a Windows
// program (mupen64plus_next_libretro.dll), with a small libretro frontend of ours (q64host.dll, native/quest64/src/
// q64host.c): the N64 runs on the PC's own CPU, and draws with its GPU through OpenGL ES (ANGLE: libEGL.dll and
// libGLESv2.dll in native/quest64/angle, Chromium's own, from scripts/fetch-angle.js).
//
// The page stays the bot's own, unchanged in what it does, so every Quest 64 update reaches the PC with no app build.
// It runs in a window of its own (q64-preload.js), which gives it window.armeniaNativeQ64: the page's q64core.js uses
// that instead of the WebAssembly core (q64-web-39 and newer), and the game's memory is a block the page owns, so its
// scripts read and write the N64's memory exactly as on the web. Same core, same frames, same presses = the same game:
// a PC player and a web player share one party (checked frame by frame, 2026-12-09).
//
// This file: the window (one at a time), the pass from the bot (the library asks /q64/pass; the page signs in with it),
// the cartridge from the ROMs folder (a .z64, .n64 or .v64, or a .zip with one, checked by SHA-1), and BACK (the
// window closes and the library comes forward). Saves were always on the bot (the party's and your own adventure's).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { zipEntries, zipRead } = require('./boundless');

const GAME = 'quest64';
const ROM_SHA1 = '91b96e938c6d91699057fad91d726ee5a23ce33a';   // Quest 64 (USA), No-Intro, .z64 byte order
const N64 = /\.(z64|n64|v64)$/i;
const ROM_MIN = 4 * 1024 * 1024, ROM_MAX = 64 * 1024 * 1024;

// any N64 byte order as .z64 (big-endian), or null
function toZ64(buf) {
  if (!buf || buf.length < 0x1000) return null;
  const h = buf.readUInt32BE(0);
  if (h === 0x80371240) return buf;
  const out = Buffer.alloc(buf.length);
  if (h === 0x37804012) { for (let i = 0; i + 1 < buf.length; i += 2) { out[i] = buf[i + 1]; out[i + 1] = buf[i]; } return out; }   // .v64
  if (h === 0x40123780) { for (let i = 0; i + 3 < buf.length; i += 4) { out[i] = buf[i + 3]; out[i + 1] = buf[i + 2]; out[i + 2] = buf[i + 1]; out[i + 3] = buf[i]; } return out; }   // .n64
  return null;
}
const sha1 = buf => crypto.createHash('sha1').update(buf).digest('hex');

// the ROMs folder's Quest 64 (USA), as .z64 bytes: { name, data } or null. The folder's files are looked at once each
// (name, size and date -> SHA-1, kept in cacheFile). want: the SHA-1 to look for (tests).
function findRom(folder, cacheFile, want = ROM_SHA1) {
  let cache = {};
  try { cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8')) || {}; } catch { cache = {}; }
  const next = {};
  let names = [];
  try { names = fs.readdirSync(folder); } catch { names = []; }
  let hit = null;
  for (const name of names) {
    const full = path.join(folder, name);
    let st;
    try { st = fs.statSync(full); } catch { continue; }
    if (!st.isFile()) continue;
    const isZip = /\.zip$/i.test(name);
    if (!(N64.test(name) && st.size >= ROM_MIN && st.size <= ROM_MAX) && !(isZip && st.size <= ROM_MAX)) continue;
    const key = `${name}|${st.size}|${Math.floor(st.mtimeMs)}`;
    let found = cache[key];
    let data = null;
    if (!found) {
      found = [];
      try {
        const buf = fs.readFileSync(full);
        if (isZip) {
          for (const e of zipEntries(buf)) {
            if (!N64.test(e.name) || e.size < ROM_MIN || e.size > ROM_MAX) continue;
            const z = toZ64(zipRead(buf, e));
            if (!z) continue;
            const sha = sha1(z);
            found.push({ sha, inner: e.name });
            if (sha === want && !data) data = { name: e.name, data: z };
          }
        } else {
          const z = toZ64(buf);
          if (z) { const sha = sha1(z); found.push({ sha }); if (sha === want) data = { name, data: z }; }
        }
      } catch { found = []; }
    }
    next[key] = found;
    if (hit) continue;
    const f = found.find(x => x.sha === want);
    if (!f) continue;
    if (data) { hit = data; continue; }
    try {
      const buf = fs.readFileSync(full);
      if (f.inner) {
        const e = zipEntries(buf).find(x => x.name === f.inner);
        const z = e && toZ64(zipRead(buf, e));
        if (z && sha1(z) === want) hit = { name: f.inner, data: z };
      } else {
        const z = toZ64(buf);
        if (z && sha1(z) === want) hit = { name, data: z };
      }
    } catch { /* gone */ }
  }
  try { fs.mkdirSync(path.dirname(cacheFile), { recursive: true }); fs.writeFileSync(cacheFile, JSON.stringify(next)); } catch { /* next time */ }
  return hit;
}

// where the emulator's files are: q64host.dll + mupen64plus_next_libretro.dll (Windows), or the .so pair (tests)
function binaries(dir) {
  const win = process.platform === 'win32';
  return { dir, host: path.join(dir, win ? 'q64host.dll' : 'libq64host.so'), core: path.join(dir, win ? 'mupen64plus_next_libretro.dll' : 'mupen64plus_next_libretro.so') };
}

function createQuest64(opts) {
  const { server, dataDir, roms, openWindow, emit = () => {}, log = console } = opts;
  // (2026-12-11) the emulator's folders can be functions: the app downloads them the first time (engines.js)
  const val = v => (typeof v === 'function' ? v() : v);
  const binNow = () => binaries(val(opts.binDir));
  const angleNow = () => val(opts.angleDir) || '';
  let session = null;
  const logFile = path.join(dataDir, 'quest64-native.log');
  function gameLog(line) {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      if (fs.existsSync(logFile) && fs.statSync(logFile).size > 2 * 1024 * 1024) fs.renameSync(logFile, logFile + '.old');
      fs.appendFileSync(logFile, `${new Date().toISOString().slice(11, 23)} ${line}\n`);
    } catch { /* fine */ }
  }
  const ready = () => { const bin = binNow(), angleDir = angleNow(); return fs.existsSync(bin.host) && fs.existsSync(bin.core)
    && (!angleDir || (fs.existsSync(path.join(angleDir, 'libEGL.dll')) && fs.existsSync(path.join(angleDir, 'libGLESv2.dll')))); };

  function launch({ ticket }) {
    if (session && !session.over) { session.front(); return { ok: true, already: true }; }
    if (!/^[0-9a-f]{48}$/.test(String(ticket || ''))) throw new Error('No pass for Quest 64 from the bot.');
    if (!ready()) throw new Error('The N64 emulator is missing from this app. Reinstall the app, or play the web version.');
    const S = { over: false, pass: String(ticket), win: null, shown: false };
    session = S;
    const state = (st, extra) => emit({ type: 'state', game: GAME, state: st, ...extra });
    gameLog('[start] opening the Quest 64 window');
    state('starting', { note: 'Opening Quest 64…' });
    const url = `${server}/q64/?native=1`;
    S.win = openWindow(url, {
      closed: () => {
        if (S.over) return;
        S.over = true;
        gameLog('[end] the window closed');
        emit({ type: 'ended', game: GAME });
      },
      shown: () => { if (!S.shown) { S.shown = true; state('running'); } },
      crashed: why => { gameLog(`[crash] ${why}`); emit({ type: 'crash', game: GAME, error: why }); }
    });
    S.front = () => { if (S.win) S.win.show(); };
    S.stop = () => { if (S.win) S.win.close(); };
    return { ok: true };
  }

  // the page window's questions (host.js routes them here only when they come from that window)
  function ipc(ch, ...a) {
    const S = session;
    if (!S || S.over) return null;
    if (ch === 'info') {
      return {
        pass: S.pass, host: binNow().host, core: binNow().core, angle: angleNow(),
        work: path.join(dataDir, 'run'), system: path.join(dataDir, 'system'), log: logFile
      };
    }
    if (ch === 'rom') {
      const hit = findRom(roms.folder, path.join(dataDir, 'rom-index.json'));
      gameLog(hit ? `[rom] found in the ROMs folder: ${hit.name}` : '[rom] no Quest 64 (USA) in the ROMs folder');
      return hit ? { name: hit.name, data: new Uint8Array(hit.data.buffer, hit.data.byteOffset, hit.data.length) } : null;
    }
    if (ch === 'back') { emit({ type: 'library', game: GAME }); if (S.win) S.win.close(); return true; }
    if (ch === 'log') { gameLog(String(a[0] || '').slice(0, 2000)); return true; }
    return null;
  }

  return {
    launch,
    has: ready,
    running: () => !!(session && !session.over),
    info: () => (session && !session.over ? { state: 'running' } : null),
    front: () => { if (session && !session.over) session.front(); },
    write: () => {},
    stop: () => { if (session && !session.over) session.stop(); },
    toast: () => {},
    fullscreen: () => { if (session && !session.over && session.win && session.win.fullscreen) session.win.fullscreen(); },
    owns: sender => !!(session && !session.over && session.win && session.win.owns(sender)),
    ipc,
    logFile
  };
}

module.exports = { createQuest64, findRom, toZ64, binaries, ROM_SHA1 };
