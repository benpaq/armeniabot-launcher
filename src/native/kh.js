'use strict';
// Kingdom Hearts 358/2 Days as a native Windows game (app build 34, 2026-12-09).
//
// KH's web version is khdays-port (github.com/Yokimitsuro/khdays-port: a native Windows port of the game's
// decompilation) built for the browser. In the app the same port runs as the Windows program it was made as,
// khdays-native.exe, built from its source with the app's changes (native/kh-src: the room's network through the app,
// the pilot that takes everyone into the mission, the mission ends for the achievements). Nothing of the game is in
// it: each player's own cartridge is laid out on their PC the way the port's own extractor lays it out.
//
// Everything around the game stays the bot's KH page, in the library as on the web: the mission room, the deck, the
// settings, the achievements. When the room starts a session the page asks the app for the game instead of loading
// the browser's (its boot(), with parent.armeniaNative.kh). The game's network is the room's, as on the web: each
// datagram the game sends comes here over a local line and goes to the page, which sends it on its own link to the
// bot; what the room sends the page hands here, and it goes to the game. So PC and browser players share one room.
//
//   The local line: the game connects to 127.0.0.1:<KHDAYS_APP_LINE> and sends [u32 LE size][type][bytes]:
//   'D' a datagram for the room, 'L' a log line, 'E' an event (JSON: pilot state, mission end); the app sends 'D'
//   datagrams from the room and 'M' the room's next mission (native/kh-src/src/app_line.h).
const fs = require('fs');
const path = require('path');
const net = require('net');
const { spawn } = require('child_process');

const GAME = 'kh';
const EXE = 'khdays-native.exe';

// ---- the cartridge, as the port's extractor lays it out: data/extracted/<sha256[:16]>/{system,nitrofs} ------------
// (the same as the web page's extract(): the header, the ARM9/ARM7 programs, the overlay tables, the file name and
// allocation tables, and every file of the cartridge's file system under its own name)
function extractNds(buf, root) {
  const le = o => buf.readUInt32LE(o);
  const files = [];
  const put = (dir, name, start, size) => files.push({ file: path.join(dir, name), start, size });
  const sys = path.join(root, 'system');
  put(sys, 'header.bin', 0, 0x200);
  put(sys, 'arm9.bin', le(0x20), le(0x2c));
  put(sys, 'arm7.bin', le(0x30), le(0x3c));
  if (le(0x54)) put(sys, 'arm9_overlay_table.bin', le(0x50), le(0x54));
  if (le(0x5c)) put(sys, 'arm7_overlay_table.bin', le(0x58), le(0x5c));
  const fntAt = le(0x40), fntSize = le(0x44), fatAt = le(0x48), fatSize = le(0x4c);
  if (fntAt + fntSize > buf.length || fatAt + fatSize > buf.length || fatSize % 8) throw new Error('This is not a DS cartridge file.');
  put(sys, 'fnt.bin', fntAt, fntSize);
  put(sys, 'fat.bin', fatAt, fatSize);
  const count = fatSize / 8;
  const names = new Map();
  const safe = (n, fallback) => n.replace(/[\\/]/g, '_').replace(/\0/g, '').trim().replace(/^\.+|\.+$/g, '') || fallback;
  const walk = (dirId, rel, depth) => {
    if (depth > 32) return;
    const index = dirId - 0xf000;
    let cursor = fntAt + buf.readUInt32LE(fntAt + index * 8);
    let fileId = buf.readUInt16LE(fntAt + index * 8 + 4);
    for (let guard = 0; guard < 100000; guard++) {
      const d = buf[cursor++];
      if (!d) break;
      const len = d & 0x7f;
      const name = buf.toString('latin1', cursor, cursor + len);
      cursor += len;
      if (d & 0x80) {
        const child = buf.readUInt16LE(cursor);
        cursor += 2;
        walk(child, rel + '/' + safe(name, 'dir_' + child.toString(16).toUpperCase().padStart(4, '0')), depth + 1);
      } else {
        names.set(fileId, rel + '/' + safe(name, 'file_' + String(fileId).padStart(5, '0') + '.bin'));
        fileId++;
      }
    }
  };
  walk(0xf000, '', 0);
  const nitro = path.join(root, 'nitrofs');
  for (let id = 0; id < count; ++id) {
    const start = le(fatAt + 8 * id), end = le(fatAt + 8 * id + 4);
    if (end < start || end > buf.length) continue;
    const rel = names.get(id) || '/_unnamed/file_' + String(id).padStart(5, '0') + '.bin';
    const parts = rel.split('/').filter(Boolean);
    if (parts.some(p => p === '..' || p === '.')) continue;
    put(path.join(nitro, ...parts.slice(0, -1)), parts[parts.length - 1], start, end - start);
  }
  for (const f of files) {
    fs.mkdirSync(path.dirname(f.file), { recursive: true });
    fs.writeFileSync(f.file, buf.subarray(f.start, f.start + f.size));
  }
  return count;
}

function createKh(opts) {
  const { dataDir, exeDir, send = () => {}, log = console } = opts;
  const work = path.join(dataDir, 'game');            // the port's working folder: data/extracted, mods, saves
  const logFile = path.join(dataDir, 'kh-native.log');
  const exe = () => path.join(exeDir(), EXE);
  // (tests: opts.command() gives { exe, args } of a stand-in game)
  const command = () => (opts.command ? opts.command() : { exe: exe(), args: [] });
  let S = null;                                        // the game running now
  let rom = null;                                      // a cartridge coming from the page, in parts

  function gameLog(line) {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      if (fs.existsSync(logFile) && fs.statSync(logFile).size > 4 * 1024 * 1024) fs.renameSync(logFile, logFile + '.old');
      fs.appendFileSync(logFile, `${new Date().toISOString().slice(11, 23)} ${line}\n`);
    } catch { /* fine */ }
  }
  const toPage = ev => { try { send(ev); } catch { /* the window is gone */ } };

  const sha16 = s => (/^[0-9a-f]{16,64}$/.test(String(s || '')) ? String(s).slice(0, 16) : null);
  const extracted = sha => path.join(work, 'data', 'extracted', sha);
  function hasData(sha) {
    const s = sha16(sha);
    return !!s && fs.existsSync(path.join(extracted(s), 'done.json'));
  }

  // the cartridge from the page (the player's own file, kept in their app's browser storage), in parts: laid out once
  function romBegin(sha, size) {
    const s = sha16(sha);
    if (!s || !(size > 1024 && size <= 512 * 1024 * 1024)) return { error: 'That cartridge file can\'t be used.' };
    rom = { sha: s, buf: Buffer.alloc(size), got: 0 };
    return { ok: true };
  }
  function romPart(at, bytes) {
    if (!rom || !(at >= 0) || !bytes) return { error: 'no cartridge started' };
    const b = Buffer.from(bytes.buffer ? Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) : bytes);
    if (at + b.length > rom.buf.length) return { error: 'too long' };
    b.copy(rom.buf, at);
    rom.got += b.length;
    return { ok: true };
  }
  function romEnd() {
    const r = rom;
    rom = null;
    if (!r) return { error: 'no cartridge started' };
    if (r.got !== r.buf.length) return { error: `the cartridge came in short (${r.got} of ${r.buf.length})` };
    const dir = extracted(r.sha);
    const tmp = dir + '.partial';
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
      const t0 = Date.now();
      const count = extractNds(r.buf, tmp);
      fs.writeFileSync(path.join(tmp, 'done.json'), JSON.stringify({ files: count, at: new Date().toISOString() }));
      // (one cartridge at a time: the port takes the one it finds; another one laid out before goes)
      const all = path.join(work, 'data', 'extracted');
      for (const d of fs.existsSync(all) ? fs.readdirSync(all) : []) if (d !== r.sha + '.partial') fs.rmSync(path.join(all, d), { recursive: true, force: true });
      fs.renameSync(tmp, dir);
      gameLog(`[rom] laid out ${r.sha}: ${count} files, ${Date.now() - t0} ms`);
      return { ok: true, files: count };
    } catch (err) {
      gameLog(`[rom] could not lay out ${r.sha}: ${err.message}`);
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* fine */ }
      return { error: err.message };
    }
  }

  // ---- the game
  // (extra.settings: the port's own settings file, saves/settings.ini, from the bot: the player's, on every PC)
  const settingsFile = path.join(work, 'saves', 'settings.ini');
  function start(env0, extra) {
    if (S && !S.over) return { error: 'The game is already running.' };
    if (!fs.existsSync(command().exe)) return { error: 'The PC version of Kingdom Hearts is missing from this app. Reinstall the app, or play the web version.' };
    const env = {};
    for (const [k, v] of Object.entries(env0 || {})) if (/^KHDAYS_[A-Z0-9_]+$/.test(k)) env[k] = String(v).slice(0, 4096);
    for (const d of ['mods', 'saves']) fs.mkdirSync(path.join(work, d), { recursive: true });
    const given = extra && typeof extra.settings === 'string' && extra.settings.length > 0 && extra.settings.length < 128 * 1024 ? extra.settings : null;
    if (given !== null) { try { fs.writeFileSync(settingsFile, given); } catch (err) { gameLog(`[settings] ${err.message}`); } }
    // (none on the bot or here yet: the port's installer's starting settings, as its own install would have)
    else if (!fs.existsSync(settingsFile)) { try { fs.copyFileSync(path.join(exeDir(), 'default_settings.ini'), settingsFile); } catch { /* the port's own defaults */ } }
    const s = S = { over: false, proc: null, srv: null, conn: null, early: [], buf: Buffer.alloc(0) };
    return new Promise(resolve => {
      s.srv = net.createServer(sock => {
        if (s.conn || s.over) { sock.destroy(); return; }
        sock.setNoDelay(true);
        s.conn = sock;
        gameLog('[line] the game is in');
        toPage({ t: 'line', on: true });
        for (const f of s.early.splice(0)) sock.write(f);
        sock.on('data', chunk => fromGame(s, chunk));
        sock.on('error', () => {});
        sock.on('close', () => { if (s.conn === sock) { s.conn = null; gameLog('[line] closed'); } });
      });
      s.srv.on('error', err => { gameLog(`[line] ${err.message}`); s.over = true; resolve({ error: err.message }); });
      s.srv.listen(0, '127.0.0.1', () => {
        const port = s.srv.address().port;
        const penv = { ...process.env, ...env, KHDAYS_APP_LINE: String(port) };
        gameLog(`---- start ${new Date().toISOString()} ${Object.keys(env).filter(k => k !== 'KHDAYS_DECK').map(k => `${k}=${env[k]}`).join(' ')}`);
        let proc;
        try {
          const c = command();
          proc = spawn(c.exe, c.args || [], { cwd: work, env: penv, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false });
        } catch (err) { end(s, 'error'); resolve({ error: err.message }); return; }
        s.proc = proc;
        const out = d => String(d).split(/\r?\n/).filter(Boolean).forEach(l => gameLog(`[out] ${l}`));
        proc.stdout.on('data', out);
        proc.stderr.on('data', out);
        proc.on('error', err => { gameLog(`[start] ${err.message}`); toPage({ t: 'log', text: `the PC game wouldn't start: ${err.message}` }); end(s, 'error'); });
        proc.on('exit', (code, sig) => { gameLog(`---- the game ended (${code === null ? sig : code})`); s.code = code; end(s, 'exit'); });
        resolve({ ok: true });
      });
    });
  }
  function frame(type, payload) {
    const head = Buffer.alloc(5);
    head.writeUInt32LE(payload.length + 1, 0);
    head[4] = type.charCodeAt(0);
    return Buffer.concat([head, payload]);
  }
  function toGame(s, type, payload) {
    const f = frame(type, payload);
    if (s.conn && !s.conn.destroyed) s.conn.write(f);
    else if (s.early.length < 4000) s.early.push(f);
  }
  function fromGame(s, chunk) {
    s.buf = s.buf.length ? Buffer.concat([s.buf, chunk]) : chunk;
    while (s.buf.length >= 4) {
      const n = s.buf.readUInt32LE(0);
      if (n === 0 || n > (1 << 20)) { gameLog('[line] a bad message: closed'); s.conn && s.conn.destroy(); s.buf = Buffer.alloc(0); return; }
      if (s.buf.length < 4 + n) return;
      const type = String.fromCharCode(s.buf[4]);
      const body = s.buf.subarray(5, 4 + n);
      s.buf = s.buf.subarray(4 + n);
      if (type === 'D') toPage({ t: 'out', data: new Uint8Array(body) });
      else if (type === 'L') { const t = body.toString('utf8'); gameLog(t); toPage({ t: 'log', text: t }); }
      else if (type === 'E') {
        let ev = null;
        try { ev = JSON.parse(body.toString('utf8')); } catch { /* not JSON */ }
        if (ev && typeof ev.t === 'string') { gameLog(`[event] ${body.toString('utf8')}`); toPage({ ...ev, t: `game-${ev.t}` }); }
      }
    }
  }
  function end(s, why) {
    if (s.over) return;
    s.over = true;
    try { if (s.proc && s.proc.exitCode === null) s.proc.kill(); } catch { /* gone */ }
    try { if (s.srv) s.srv.close(); } catch { /* fine */ }
    try { if (s.conn) s.conn.destroy(); } catch { /* fine */ }
    gameLog(`[end] ${why}`);
    let settings = null;
    try { settings = fs.readFileSync(settingsFile, 'utf8'); } catch { /* none written */ }
    toPage({ t: 'ended', why, code: s.code === undefined ? null : s.code, settings });
  }

  return {
    available: () => fs.existsSync(command().exe),
    exe,
    hasData,
    romBegin, romPart, romEnd,
    start,
    net: bytes => { if (S && !S.over && bytes && bytes.length >= 8 && bytes.length < 70000) toGame(S, 'D', Buffer.from(bytes.buffer ? Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) : bytes)); },
    mission: n => { if (S && !S.over && n > 0) toGame(S, 'M', Buffer.from(String(n | 0))); },
    stop: () => { if (S && !S.over) end(S, 'stop'); },
    running: () => !!(S && !S.over),
    logFile
  };
}

module.exports = { createKh, extractNds, GAME, EXE };
