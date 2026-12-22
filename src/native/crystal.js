'use strict';
// Procedural Crystal as a native Windows game (2026-12-06; benpaq: "put it together and push it for the next update
// on launcher. make sure everything stays synced").
//
// The game is the same Lua game as on the web (gen1recomp on LÖVE): the browser runs it with love.js, the PC runs it
// with LÖVE 11.5 itself, a real Windows program. Its files come from the bot every start (gamefiles.js), so both
// always play the same build. In the browser the game's page did the talking to the bot; here this file does, with
// the same addresses and the same rules, and talks to the game over a local line (native/crystal/native/bridge.lua):
//   - before the start: the explored world's list (world), your save from the bot (save: 200 = it, 204 = none yet;
//     anything else is asked again for up to 70 s, then this PC's own save plays and nothing goes up: "blind", the
//     build 168 rule that a bad connection can never delete or overwrite the save on the bot), the server's settings
//   - while playing: the co-op link (one WebSocket, ws?t=, the POSTs to coop?t= while it is down), your save up to
//     the bot whenever the game changes it, everyone's Discord pictures, newer Pokémon's cries, the settings every
//     minute, the link's numbers for the game's log, a crash report to the bot's crystal-mech.log
//   - for the library: achievements, the player card (where you are, your party), Poképile from the in-game PC,
//     START > LIBRARY, START > QUIT
//   - the ROM: the ROMs folder first (a clean Pokémon Crystal .gbc, or a .zip with one), else the PC's file picker
const fs = require('fs');
const path = require('path');
const net = require('net');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { prepareGame } = require('./gamefiles');

// the clean Crystal dumps the game takes (src/core/GameVersion.lua: 1.0 and 1.1)
const CRYSTAL_SHA1 = new Set(['f4cd194bdee0d04ca4eac29e09b8e4e9d818c133', 'f2f52230b536214ef7c9924f483392993e226cfb']);

const sleep = ms => new Promise(r => setTimeout(r, ms));
const limit = ms => new Promise(r => { setTimeout(r, ms).unref(); });      // (how long something may take: it keeps nothing open)
const sha1 = buf => crypto.createHash('sha1').update(buf).digest('hex');

// ---- the local line: "<op> <length> <name>\n" + bytes (bridge.lua)
function frame(op, name, data) {
  const body = Buffer.isBuffer(data) ? data : Buffer.from(String(data == null ? '' : data), 'utf8');
  return Buffer.concat([Buffer.from(`${op} ${body.length} ${name || '-'}\n`, 'utf8'), body]);
}
function reader(onFrame) {
  let buf = Buffer.alloc(0);
  return chunk => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    for (;;) {
      const nl = buf.indexOf(10);
      if (nl < 0) { if (buf.length > 4096) throw new Error('bad header'); return; }
      const m = /^([A-Z]) (\d+) (.*)$/.exec(buf.subarray(0, nl).toString('utf8'));
      if (!m) throw new Error('bad header');
      const len = Number(m[2]);
      if (buf.length < nl + 1 + len) return;
      const data = buf.subarray(nl + 1, nl + 1 + len);
      buf = buf.subarray(nl + 1 + len);
      onFrame(m[1], m[3] === '-' ? '' : m[3], data);
    }
  };
}

// a clean Crystal ROM in a .gbc or a .zip, or null
async function crystalRomIn(name, data, unzipGbc) {
  const buf = Buffer.from(data);
  if (/\.zip$/i.test(name)) {
    for (const [inner, b] of await unzipGbc(buf)) if (CRYSTAL_SHA1.has(sha1(b))) return { name: inner, data: b };
    return null;
  }
  return CRYSTAL_SHA1.has(sha1(buf)) ? { name, data: buf } : null;
}
// the files inside a zip whose names match (yauzl, from memory): [[name, Buffer], ...]
function unzipFiles(buf, match, maxSize) {
  const yauzl = require('yauzl');
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buf, { lazyEntries: true }, (err, zip) => {
      if (err) return reject(err);
      const out = [];
      zip.on('error', reject);
      zip.on('end', () => resolve(out));
      zip.on('entry', e => {
        if (!match.test(e.fileName) || e.uncompressedSize > maxSize) { zip.readEntry(); return; }
        zip.openReadStream(e, (e2, rs) => {
          if (e2) return reject(e2);
          const parts = [];
          rs.on('data', c => parts.push(c));
          rs.on('error', reject);
          rs.on('end', () => { out.push([e.fileName, Buffer.concat(parts)]); zip.readEntry(); });
        });
      });
      zip.readEntry();
    });
  });
}
// the .gb/.gbc files inside a zip
const unzipGbcFiles = buf => unzipFiles(buf, /\.gbc?$/i, 8 * 1024 * 1024);

// opts:
//   server            the bot (https://play.armeniabot.com)
//   fetch             fetch for the bot (Electron's net.fetch: the browser's own network stack)
//   WebSocket         a WebSocket class that takes (url, { headers }) (Node's)
//   userAgent         sent on the WebSocket
//   dataDir           <userData>/native/crystal (packages, the unpacked game, the cave cache, the log)
//   shimDir           the app's native layer (native/crystal)
//   runtime()         -> { exe, args? } LÖVE (love.exe), or null
//   saveRoot()        -> the folder LÖVE keeps saves in (%APPDATA%\LOVE)
//   roms              { list(), read(name), folder }
//   pickRom()         -> { name, data } | null (the PC's own file picker)
//   openFolder(dir)   shows a folder in Explorer
//   toRgba24(bytes)   -> 24x24 RGBA (2304 bytes) of a picture, or null (Electron's nativeImage)
//   emit(event)       to the library: { type: 'state'|'ach'|'status'|'pile'|'library'|'close'|'ended'|'crash', ... }
function createCrystal(opts) {
  const { server, fetch, dataDir, shimDir } = opts;
  const log = opts.log || console;
  const emit = opts.emit || (() => {});
  fs.mkdirSync(dataDir, { recursive: true });
  let session = null;

  // ---- the game's own log: everything it prints, kept small (crystal-native.log beside the app's other logs)
  const logFile = path.join(dataDir, 'crystal-native.log');
  function gameLog(line) {
    try {
      if (fs.existsSync(logFile) && fs.statSync(logFile).size > 2 * 1024 * 1024) fs.renameSync(logFile, logFile + '.old');
      fs.appendFileSync(logFile, `${new Date().toISOString().slice(11, 23)} ${line}\n`);
    } catch { /* fine */ }
  }

  async function launch({ ticket, channel = '' }) {
    if (session && !session.over) { session.front(); return { ok: true, already: true }; }
    if (!/^(\d{5,25})\./.test(String(ticket || ''))) throw new Error('No pass for Procedural Crystal from the bot.');
    if (channel && !/^[a-z0-9][a-z0-9-]{0,23}$/.test(channel)) throw new Error('Not a test build name.');
    const rt = opts.runtime();
    if (!rt || !rt.exe || !fs.existsSync(rt.exe)) throw new Error('The native engine is missing from this app. Reinstall the app, or play the web version.');
    session = createSession({ ticket: String(ticket), channel, rt });
    session.start().catch(err => {
      log.error('[crystal] start failed:', err && err.stack || err);
      session.fail(err.message || String(err));
    });
    return { ok: true };
  }

  function createSession({ ticket, channel, rt }) {
    const uid = /^(\d+)\./.exec(ticket)[1];
    const base = `${server}/crystal/${channel ? `test/${channel}/` : ''}`;
    const q = `t=${encodeURIComponent(ticket)}`;
    const S = { over: false, proc: null, srv: null, conn: null, state: 'starting' };
    const box = new Map();               // the game's /tmp files, as the app last heard them (name -> Buffer)
    const text = name => (box.has(name) ? box.get(name).toString('utf8') : '');
    const has = name => box.has(name);
    // (while the game isn't reading, paused or the PC asleep, only the newest copy of each file waits: the co-op files
    // change many times a second, the inbox grows with each one, and sending every copy piled up gigabytes for the
    // game to work through when it woke)
    const waiting = new Map();           // what -> frame, in the order of their last change
    function toGame(what, fr) {
      const c = S.conn;
      if (!c || c.destroyed) return;
      if (waiting.size || c.writableLength > 256 * 1024) {
        if (!waiting.size) c.once('drain', () => {
          if (S.conn !== c || c.destroyed) { waiting.clear(); return; }
          const all = Array.from(waiting.values());
          waiting.clear();
          for (const f of all) c.write(f);
        });
        waiting.delete(what);
        waiting.set(what, fr);
        return;
      }
      c.write(fr);
    }
    function put(name, data) {           // a file for the game
      const b = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
      box.set(name, b);
      toGame('/' + name, frame('W', name, b));
    }
    function drop(name) { box.delete(name); toGame('/' + name, frame('D', name, '')); }
    function say(op, how) { toGame(op + (how || ''), frame(op, how || '', '')); }
    const state = (st, extra) => { S.state = st; emit({ type: 'state', game: 'crystal', state: st, ...extra }); };
    const timers = [];
    const every = (ms, fn) => { const t = setInterval(() => { try { fn(); } catch (err) { log.error('[crystal]', err); } }, ms); timers.push(t); return t; };
    let toastN = 0;
    function toast(kind, title, body) {
      toastN++;
      const prev = text('native_toast').split('\n').filter(Boolean).slice(-4);
      put('native_toast', [...prev, `${toastN}\t${kind}\t${String(title).replace(/[\t\n]/g, ' ')}\t${String(body || '').replace(/[\t\n]/g, ' ')}`].join('\n'));
    }

    // ---- before the start (the page's world / save / config fetches) ------------------------------------
    let worldText = null, cloudText = null, configText = null, blind = false;
    async function getWorld() {
      try {
        const r = await Promise.race([fetch(`${base}world?${q}`, { cache: 'no-store' }), limit(8000).then(() => null)]);
        worldText = r && r.ok ? await r.text() : '';
      } catch { worldText = ''; }
    }
    async function getSave() {
      const from = Date.now();
      for (let tries = 1; ; tries++) {
        try {
          const r = await Promise.race([fetch(`${base}save?${q}`, { cache: 'no-store' }), limit(25000).then(() => { throw new Error('no answer'); })]);
          if (r.status === 200) { cloudText = await r.text(); return; }
          if (r.status === 204) { cloudText = ''; return; }
          throw new Error(`HTTP ${r.status}`);
        } catch (err) {
          if (Date.now() - from >= 70000) {
            // (build 168's rule) this PC's own save plays, and nothing goes up to the bot this time
            blind = true; cloudText = '';
            log.warn('[crystal] cloud save: could not get it from the bot (' + err.message + '): blind this time');
            return;
          }
          state('starting', { note: 'Getting your save from the bot…' });
          await sleep(Math.min(8000, 1500 * tries));
        }
      }
    }
    async function getConfig() {
      try {
        const r = await fetch(`${base}config.json`, { cache: 'no-store' });
        const t = r.ok ? await r.text() : null;
        if (typeof t === 'string' && t !== configText) { configText = t; if (S.conn) put('coop_config', t); }
      } catch { /* next minute */ }
    }
    const caveFile = path.join(dataDir, 'cavecache.txt');

    // ---- the start ------------------------------------------------------------------------------------
    let gameDir = null, marks = { opened: Date.now() };
    S.start = async () => {
      state('starting', { note: 'Getting the game files from the bot…' });
      const before = Promise.all([getWorld(), getSave(), getConfig()]);
      let lastNote = '';
      const prep = await prepareGame({ base, fetch, cacheDir: dataDir, shimDir, log,
        progress: p => {
          const note = p.step === 'download' ? `Downloading the game… ${Math.round(p.done / 1048576)} / ${Math.round(p.total / 1048576)} MB` : p.step === 'unpack' ? 'Unpacking the game…' : 'Getting the game files from the bot…';
          if (note !== lastNote) { lastNote = note; state('starting', { note, done: p.done, total: p.total }); }
        } });
      gameDir = prep.dir;
      marks.files = Date.now() - marks.opened;
      await before;
      marks.save = Date.now() - marks.opened;
      if (S.over) return;
      await listen();
      run();
    };

    // the line: one game at a time; a restart (the game's own "start again") connects anew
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
          sock.on('data', chunk => { try { onData(chunk); } catch (err) { log.warn('[crystal] line:', err.message); sock.destroy(); } });
          sock.on('error', () => {});
          sock.on('close', () => { if (S.conn === sock) { S.conn = null; lineLost(); } });
        });
        S.srv.on('error', reject);
        S.srv.listen(0, '127.0.0.1', resolve);
      });
    }
    function run() {
      const env = { ...process.env, ARMENIABOT_BRIDGE_PORT: String(S.srv.address().port), ARMENIABOT_BRIDGE_KEY: key,
        ARMENIABOT_CRYSTAL_IDENTITY: `armeniabot-crystal-${channel ? `${channel}-` : ''}${uid}` };
      const args = [...(rt.args || []), gameDir];
      log.info('[crystal] starting', rt.exe, args.join(' '));
      gameLog(`---- start ${new Date().toISOString()} ${path.basename(gameDir)}${channel ? ` (test ${channel})` : ''}`);
      S.proc = spawn(rt.exe, args, { cwd: gameDir, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false });
      // (what the game prints comes over the line too: only what didn't, such as the engine's own messages, is kept)
      const out = d => String(d).split(/\r?\n/).filter(Boolean).forEach(l => { if (!heard.delete(l)) gameLog(`[out] ${l}`); });
      S.proc.stdout.on('data', out);
      S.proc.stderr.on('data', out);
      S.proc.on('error', err => S.fail(`The native engine wouldn't start: ${err.message}`));
      S.proc.on('exit', (code, sig) => { gameLog(`---- the game ended (${code === null ? sig : code})`); ended(code); });
      state('running');
    }

    // a (re)start of the game: what the page handed over before LÖVE ran (preRun), then go
    let started = 0;
    async function connected() {
      started++;
      if (started > 1) {          // the game started itself again (a page reload on the web): fresh world list + save
        stopLink();
        // (the last save goes up before the bot is asked for it, or an older one could come back; and what a "blind" game
        // saved never goes up, also not after a restart that could reach the bot: build 168's rule)
        await cloudThen().catch(() => {});
        box.delete('coop_cloudsave');
        worldText = cloudText = null; blind = false;
        await Promise.all([getWorld(), getSave()]);
        box.delete('coop_cloudsave');
      }
      put('coop_world', worldText || '');
      put('coop_cloud', cloudText || '');
      if (configText !== null) put('coop_config', configText);
      put('web_touch', '0');
      put('coop_safetop', '0');
      try { const cc = fs.readFileSync(caveFile, 'utf8'); if (cc) put('coop_cavecache', cc); } catch { /* none yet */ }
      put('native_chat', '1');
      say('G');
      if (blind) toast('note', 'Couldn\'t reach the bot for your save', 'This is this PC\'s own copy. Nothing is sent to the bot until you open the game again.');
      startLink();
      setTimeout(loadTimes, 1500);
    }
    function loadTimes() {
      put('coop_loadtimes', `downloaded=0 files=${marks.files || 0} save=${marks.save || 0} native=1 touch=0 embedded=0`);
    }

    // ---- what the game says ---------------------------------------------------------------------------
    const crash = { lines: [], taking: 0, stopped: false, seq: 0, done: false };
    const heard = new Set();
    const stamp = () => `${new Date().toISOString().slice(11, 19)} t0.000 CRASH `;
    let last = { ach: null, status: null, pile: null, cave: null };
    function fromGame(op, name, data) {
      if (op === 'W') { box.set(name, Buffer.from(data)); changed(name); }
      else if (op === 'D') { box.delete(name); }
      else if (op === 'U') link(data.toString('utf8'));
      else if (op === 'L') {
        const t = data.toString('utf8');
        gameLog(t);
        heard.add(t);
        if (heard.size > 400) heard.delete(heard.values().next().value);
        if (/^LUA ERROR/.test(t)) crash.taking = 24;
        if (crash.taking > 0 && crash.lines.length < 30) { crash.taking--; crash.lines.push(stamp() + t.slice(0, 300)); }
      } else if (op === 'E') {
        const t = data.toString('utf8');
        gameLog(`[error] ${t}`);
        if (!crash.stopped) {
          crash.stopped = true;
          if (!crash.lines.length) t.split('\n').slice(0, 24).forEach(l => crash.lines.push(stamp() + l.slice(0, 300)));
          crash.lines.push(stamp() + 'native: the game stopped on an error: ' + t.split('\n')[0].slice(0, 300));
          emit({ type: 'crash', game: 'crystal', message: t.split('\n')[0].slice(0, 300) });
        }
      } else if (op === 'Q') { S.quitting = true; cloudPush(true); }
    }
    // the files the library cares about (the page's own intervals did these)
    function changed(name) {
      if (name === 'coop_ach') {
        const t = text('coop_ach');
        if (!t || t === last.ach || channel) return;      // (a test channel never pops any: build 162)
        last.ach = t;
        const m = /ids=([A-Z0-9 ]*)/.exec(t);
        const ids = m ? m[1].split(' ').filter(id => /^CR\d{1,2}$/.test(id)) : [];
        if (ids.length) emit({ type: 'ach', game: 'crystal', ids });
      } else if (name === 'coop_status') {
        const t = text('coop_status');
        if (t !== last.status) { last.status = t; emit({ type: 'status', game: 'crystal', status: parseStatus(t) }); }
      } else if (name === 'coop_pile') {
        const m = /^(open|closed) (\d+)/.exec(text('coop_pile'));
        if (m && `${m[1]} ${m[2]}` !== last.pile) { last.pile = `${m[1]} ${m[2]}`; emit({ type: 'pile', game: 'crystal', what: m[1], nonce: m[2] }); }
      } else if (name === 'coop_library') {
        if (text('coop_library')) { drop('coop_library'); goLibrary(); }
      } else if (name === 'coop_cavecache') {
        const t = text('coop_cavecache');
        if (t && t.length < 400000 && t !== last.cave) { last.cave = t; try { fs.writeFileSync(caveFile, t); } catch { /* fine */ } }
      } else if (name === 'coop_cloudsave') {
        cloudPush(false);
      }
    }
    // the player card (lib/status138.lua: key=value lines; the party's faces as "W,H,base64 RGBA", made a PNG by the
    // library, which has a canvas)
    function parseStatus(t) {
      const o = {};
      String(t || '').split('\n').forEach(line => { const i = line.indexOf('='); if (i > 0) o[line.slice(0, i)] = line.slice(i + 1); });
      return o;
    }
    async function link(url) {
      if (!url.startsWith('pcgweb:') && !url.startsWith('native:')) return;
      const qs = new URLSearchParams(url.includes('?') ? url.slice(url.indexOf('?') + 1) : '');
      if (url.startsWith('pcgweb:cry')) fetchCry(qs.get('kind'), qs.get('key'), qs.get('to'));
      else if (url.startsWith('pcgweb:quit')) cloudPush(false);             // the game ends or starts again: save up first
      else if (url.startsWith('pcgweb:close')) {                            // START > QUIT
        await cloudThen();
        S.closing = true;
        say('X');
        emit({ type: 'close', game: 'crystal' });
      } else if (url.startsWith('pcgweb:library')) goLibrary();
      else if (url.startsWith('pcgweb:need-rom')) needRom(qs.get('error') || '');
      else if (url.startsWith('pcgweb:pick')) pickAny(qs.get('kind') || 'rom');
      else if (url === 'native:pickrom') pickRom();
      else if (url === 'native:romfolder') { try { opts.openFolder(opts.roms.folder); } catch { /* fine */ } }
    }
    // START > LIBRARY ("Save, then to LIBRARY"): on the web the game's frame goes and the library is back; here the
    // game's window closes the same way (save up first) and the app brings the library forward
    async function goLibrary() {
      if (S.closing) return;
      await cloudThen();
      S.closing = true;
      say('X');
      emit({ type: 'library', game: 'crystal' });
    }

    // ---- the ROM (the first start on this PC) -----------------------------------------------------------
    let romTold = 0;
    async function needRom(problem) {
      romTold++;
      // the game said what was wrong with the last one: ask, don't send the same file again
      if (!problem && romTold === 1) {
        put('native_rom', 'looking\t');
        const found = await findRom();
        if (found) { giveRom(found); return; }
      }
      put('native_rom', `need\t${problem ? String(problem).replace(/[\t\n]/g, ' ') : ''}`);
      emit({ type: 'state', game: 'crystal', state: 'running', note: 'Waiting for your Pokémon Crystal ROM' });
    }
    async function findRom() {
      let list = [];
      try { list = await opts.roms.list(); } catch { list = []; }
      // (likely names first)
      list = list.filter(r => /\.(gbc|gb|zip)$/i.test(r.name) && r.size < 64 * 1024 * 1024)
        .sort((a, b) => (/crystal/i.test(b.name) ? 1 : 0) - (/crystal/i.test(a.name) ? 1 : 0));
      for (const r of list) {
        try { const got = await crystalRomIn(r.name, await opts.roms.read(r.name), unzipGbcFiles); if (got) return got; } catch { /* next */ }
      }
      return null;
    }
    function giveRom(rom) {
      gameLog(`[rom] ${rom.name} (sha1 ${sha1(rom.data)})`);
      drop('web_progress');
      put('web_pick/first.gbc', rom.data);
      put('native_rom', '');
    }
    async function pickRom() {
      let picked = null;
      try { picked = await opts.pickRom(); } catch (err) { picked = null; }
      if (!picked) return;
      let rom = null;
      try { rom = await crystalRomIn(picked.name, picked.data, unzipGbcFiles); } catch { rom = null; }
      if (!rom) { put('native_rom', 'need\tThat isn\'t a clean Pokémon Crystal ROM (a .gbc dump of the cartridge, not a patched hack).'); return; }
      giveRom(rom);
    }
    // (the engine's own pickers: a save, a mod...: the file goes to /tmp/web_pick/<name>, then "ready")
    async function pickAny(kind) {
      let picked = null;
      try { picked = await opts.pickRom(kind); } catch { picked = null; }
      if (!picked) return;
      const name = String(picked.name || 'picked').replace(/[^\w.-]+/g, '_').slice(-80) || 'picked';
      put(`web_pick/${name}`, Buffer.from(picked.data));
      put('web_pick/ready', name);
    }

    // ---- cries: newer Pokémon's own, from the bot, into the game's save folder (the page did the same)
    const cryWanted = new Set();
    async function fetchCry(kind, key, to) {
      if (!/^(gba|legacy|latest)$/.test(kind || '') || !/^[a-z0-9_]+$/.test(key || '') || typeof to !== 'string') return;
      const root = path.resolve(opts.saveRoot());
      const full = path.resolve(to);
      const low = s => (process.platform === 'win32' ? s.toLowerCase() : s);   // (C:\Users\... in either case)
      if (!low(full).startsWith(low(root + path.sep)) || to.includes('..') || cryWanted.has(full)) return;
      cryWanted.add(full);
      try {
        const r = await fetch(`${base}cries/${kind}/${key}`);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const buf = Buffer.from(await r.arrayBuffer());
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full + '.part', buf);
        fs.renameSync(full + '.part', full);
      } catch (err) { log.warn(`[crystal] cry ${kind}/${key}: ${err.message}`); }
    }

    // ---- your save on the bot ----------------------------------------------------------------------------
    let cloudUp = null, cloudBusy = null;
    function cloudPush() {
      if (blind || !has('coop_cloudsave')) return Promise.resolve();
      if (cloudBusy) return cloudBusy;
      const body = text('coop_cloudsave');
      if (!body || body === cloudUp) return Promise.resolve();
      cloudBusy = fetch(`${base}save?${q}`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body })
        .then(r => { if (r.ok) cloudUp = body; }, () => {})
        .then(() => { cloudBusy = null; });
      return cloudBusy;
    }
    // (leaving: the save up first, a few seconds at most)
    function cloudThen() {
      return Promise.race([cloudPush().then(() => cloudPush()), limit(5000)]);
    }

    // ---- the co-op link (the page's startCoop, the same body and timings) -----------------------------
    let L = null;
    function startLink() {
      if (L) return;
      L = { busy: false, fails: 0, nextTry: 0, lastPost: 0, lastMsgAt: 0, lastOut: null, lastMoveAt: 0, lastPeers: '',
        lastSend: '', lastSentOut: null, recv: [], recvTop: 0, boot: null, localSeq: 0, roster: new Map(),
        ws: null, wsTries: 0, wsNext: 0, wsUp: false, rtt: -1, rttMax: -1, pingAt: 0, lastPing: 0, wsDrops: 0,
        postMs: -1, linkAt: 0, rttMaxAt: Date.now(), pics: {}, dead: false, heardAt: 0 };
      L.timer = every(16, tick);
    }
    function stopLink(bye) {
      if (!L) return;
      clearInterval(L.timer);
      L.dead = true;
      if (bye) {
        try { if (L.ws && L.ws.readyState === 1) L.ws.send('BYE'); } catch { /* gone */ }
        fetch(`${base}coop?${q}`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'BYE' }).catch(() => {});
      }
      try { if (L.ws) L.ws.close(); } catch { /* gone */ }
      L = null;
      put('native_ping', '');
    }
    function reply(t) {
      const l = L;
      if (!l || l.dead) return;
      l.fails = 0;
      const peers = [], gone = [];
      let got = false, delta = false;
      for (const line of t.split('\n')) {
        let m;
        if (!line) continue;
        if ((m = /^#boot (\w+)$/.exec(line))) { if (l.boot !== m[1]) { l.boot = m[1]; l.recvTop = 0; } continue; }
        if ((m = /^#ack (\d+)$/.exec(line))) { put('coop_ack', m[1]); continue; }
        if ((m = /^#me (\d+)$/.exec(line))) { put('coop_me', m[1]); avatar(m[1]); continue; }
        if ((m = /^#m (\d+) (\d+) (.*)$/.exec(line))) {
          if (+m[1] > l.recvTop) { l.recvTop = +m[1]; l.localSeq++; l.recv.push(`#m ${l.localSeq} ${m[2]} ${m[3]}`); got = true; }
          continue;
        }
        if (line === '#delta') { delta = true; continue; }
        if ((m = /^#gone (\d+)$/.exec(line))) { gone.push(m[1]); continue; }
        if (line.charAt(0) === '#') continue;
        peers.push(line);
        const id = line.split('\t')[0];
        if (/^\d+$/.test(id)) avatar(id);
      }
      if (got) l.lastMsgAt = Date.now();
      const done = +text('coop_recvack') || 0;
      l.recv = l.recv.filter(x => +x.split(' ')[1] > done);
      put('coop_recv', l.recv.join('\n'));
      if (!delta) l.roster = new Map();
      for (const id of gone) l.roster.delete(id);
      for (const line of peers) l.roster.set(line.split('\t')[0], line);
      const peerText = Array.from(l.roster.values()).join('\n');
      if (peerText !== l.lastPeers) { l.lastPeers = peerText; l.lastMoveAt = Date.now(); }
      put('coop_in', peerText);
      put('coop_on', '1');
      if (got) l.lastPost = 0;
    }
    function wsConnect() {
      const l = L;
      if (l.ws || !opts.WebSocket || Date.now() < l.wsNext) return;
      const url = new URL(`${base}ws?${q}`);
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      let sock;
      try { sock = new opts.WebSocket(url.toString(), { headers: { 'User-Agent': opts.userAgent || 'armeniabot Activities', Origin: new URL(server).origin } }); } catch { wsFailed(); return; }
      l.ws = sock;
      sock.onopen = () => { if (L !== l || l.ws !== sock) return; l.wsUp = true; l.heardAt = Date.now(); l.wsTries = 0; l.lastPost = 0; l.pingAt = 0; };
      sock.onmessage = e => {
        if (L !== l || l.ws !== sock) return;
        l.heardAt = Date.now();
        const d = typeof e.data === 'string' ? e.data : null;
        if (d === null) return;
        if (d === 'pong') {
          if (l.pingAt) { const t = Date.now() - l.pingAt; l.rtt = t; l.rttMax = Math.max(l.rttMax, t); l.pingAt = 0; put('native_ping', String(t)); }
          return;
        }
        reply(d);
      };
      sock.onclose = () => {
        if (L !== l || l.ws !== sock) return;
        const was = l.wsUp;
        l.ws = null; l.wsUp = false; l.wsDrops++;
        wsFailed();
        if (was) put('native_ping', 'away');
      };
      sock.onerror = () => { try { sock.close(); } catch { /* gone */ } };
    }
    function wsFailed() {
      L.wsTries++;
      L.wsNext = Date.now() + (L.wsTries === 1 ? 250 : Math.min(8000, 500 * Math.pow(2, L.wsTries)));
    }
    function linkNote(now) {
      const l = L;
      if (now - l.linkAt < 2000) return;
      l.linkAt = now;
      put('coop_link', `live=${l.wsUp ? 1 : 0} rtt=${l.rtt} rttmax=${l.rttMax} post=${l.postMs} fails=${l.fails} drops=${l.wsDrops} hidden=0 hiddenms=0`);
      if (now - l.rttMaxAt > 60000) { l.rttMaxAt = now; l.rttMax = l.rtt; }
    }
    // build 143: the game stopped on an error: its report goes out with everything else (resent until acked)
    function crashLine(send, acked) {
      if (!crash.stopped || crash.done || !crash.lines.length) return '';
      if (!crash.seq) {
        let top = acked;
        send.split('\n').forEach(x => { const m = /^M (\d+) /.exec(x); if (m) top = Math.max(top, +m[1]); });
        crash.seq = top + 1;
      }
      if (acked >= crash.seq) { crash.done = true; return ''; }
      return `M ${crash.seq} bot ${JSON.stringify({ type: 'mech134', v: 134, seq: 0, lines: crash.lines })}`;
    }
    function tick() {
      const l = L;
      if (!l || l.dead || !S.conn) return;
      const now = Date.now();
      wsConnect();
      linkNote(now);
      const out = text('coop_out');
      let send = text('coop_send');
      const acked = +text('coop_ack') || 0;
      let pending = send.split('\n').some(x => { const m = /^M (\d+) /.exec(x); return m && +m[1] > acked; });
      const cl = crashLine(send, acked);
      if (cl) { send = (send ? send.replace(/\n+$/, '') + '\n' : '') + cl; pending = true; }
      const fresh = send !== l.lastSend;
      l.lastSend = send;
      if (out !== l.lastOut) { l.lastOut = out; l.lastMoveAt = now; }
      const body = out + (send ? '\n' + send.replace(/\n+$/, '') : '') + '\nA ' + l.recvTop + (l.boot ? ' ' + l.boot : ' none');
      // the line looks open but nothing at all came over it for 25 s, not even an answer to a ping (the PC slept, the
      // Wi-Fi changed): a new one now. Windows can take many minutes to say so itself, and friends stood still till then
      if (l.wsUp && l.ws && now - l.heardAt > 25000) {
        const old = l.ws;
        l.ws = null; l.wsUp = false; l.pingAt = 0; l.wsDrops++;
        gameLog('[link] nothing heard for 25 s: connecting again');
        try { old.close(); } catch { /* gone */ }
        wsFailed();
        put('native_ping', 'away');
      }
      if (l.wsUp && l.ws && l.ws.readyState === 1) {
        if (now - l.lastPing > 5000 && !l.pingAt) { l.lastPing = now; l.pingAt = now; try { l.ws.send('ping'); } catch { /* gone */ } }
        else if (l.pingAt && now - l.pingAt > 10000) { l.rtt = now - l.pingAt; l.rttMax = Math.max(l.rttMax, l.rtt); l.pingAt = 0; }
        const stepped = out !== l.lastSentOut;
        const wgap = (pending && fresh) ? 0 : stepped ? 30 : pending ? 45 : 1000;
        if (now - l.lastPost < wgap) return;
        l.lastPost = now;
        l.lastSentOut = out;
        try { l.ws.send(body + '\nD 1'); } catch { /* gone */ }
        return;
      }
      if (l.busy || now < l.nextTry) return;
      const gap = (pending && fresh) ? 0 : (pending || now - l.lastMsgAt < 5000 || now - l.lastMoveAt < 2000) ? 100 : 250;
      if (now - l.lastPost < gap) return;
      l.lastPost = now;
      l.busy = true;
      const postAt = now;
      fetch(`${base}coop?${q}`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body, answerMs: 15000 })
        .then(r => {
          if (r.status === 404) { stopLink(); drop('coop_on'); throw null; }       // a server without co-op
          if (!r.ok) throw new Error(`coop ${r.status}`);
          l.postMs = Date.now() - postAt;
          return r.text();
        })
        .then(reply)
        .catch(err => {
          if (err === null || l.dead) return;
          l.fails++;
          l.nextTry = Date.now() + Math.min(4000, 500 * Math.pow(2, l.fails));
          if (l.fails >= 6) drop('coop_on');
        })
        .then(() => { l.busy = false; });
    }
    // each friend's Discord picture, once: 24 x 24 RGBA for the game (/tmp/coop_av<id>)
    function avatar(id) {
      const l = L;
      if (!l || l.pics[id]) return;
      l.pics[id] = 'loading';
      fetch(`${base}avatar/${id}?${q}`)
        .then(r => { if (!r.ok) throw r.status; return r.arrayBuffer(); })
        .then(buf => {
          const px = opts.toRgba24 ? opts.toRgba24(Buffer.from(buf)) : null;
          if (!px || px.length !== 24 * 24 * 4) throw new Error('picture');
          put(`coop_av${id}`, px);
          l.pics[id] = 'done';
        })
        .catch(() => { setTimeout(() => { if (l.pics[id] === 'loading') l.pics[id] = null; }, 60000); });
    }

    every(2000, () => { if (S.conn) cloudPush(); });
    every(60000, () => getConfig());

    // ---- the end --------------------------------------------------------------------------------------
    function lineLost() {
      // (the game's process may be starting itself again: wait for the next hello, or its exit)
      cloudPush();
    }
    let endedOnce = false;
    async function ended(code) {
      if (endedOnce || S.over) return;             // (S.over: it failed, and the library was told)
      endedOnce = true;
      await cloudThen().catch(() => {});
      stopLink(true);
      finish();
      emit({ type: 'ended', game: 'crystal', code, crashed: crash.stopped });
    }
    function finish() {
      S.over = true;
      for (const t of timers) clearInterval(t);
      try { if (S.srv) S.srv.close(); } catch { /* fine */ }
    }
    S.fail = msg => {
      if (S.over) return;
      stopLink(true);
      finish();
      try { if (S.proc && S.proc.exitCode === null) S.proc.kill(); } catch { /* fine */ }
      emit({ type: 'ended', game: 'crystal', error: msg });
    };
    S.front = () => say('F', 'front');
    S.write = (name, t) => put(name, t);
    S.stop = () => {                       // the app is closing: the game saves up and closes too
      if (S.over) return;
      if (!S.proc) { S.fail(''); return; }  // (still getting ready: it doesn't start any more)
      say('X');
      setTimeout(() => { try { if (S.proc && S.proc.exitCode === null) S.proc.kill(); } catch { /* fine */ } }, 8000);
    };
    S.info = () => ({ state: S.state, channel });
    S.toast = (kind, title, body) => { if (S.conn) toast(kind, title, body); };
    return S;
  }

  return {
    launch,
    running: () => !!(session && !session.over),
    info: () => (session && !session.over ? session.info() : null),
    front: () => { if (session && !session.over) session.front(); },
    write: (name, t) => { if (session && !session.over && /^coop_pileback$/.test(name)) session.write(name, String(t)); },
    stop: () => { if (session && !session.over) session.stop(); },
    // a pop-up in the game's window (an achievement the library heard about while you play)
    toast: (kind, title, body) => { if (session && !session.over) session.toast(/^(ach|note)$/.test(kind) ? kind : 'other', String(title || '').slice(0, 120), String(body || '').slice(0, 300)); },
    logFile
  };
}

module.exports = { createCrystal, crystalRomIn, unzipGbcFiles, unzipFiles, frame, reader, CRYSTAL_SHA1 };
