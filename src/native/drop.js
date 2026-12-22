'use strict';
// Gold Guy Drop as a native Windows game (2026-12-09; benpaq: "make sure you're making the native PC port alongside").
//
// The game is Techmino (26F Studio, LGPLv3), a LÖVE game made for desktops, with armeniabot's changes: the browser
// runs it with love.js, the PC with LÖVE 11.5 itself. Its one file (game.data on the bot is the game's .love) comes
// from the bot every start (gamefiles.js), so both always play the same build. It needs no native layer of the app's:
// it already runs on LÖVE as it is, and its parts/ggd.lua talks to the app itself when ARMENIABOT_BRIDGE_PORT is set.
//
// What the game's page (drop/index.html) does, this file does, with the same addresses on the bot:
//   - the save folder (%APPDATA%\LOVE\armeniabot-drop-<id>) is the cloud save: GET api/save before the start (the
//     newer one wins: the bot's `at` against the one this PC last had), POST api/save when it changes and at the end
//   - the music (api/music: the bot's games/drop/drop/music/ folder) is listed in ggd_music.json; the game asks for one
//     track at a time ({type:'track', id}) and gets it as ggd_music/<n>.<ext> + ggd_track.json {id, file}
//   - the custom sounds (api/sounds: neegy, first) go into the save folder as ggd_sounds/<name>.<ext>
//   - what the game says (lines "GGD:{json}" over the bridge): score -> api/score, then the leaderboard (api/board)
//     into ggd_board.json for the game's LEADERBOARD screen; a new #1 -> ggd_cmd.json {do:'first'} (the game plays
//     the #1 sound); board -> api/board; back -> the library
//   - versus (2.7): {type:'vs', op} -> api/vs about 8 times a second while it's on, answers in ggd_vs.json (as the page)
const fs = require('fs');
const path = require('path');
const net = require('net');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { prepareGame } = require('./gamefiles');
const { frame, reader } = require('./crystal');

const sleep = ms => new Promise(r => setTimeout(r, ms));
// files of the save folder that are the app's own, never part of the cloud save (the page skips the same)
const NOT_SAVED = /^(ggd_board\.json|ggd_cmd\.json|ggd_env\.json|ggd_size\.json|ggd_music\.json|ggd_track\.json|ggd_vs\.json|ggd_music\/|ggd_sounds\/|__temp)/;
const SAVE_FILE_MAX = 2 * 1024 * 1024;
const SAVE_PATH = /^[\w .()+-]+(\/[\w .()+-]+)*$/;

// every file of the save folder: [{ rel, full, size, mtime }]
function walkSave(dir, base = '', out = []) {
  let names;
  try { names = fs.readdirSync(path.join(dir, base), { withFileTypes: true }); } catch { return out; }
  for (const e of names) {
    const rel = base ? `${base}/${e.name}` : e.name;
    const full = path.join(dir, rel);
    if (e.isDirectory()) walkSave(dir, rel, out);
    else if (e.isFile() && !NOT_SAVED.test(rel)) {
      let st;
      try { st = fs.statSync(full); } catch { continue; }
      if (st.size <= SAVE_FILE_MAX) out.push({ rel, full, size: st.size, mtime: Math.floor(st.mtimeMs) });
    }
  }
  return out;
}
const signature = list => list.map(f => `${f.rel}:${f.size}:${f.mtime}`).sort().join('|');

// the bot's save ({ at, files: { rel: base64 } }) into the folder: files it doesn't have were removed elsewhere
function writeCloud(dir, cloud) {
  const files = (cloud && cloud.files) || {};
  const have = walkSave(dir);
  for (const [rel, b64] of Object.entries(files)) {
    if (!SAVE_PATH.test(rel) || rel.split('/').some(p => p === '.' || p === '..') || NOT_SAVED.test(rel)) continue;
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, Buffer.from(String(b64), 'base64'));
  }
  for (const f of have) if (!(f.rel in files)) { try { fs.rmSync(f.full, { force: true }); } catch { /* fine */ } }
}

// opts:
//   server, fetch(url, o)       the bot and Electron's net.fetch
//   dataDir                      the app's own folder for this game (packages, the unpacked game, the log)
//   runtime()                    -> { exe, args } (love.exe)
//   saveRoot()                   LÖVE's folder of save folders (lovesaves.js)
//   oldSaveRoot()                where the app looked for it before build 58, or null
//   emit(ev), log
function createDrop(opts) {
  const { server, fetch, dataDir } = opts;
  const log = opts.log || console;
  const emit = opts.emit || (() => {});
  const GAME = 'drop';
  fs.mkdirSync(dataDir, { recursive: true });
  let session = null;

  const logFile = path.join(dataDir, 'drop-native.log');
  function gameLog(line) {
    try {
      if (fs.existsSync(logFile) && fs.statSync(logFile).size > 1024 * 1024) fs.renameSync(logFile, logFile + '.old');
      fs.appendFileSync(logFile, `${new Date().toISOString().slice(11, 23)} ${line}\n`);
    } catch { /* fine */ }
  }

  async function launch({ ticket }) {
    if (session && !session.over) { session.front(); return { ok: true, already: true }; }
    if (!/^(\d{5,25})\./.test(String(ticket || ''))) throw new Error('No pass for Gold Guy Drop from the bot.');
    const rt = opts.runtime();
    if (!rt || !rt.exe || !fs.existsSync(rt.exe)) throw new Error('The native engine is missing from this app. Reinstall the app, or play the web version.');
    session = createSession({ ticket: String(ticket), rt });
    session.start().catch(err => {
      log.error('[drop] start failed:', err && err.stack || err);
      session.fail(err.message || String(err));
    });
    return { ok: true };
  }

  function createSession({ ticket, rt }) {
    const uid = /^(\d+)\./.exec(ticket)[1];
    const base = `${server}/drop/`;
    let pass = ticket;                             // (the bot gives the next one when this one is half used up: api/live)
    const api = call => `${base}api/${call}?t=${encodeURIComponent(pass)}`;
    const identity = `armeniabot-drop-${uid}`;
    const saveDir = path.join(opts.saveRoot(), identity);
    const atFile = path.join(dataDir, `cloud-at-${uid}.json`);
    const S = { over: false, proc: null, srv: null, conn: null, state: 'starting' };
    const state = (st, extra) => { S.state = st; emit({ type: 'state', game: GAME, state: st, ...extra }); };
    const timers = [];
    const every = (ms, fn) => { const t = setInterval(() => { try { fn(); } catch (err) { log.error('[drop]', err); } }, ms); timers.push(t); return t; };
    const withTimeout = (p, ms) => Promise.race([p, new Promise((_, no) => { setTimeout(() => no(new Error('the bot didn\'t answer')), ms).unref(); })]);

    // ---- the cloud save
    let blind = false, lastSig = null, busy = null, localNewest = false;
    const myAt = () => { try { return Number(JSON.parse(fs.readFileSync(atFile, 'utf8')).at) || 0; } catch { return 0; } };
    const setAt = at => { try { fs.writeFileSync(atFile, JSON.stringify({ at })); } catch { /* fine */ } };
    // (Linux, before build 58: the bot's save went into a folder the game never read, and this app still noted down
    // that it had it. So once: the bot's save is taken if there is one, and what was played here is kept aside.)
    function leaveOldFolder() {
      const root = opts.oldSaveRoot && opts.oldSaveRoot();
      const old = root && path.join(root, identity);
      if (!old || path.resolve(old) === path.resolve(saveDir) || !fs.existsSync(old)) return;
      try {
        if (walkSave(saveDir).length) fs.cpSync(saveDir, path.join(dataDir, `kept-${uid}-${Date.now()}`), { recursive: true });
        fs.rmSync(atFile, { force: true });
        fs.renameSync(old, `${old}-old-${Date.now()}`);
        gameLog('[cloud] the save folder moved to where the game keeps it');
      } catch (err) { gameLog(`[cloud] the old save folder: ${err.message}`); }
    }
    async function pullSave() {
      try {
        const r = await withTimeout(fetch(api('save'), { cache: 'no-store' }), 25000);
        if (r.status === 204) { leaveOldFolder(); localNewest = true; gameLog('[cloud] nothing on the bot yet'); return; }
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const c = await r.json();
        if (c && c.at && c.files) leaveOldFolder();
        if (c && c.at && c.files && c.at > myAt()) {
          writeCloud(saveDir, c);
          setAt(c.at);
          gameLog(`[cloud] the bot's save is newer: ${Object.keys(c.files).length} files in`);
        } else { localNewest = true; gameLog('[cloud] this PC\'s save is the newest'); }
      } catch (err) {
        blind = true;
        gameLog(`[cloud] couldn't get the save from the bot (${err.message}): this PC's save plays, nothing goes up`);
      }
    }
    function pushSave() {
      if (blind || busy) return busy || Promise.resolve();
      const list = walkSave(saveDir);
      const sig = signature(list);
      if (sig === lastSig) return Promise.resolve();
      // (the first look: what just came down from the bot needn't go back up; a newer save of this PC's does)
      if (lastSig === null && (!localNewest || !list.length)) { lastSig = sig; return Promise.resolve(); }
      const files = {};
      for (const f of list) { try { files[f.rel] = fs.readFileSync(f.full).toString('base64'); } catch { /* gone */ } }
      busy = fetch(api('save'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ files }) })
        .then(async r => {
          if (!r.ok) { gameLog(`[cloud] the bot said ${r.status}`); return; }
          const j = await r.json().catch(() => ({}));
          lastSig = sig;
          if (j.at) setAt(j.at);
          gameLog(`[cloud] save sent up (${Object.keys(files).length} files)`);
        }, err => gameLog(`[cloud] couldn't send the save: ${err.message}`))
        .then(() => { busy = null; });
      return busy;
    }
    const pushThen = () => Promise.race([pushSave().then(() => pushSave()), sleep(8000)]);

    // ---- files the game reads
    function writeIn(name, data) {
      try {
        const full = path.join(saveDir, name);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full + '.part', data);
        fs.renameSync(full + '.part', full);
      } catch (err) { log.warn(`[drop] ${name}: ${err.message}`); }
    }
    async function getSounds() {
      const dir = path.join(saveDir, 'ggd_sounds');
      const keep = new Set();
      try {
        const r = await withTimeout(fetch(api('sounds'), { cache: 'no-store' }), 15000);
        const j = r.ok ? await r.json() : { sounds: [] };
        for (const s of (j.sounds || [])) {
          const name = path.basename(String(s.file || ''));
          if (!/^(neegy|first)\.(ogg|mp3|wav|flac)$/.test(name)) continue;
          const got = await fetch(`${base}sounds/${name}?v=${encodeURIComponent(s.v || '')}`);
          if (!got.ok) continue;
          writeIn(`ggd_sounds/${name}`, Buffer.from(await got.arrayBuffer()));
          keep.add(name);
        }
      } catch (err) { gameLog(`[sounds] ${err.message}`); return; }
      try { for (const n of fs.readdirSync(dir)) if (!keep.has(n)) fs.rmSync(path.join(dir, n), { force: true }); } catch { /* none */ }
    }
    // music: the list now, each track when the game asks for it (it keeps the last 3 files: the one playing stays)
    const music = new Map();
    let musicN = 0;
    const musicKept = [];
    async function getMusic() {
      const dir = path.join(saveDir, 'ggd_music');
      try { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(path.join(saveDir, 'ggd_track.json'), { force: true }); } catch { /* none */ }
      const out = [];
      try {
        const r = await withTimeout(fetch(api('music'), { cache: 'no-store' }), 15000);
        const j = r.ok ? await r.json() : { tracks: [] };
        for (const t of (j.tracks || [])) {
          if (!t || typeof t.id !== 'string' || typeof t.file !== 'string' || !/^music\/[^/]+\.(mp3|ogg|wav|flac)$/i.test(t.file)) continue;
          music.set(t.id, t);
          out.push({ id: t.id, title: String(t.title || t.id) });
        }
      } catch (err) { gameLog(`[music] ${err.message}`); }
      writeIn('ggd_music.json', JSON.stringify({ tracks: out }));
    }
    async function giveTrack(id) {
      const t = music.get(String(id));
      try {
        if (!t) throw new Error('no such track');
        const r = await withTimeout(fetch(`${base}${t.file}?v=${encodeURIComponent(t.v || '')}`), 60000);
        if (!r.ok) throw new Error(`the bot said ${r.status}`);
        const ext = /\.(mp3|ogg|wav|flac)$/i.exec(t.file)[1].toLowerCase();
        const name = `ggd_music/${++musicN}.${ext}`;
        writeIn(name, Buffer.from(await r.arrayBuffer()));
        musicKept.push(name);
        while (musicKept.length > 3) { try { fs.rmSync(path.join(saveDir, musicKept.shift()), { force: true }); } catch { /* gone */ } }
        writeIn('ggd_track.json', JSON.stringify({ id: t.id, file: name }));
      } catch (err) {
        gameLog(`[music] ${id}: ${err.message}`);
        writeIn('ggd_track.json', JSON.stringify({ id: String(id), file: '', error: true }));
      }
    }

    let cmdN = 0;
    const tellGame = c => writeIn('ggd_cmd.json', JSON.stringify({ ...c, n: `${++cmdN}-${Date.now()}` }));
    async function board() {
      try {
        const r = await withTimeout(fetch(api('board'), { cache: 'no-store' }), 15000);
        writeIn('ggd_board.json', JSON.stringify(await r.json()));
      } catch { writeIn('ggd_board.json', JSON.stringify({ error: 'offline', modes: [], overall: [] })); }
    }
    // Finished games wait in a file until the bot has them: one that ended while the bot was restarting, or just before
    // the game was closed, was lost. (g: the bot counts each game once, also when only its answer got lost)
    const scoresFile = path.join(dataDir, `scores-${uid}.json`);
    let scoreQ = [], sending = null;
    try { const l = JSON.parse(fs.readFileSync(scoresFile, 'utf8')); if (Array.isArray(l)) scoreQ = l; } catch { /* none waiting */ }
    const keepScores = () => { try { fs.writeFileSync(scoresFile, JSON.stringify(scoreQ)); } catch { /* fine */ } };
    function score(d) {
      scoreQ.push({ ...d, g: crypto.randomBytes(8).toString('hex') });
      if (scoreQ.length > 50) scoreQ.shift();
      keepScores();
      return sendScores();
    }
    function sendScores() {
      if (sending || !scoreQ.length) return sending || Promise.resolve();
      sending = (async () => {
        while (scoreQ.length) {
          const d = scoreQ[0];
          const r = await withTimeout(fetch(api('score'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(d) }), 15000);
          if (!r.ok && r.status !== 400) throw new Error(`HTTP ${r.status}`);     // (400: not one it can count)
          const j = r.ok ? await r.json() : {};
          scoreQ = scoreQ.filter(x => x !== d);
          keepScores();
          gameLog(`[score] ${d.mode}: ${j.better ? 'new best' : 'not better'}, #${j.place} of ${j.of}`);
          if (j.first) tellGame({ do: 'first', text: `You're #1 in ${d.title}!` });
        }
      })().catch(err => gameLog(`[score] couldn't send it, trying again soon: ${err.message}`))
        .then(() => { sending = null; pushSave(); return board(); });
      return sending;
    }
    // "playing now" in the library, and the next pass
    async function live() {
      const r = await withTimeout(fetch(api('live'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }), 15000);
      const j = r.ok ? await r.json() : {};
      if (typeof j.t === 'string' && j.t.startsWith(`${uid}.`)) pass = j.t;
    }

    S.start = async () => {
      state('starting', { note: 'Getting the game files from the bot…' });
      fs.mkdirSync(saveDir, { recursive: true });
      const before = Promise.all([pullSave(), getSounds(), getMusic()]);
      let lastNote = '';
      const prep = await prepareGame({ base, fetch, cacheDir: dataDir, shimDir: [], log,
        progress: p => {
          const note = p.step === 'download' ? `Downloading the game… ${Math.round(p.done / 1048576)} / ${Math.round(p.total / 1048576)} MB` : p.step === 'unpack' ? 'Unpacking the game…' : 'Getting the game files from the bot…';
          if (note !== lastNote) { lastNote = note; state('starting', { note, done: p.done, total: p.total }); }
        } });
      const love = path.join(prep.dir, 'game.love');
      if (!fs.existsSync(love)) throw new Error('The bot\'s Gold Guy Drop has no game.love in it.');
      state('starting', { note: 'Getting your save from the bot…' });
      await before;
      try { fs.rmSync(path.join(saveDir, 'ggd_cmd.json'), { force: true }); } catch { /* none */ }
      await board();
      pushSave();                                    // (remembers what's there now)
      if (S.over) return;
      await listen();
      run(love, prep.dir);
    };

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
              return;
            }
            if (sock !== S.conn) return;
            if (op === 'L') fromGame(data.toString('utf8'));
          });
          sock.on('data', chunk => { try { onData(chunk); } catch (err) { log.warn('[drop] line:', err.message); sock.destroy(); } });
          sock.on('error', () => {});
          sock.on('close', () => { if (S.conn === sock) S.conn = null; });
        });
        S.srv.on('error', reject);
        S.srv.listen(0, '127.0.0.1', resolve);
      });
    }
    function run(love, cwd) {
      const env = { ...process.env, ARMENIABOT_BRIDGE_PORT: String(S.srv.address().port), ARMENIABOT_BRIDGE_KEY: key,
        ARMENIABOT_GAME_IDENTITY: identity };
      const args = [...(rt.args || []), love];
      log.info('[drop] starting', rt.exe, args.join(' '));
      gameLog(`---- start ${new Date().toISOString()} ${path.basename(cwd)}`);
      S.proc = spawn(rt.exe, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false });
      let errText = '';
      const out = d => String(d).split(/\r?\n/).filter(Boolean).forEach(l => {
        gameLog(`[out] ${l}`);
        if (/^Error\b|stack traceback/.test(l) || errText) errText = (errText + '\n' + l).slice(-2000);
      });
      S.proc.stdout.on('data', out);
      S.proc.stderr.on('data', out);
      S.proc.on('error', err => S.fail(`The native engine wouldn't start: ${err.message}`));
      S.proc.on('exit', (code, sig) => {
        gameLog(`---- the game ended (${code === null ? sig : code})`);
        if (code && errText && !crashed) { crashed = true; emit({ type: 'crash', game: GAME, message: errText.trim().split('\n')[0].slice(0, 300) }); }
        ended(code);
      });
      state('running');
    }

    // ---- versus (as the page does it): the game's {type:'vs'} lines <-> api/vs, answers in ggd_vs.json
    const VS = { on: false, k: '', op: null, conf: '{}', m: null, out: [], since: 0, chunks: [], fin: null, n: 0, busy: false, fails: 0, last: null, timer: null };
    function vsWrite(r) {
      VS.n++;
      const o = { n: VS.n, k: VS.k, state: r.state, waiting: r.waiting, want: r.want, m: r.m, chunks: VS.chunks, oppFin: r.oppFin, oppLeft: r.oppLeft, youLeft: r.youLeft, rematch: r.rematch, err: r.err };
      VS.last = o;
      writeIn('ggd_vs.json', JSON.stringify(o));
    }
    async function vsTick() {
      if (!VS.on || VS.busy || S.over) return;
      VS.busy = true;
      const sentOp = VS.op;
      const k = VS.k;
      const body = { op: VS.op || 'poll', k, m: VS.m || undefined, since: VS.since, out: VS.out.slice(0, 200), fin: VS.fin || undefined };
      if (sentOp === 'join' || sentOp === 'rematch') body.conf = VS.conf;
      try {
        const res = await withTimeout(fetch(api('vs'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), 8000);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const r = await res.json();
        VS.fails = 0;
        // (an answer about the match before this search: taking it for the new one started the old match again)
        if (!VS.on || VS.k !== k) return;
        if (sentOp && VS.op === sentOp) VS.op = null;
        if (r.m && r.m.id !== VS.m) { VS.m = r.m.id; VS.since = 0; VS.chunks = []; gameLog(`[vs] match ${r.m.id}`); }
        if (typeof r.got === 'number') VS.out = VS.out.filter(c => c.i > r.got);
        for (const c of r.chunks || []) if (c.i === VS.since + 1) { VS.chunks.push(c); VS.since = c.i; }
        vsWrite(r);
      } catch (err) {
        VS.fails++;
        if (VS.on && VS.fails % 25 === 0) { if (VS.fails === 25) gameLog(`[vs] can't reach the bot: ${err.message}`); vsWrite({ ...(VS.last || { state: 'queue' }), err: 'offline' }); }
      } finally { VS.busy = false; }
    }
    function vsStop() {
      VS.on = false; VS.m = null; VS.out = []; VS.chunks = [];
      if (VS.timer) { clearInterval(VS.timer); VS.timer = null; }
    }
    function vsCmd(d) {
      if (d.op === 'join' || d.op === 'rematch') {
        Object.assign(VS, { on: true, k: String(d.k || ''), op: d.op, conf: String(d.conf || '{}'), m: null, out: [], since: 0, chunks: [], fin: null, fails: 0 });
        vsWrite({ state: 'queue' });
        if (!VS.timer) { VS.timer = setInterval(vsTick, 120); timers.push(VS.timer); }
        vsTick();
      } else if (d.op === 'out') {
        if (VS.on) VS.out.push({ i: Number(d.i), d: String(d.d || '') });
      } else if (d.op === 'got') {
        VS.chunks = VS.chunks.filter(c => c.i > Number(d.n));
      } else if (d.op === 'fin') {
        VS.fin = String(d.fin || 'lose');
      } else if (d.op === 'leave') {
        if (VS.on) fetch(api('vs'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ op: 'leave', k: VS.k }) }).catch(() => {});
        vsStop();
        vsWrite({ state: 'off' });
      }
    }

    let crashed = false;
    function fromGame(line) {
      if (!line.startsWith('GGD:')) { gameLog(line); return; }
      let d;
      try { d = JSON.parse(line.slice(4)); } catch { return; }
      if (!d || typeof d !== 'object') return;
      if (d.type === 'score') score(d);
      else if (d.type === 'board') board();
      else if (d.type === 'track') giveTrack(d.id);
      else if (d.type === 'vs') vsCmd(d);
      else if (d.type === 'back') { S.backed = true; emit({ type: 'library', game: GAME }); }
      else if (d.type === 'hello') gameLog(`[game] hello, saves in ${d.save || '?'}`);
    }

    every(15000, () => { if (S.conn) pushSave(); });
    every(10000, () => { if (S.conn) sendScores(); });
    every(30000, () => { if (S.conn) live().catch(() => {}); });

    let endedOnce = false;
    async function ended(code) {
      if (endedOnce || S.over) return;             // (S.over: it failed, and the library was told)
      endedOnce = true;
      if (VS.on) { fetch(api('vs'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ op: 'leave', k: VS.k }) }).catch(() => {}); vsStop(); }
      await Promise.race([sendScores(), sleep(6000)]).catch(() => {});
      await pushThen().catch(() => {});
      finish();
      emit({ type: 'ended', game: GAME, code, crashed });
    }
    function finish() {
      S.over = true;
      for (const t of timers) clearInterval(t);
      try { if (S.srv) S.srv.close(); } catch { /* fine */ }
    }
    S.fail = msg => {
      if (S.over) return;
      finish();
      try { if (S.proc && S.proc.exitCode === null) S.proc.kill(); } catch { /* fine */ }
      emit({ type: 'ended', game: GAME, error: msg });
    };
    S.front = () => { /* LÖVE has no way to be brought forward from outside; the window is the player's */ };
    S.stop = () => {
      if (S.over) return;
      if (!S.proc) { S.fail(''); return; }       // (still getting ready: it doesn't start any more)
      try { if (S.proc.exitCode === null) S.proc.kill(); } catch { /* fine */ }
    };
    S.info = () => ({ state: S.state });
    return S;
  }

  return {
    launch,
    running: () => !!(session && !session.over),
    info: () => (session && !session.over ? session.info() : null),
    front: () => { if (session && !session.over) session.front(); },
    write: () => {},
    stop: () => { if (session && !session.over) session.stop(); },
    toast: () => {},
    logFile
  };
}

module.exports = { createDrop, walkSave, writeCloud, signature, NOT_SAVED };
