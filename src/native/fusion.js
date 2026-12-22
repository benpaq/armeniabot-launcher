'use strict';
// Pokémon Infinite Fusion as a native Windows game (app build 24, 2026-12-09).
//
// Infinite Fusion IS a Windows game: its own engine (Game.exe, mkxp-z with Ruby 3.1) runs the game's real files. The
// browser version runs the same engine built for the web. So the port plays the real thing: the app downloads the game
// at the exact version the bot serves (fusionfiles.js, from the game's own GitHub) and starts Game.exe with our
// scripts beside the game's (the same ones the web version runs: co-op, LINK, duo battles, Poképile, achievements,
// skipping the title screen for the lobby's pick).
//
// Everything around the game stays the bot's own Infinite Fusion page, in a window of the app's (fusion-preload.js):
// your save slots and what to do with one (Continue, New Game, a co-op run), the saves on the bot, friends online,
// Discord pictures on name tags. The page and the game talk as they do on the web, through two files in the save
// folder (fusion/scripts/001_bridge.rb): the game appends to _net_out, the page's messages arrive in _net_in. Here
// this file carries them across. The save files the game writes go to the page, which sends them to the bot as on the
// web, so Discord, the web and this PC play the same saves.
//
// Where things are on this PC:
//   %APPDATA%\armeniabot Activities\native\fusion\game\         the game (2.4 GB) + mkxp.json + our scripts
//   %APPDATA%\armeniabot Activities\fusion-<id>-<slot>\         the save folder of one save slot (the game's
//                                                               System.data_directory: mkxp.json dataPathOrg/App)
// The page window shows while you're on your save slots and hides while you play; closing the game brings you back
// to your save slots, closing that window ends it.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { prepareFusion, isGameFolder } = require('./fusionfiles');

const GAME = 'fusion';
const SAVE_NAME = /^(?![ .])[A-Za-z0-9 _.+-]{1,64}$/;
const SCRIPT_NAME = /^[0-9]{3}_[a-z0-9_]{1,40}\.rb$/;
const PRELOAD_NAME = /^[a-z0-9_]{1,40}\.rb$/;
const ORG = 'armeniabot Activities';
// JSON with every character past ASCII written as \uXXXX
const asciiJson = v => JSON.stringify(v, null, 2).replace(/[\u007f-\uffff]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

function createFusion(opts) {
  const { server, fetch, dataDir, appData, emit = () => {}, log = console } = opts;
  const gameDir = path.join(dataDir, 'game');
  let session = null;

  const logFile = path.join(dataDir, 'fusion-native.log');
  function gameLog(line) {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      if (fs.existsSync(logFile) && fs.statSync(logFile).size > 2 * 1024 * 1024) fs.renameSync(logFile, logFile + '.old');
      fs.appendFileSync(logFile, `${new Date().toISOString().slice(11, 23)} ${line}\n`);
    } catch { /* fine */ }
  }

  function launch({ ticket }) {
    if (session && !session.over) { session.front(); return { ok: true, already: true }; }
    if (!/^[0-9a-f]{32}$/.test(String(ticket || ''))) throw new Error('No pass for Pokémon Infinite Fusion from the bot.');
    session = createSession(String(ticket));
    session.open();
    return { ok: true };
  }

  function createSession(ticket) {
    const base = `${server}/pif/`;
    const S = { over: false, proc: null, page: null, prepared: null, preparing: null, saveDir: '', seen: new Map(), inbox: [], timer: null, scan: null, copyFolder: null, status: null };
    const state = (st, extra) => emit({ type: 'state', game: GAME, state: st, ...extra });
    const toPage = (ch, ...a) => { if (S.page && !S.page.isDestroyed()) S.page.send(ch, ...a); };

    S.open = () => {
      S.page = opts.openPage(`${base}?native=1&t=${encodeURIComponent(ticket)}`, { closed: () => { if (!S.over) end('page'); } });
      state('starting', { note: 'Opening Pokémon Infinite Fusion…' });
    };
    S.owns = sender => !!(S.page && !S.page.isDestroyed() && S.page.owns(sender));

    // ---- the game's files (the first time a 2.4 GB download; later only what changed)
    function prepare() {
      if (S.prepared) { toPage('fusion:ready'); return S.prepared; }
      if (S.preparing) return S.preparing;
      let lastNote = '', lastAt = 0;
      S.preparing = (async () => {
        const r = await fetch(`${base}manifest.json`, { cache: 'no-store' });
        if (!r.ok) throw new Error(`The bot didn't give the game's file list (${r.status}).`);
        const manifest = await r.json();
        const out = await prepareFusion({ manifest, base, fetch, dir: gameDir, copyFolder: S.copyFolder, log,
          freeSpace: async d => { const st = await fs.promises.statfs(d); return st.bavail * st.bsize; },
          progress: p => {
            const mb = n => Math.round(n / 1048576);
            const note = p.step === 'copy' ? `Copying from your Infinite Fusion folder… ${p.files} files`
              : `Downloading the game (first time only)… ${(p.done / 1073741824).toFixed(2)} / ${(p.total / 1073741824).toFixed(2)} GB`;
            const now = Date.now();
            if (note !== lastNote && now - lastAt > 300) {
              lastNote = note; lastAt = now;
              toPage('fusion:status', note, p.total ? p.done / p.total : null);
              state('starting', { note, done: mb(p.done), total: mb(p.total) });
            }
          } });
        for (const n of out.notes) gameLog(`[files] ${n}`);
        gameLog(`[files] ready: version ${out.commit.slice(0, 12)}, ${out.fetched} files fetched`);
        S.prepared = out;
        state('idle', { note: '' });
        toPage('fusion:ready');
        return out;
      })();
      S.preparing.catch(err => {
        gameLog(`[files] ${err.message}`);
        toPage('fusion:fail', err.message);
        state('idle', { note: '' });
      }).finally(() => { S.preparing = null; });
      return S.preparing;
    }
    async function copyFrom() {
      const folder = await opts.pickFolder();
      if (!folder) return { ok: false };
      if (!isGameFolder(folder)) return { ok: false, error: 'That folder isn\'t an Infinite Fusion game folder (it needs Game.ini, Data and Graphics).' };
      S.copyFolder = folder;
      S.prepared = null;
      gameLog(`[files] copying from ${folder}`);
      if (S.preparing) { try { await S.preparing; } catch { /* again below */ } }
      prepare().catch(() => {});
      return { ok: true };
    }

    // ---- a start: our scripts in, the save slot's files in, Game.exe
    async function start(o) {
      if (S.starting || (S.proc && S.proc.exitCode === null)) throw new Error('The game is already running.');
      S.starting = true;
      try { return await startOnce(o); } finally { S.starting = false; }
    }
    async function startOnce(o) {
      const uid = String(o.uid || '').replace(/\D/g, '').slice(0, 25), slot = Number(o.slot);
      if (!uid || !(slot >= 1 && slot <= 20)) throw new Error('No save slot to start.');
      await prepare();
      if (S.over) throw new Error('The window was closed.');
      const rt = opts.runtime(gameDir);
      // our scripts: Data/Scripts/998_zArmenia (the game loads its script folders in order), only this start's
      const ours = path.join(gameDir, 'Data', 'Scripts', '998_zArmenia');
      fs.rmSync(ours, { recursive: true, force: true });
      fs.mkdirSync(ours, { recursive: true });
      for (const [name, text] of o.scripts || []) if (SCRIPT_NAME.test(name)) fs.writeFileSync(path.join(ours, name), text);
      // the engine's preload scripts (before any of the game's): the web one, told it runs in the real engine
      const pre = path.join(gameDir, 'armenia');
      fs.rmSync(pre, { recursive: true, force: true });
      fs.mkdirSync(pre, { recursive: true });
      const preload = [];
      for (const [name, text] of o.preload || []) {
        if (!PRELOAD_NAME.test(name)) continue;
        fs.writeFileSync(path.join(pre, name), `$armenia_native = true\n${text}`);
        preload.push(`armenia/${name}`);
      }
      // the save folder: one per save slot (mkxp-z makes %APPDATA%\<org>\<app>)
      const app = `fusion-${uid}-${slot}`;
      // (plain ASCII only: the engine guesses the file's text encoding first, and a guess it can't convert from
      // crashes it before its window opens; seen on Windows with the é of Pokémon)
      fs.writeFileSync(path.join(gameDir, 'mkxp.json'), asciiJson({
        windowTitle: 'Pokémon Infinite Fusion', dataPathOrg: ORG, dataPathApp: app, preloadScript: preload,
        enableReset: false, winResizable: true
      }));
      const saveDir = rt.saveDir ? rt.saveDir(ORG, app) : path.join(appData, ORG, app);
      fs.mkdirSync(saveDir, { recursive: true });
      // the slot's files from the page (the newest copy, the bot's or this PC's): the rest of the game's save files go
      // (a fresh start, as on the web), the engine's own settings (keybindings.mkxp1) stay
      const files = o.files || {};
      for (const name of fs.readdirSync(saveDir)) {
        const full = path.join(saveDir, name);
        let st; try { st = fs.statSync(full); } catch { continue; }
        if (!st.isFile() || /^keybindings/i.test(name)) continue;
        if (!(name in files) && (SAVE_NAME.test(name) || name.startsWith('_net'))) fs.rmSync(full, { force: true });
      }
      for (const [name, data] of Object.entries(files)) {
        if (!SAVE_NAME.test(name) || name.startsWith('_')) continue;
        fs.writeFileSync(path.join(saveDir, name), Buffer.from(data));
      }
      fs.writeFileSync(path.join(saveDir, '_armenia_boot'), String(o.boot || '{"action":"continue"}'));
      S.saveDir = saveDir;
      S.inbox = [];
      S.seen = snapshot(saveDir);
      gameLog(`---- start slot ${slot} ${new Date().toISOString()} (${Object.keys(files).length} save files)`);
      spawnGame(rt);
      return { ok: true, saveDir };
    }
    function snapshot(dir) {
      const m = new Map();
      try {
        for (const name of fs.readdirSync(dir)) {
          if (!SAVE_NAME.test(name) || name.startsWith('_')) continue;
          try { const st = fs.statSync(path.join(dir, name)); if (st.isFile()) m.set(name, `${st.size}:${Math.floor(st.mtimeMs)}`); } catch { /* gone */ }
        }
      } catch { /* none */ }
      return m;
    }
    // the save files the game wrote (or removed) since the last look: to the page, which sends them to the bot
    function scanSaves() {
      if (!S.saveDir) return;
      const now = snapshot(S.saveDir);
      for (const [name, sig] of now) {
        if (S.seen.get(name) === sig) continue;
        let data;
        try { data = fs.readFileSync(path.join(S.saveDir, name)); } catch { continue; }
        // (still being written: the next look)
        try { if (`${fs.statSync(path.join(S.saveDir, name)).size}:${Math.floor(fs.statSync(path.join(S.saveDir, name)).mtimeMs)}` !== sig) continue; } catch { continue; }
        S.seen.set(name, sig);
        gameLog(`[save] ${name} (${Math.round(data.length / 1024)} KB)`);
        toPage('fusion:save', name, new Uint8Array(data));
      }
      for (const name of [...S.seen.keys()]) if (!now.has(name)) { S.seen.delete(name); gameLog(`[save] removed ${name}`); toPage('fusion:removed', name); }
    }
    // the bridge: _net_out (the game's lines) to the page; the page's lines into _net_in once the game took the last
    function pump() {
      if (!S.saveDir) return;
      const out = path.join(S.saveDir, '_net_out'), taking = path.join(S.saveDir, '_net_out.take');
      try {
        fs.renameSync(out, taking);   // (fails while the game has it open on Windows: next time)
        const text = fs.readFileSync(taking, 'utf8');
        fs.rmSync(taking, { force: true });
        if (text) toPage('fusion:out', text);
      } catch { /* nothing new */ }
      if (S.inbox.length) {
        const inn = path.join(S.saveDir, '_net_in');
        if (!fs.existsSync(inn)) {
          try {
            fs.writeFileSync(inn + '.part', S.inbox.join(''));
            fs.renameSync(inn + '.part', inn);
            S.inbox = [];
          } catch { /* next time */ }
        }
      }
    }
    function spawnGame(rt) {
      const args = [...(rt.args || [])];
      gameLog(`[start] ${rt.exe} ${args.join(' ')}`);
      const proc = spawn(rt.exe, args, { cwd: gameDir, env: { ...process.env, ...(rt.env || {}) }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false });
      S.proc = proc;
      let lastErr = '';
      const out = d => String(d).split(/\r?\n/).filter(Boolean).forEach(l => { if (/error|exception/i.test(l)) lastErr = l; gameLog(`[out] ${l}`); });
      proc.stdout.on('data', out);
      proc.stderr.on('data', out);
      clearInterval(S.timer); clearInterval(S.scan);
      S.timer = setInterval(pump, 15);
      S.scan = setInterval(scanSaves, 1000);
      proc.on('error', err => {
        gameLog(`[start] ${err.message}`);
        if (S.proc !== proc) return;
        // (a program that never started has no exit: without this, every later start said "already running")
        S.proc = null;
        clearInterval(S.timer); clearInterval(S.scan);
        toPage('fusion:exit', -1, `The game wouldn't start: ${err.message}`);
        state('idle', { note: '' });
        if (S.page && !S.page.isDestroyed()) S.page.show();
      });
      proc.on('exit', (code, sig) => {
        gameLog(`---- the game ended (${code === null ? sig : code})`);
        if (S.proc !== proc) return;
        S.proc = null;
        pump(); scanSaves();
        clearInterval(S.timer); clearInterval(S.scan);
        const crash = code && code !== 0 ? (lastErr || `It stopped with code ${code}.`) : '';
        if (crash) emit({ type: 'crash', game: GAME, message: crash.slice(0, 300) });
        toPage('fusion:exit', code === null ? -1 : code, crash);
        state('idle', { note: '' });
        if (S.page && !S.page.isDestroyed()) S.page.show();
      });
      toPage('fusion:started');
      state('running');
      if (S.page && !S.page.isDestroyed()) S.page.hide();
    }

    S.ipc = (ch, ...a) => {
      if (ch === 'prepare') { prepare().catch(() => {}); return null; }
      if (ch === 'copy-from') return copyFrom();
      if (ch === 'start') return start(a[0] || {});
      if (ch === 'in') { const t = String(a[0] || ''); if (t) S.inbox.push(t.endsWith('\n') ? t : t + '\n'); if (S.inbox.length > 2000) S.inbox.splice(0, S.inbox.length - 2000); return null; }
      if (ch === 'pile') { emit({ type: 'pile', game: GAME, what: a[0] === 'open' ? 'open' : 'closed', nonce: String(a[1] || '') }); return null; }
      if (ch === 'page-status') { S.status = a[0] || null; emit({ type: 'status', game: GAME, status: S.status }); return null; }
      if (ch === 'close') { end('close'); return null; }
      return null;
    };
    S.front = () => { if (!(S.proc && S.proc.exitCode === null) && S.page && !S.page.isDestroyed()) S.page.show(); };
    S.toast = text => toPage('fusion:toast', String(text || ''));
    S.write = (name, text) => {
      // Poképile closed (or shown) in the library: the game hears it
      const m = /^(shown|closed) (\d+)$/.exec(String(text || ''));
      if (name === 'pileback' && m) toPage('fusion:pileback', m[1], m[2]);
    };
    function end(why) {
      if (S.over) return;
      S.over = true;
      gameLog(`[end] ${why}`);
      clearInterval(S.timer); clearInterval(S.scan);
      // (the save files the game wrote are on this PC: the next start sends the newer ones to the bot)
      try { if (S.proc && S.proc.exitCode === null) S.proc.kill(); } catch { /* gone */ }
      try { if (S.page && !S.page.isDestroyed()) S.page.close(); } catch { /* gone */ }
      if (why === 'close') emit({ type: 'close', game: GAME });
      emit({ type: 'ended', game: GAME, code: 0, crashed: false });
    }
    S.stop = () => end('stop');
    S.running = () => !!(S.proc && S.proc.exitCode === null);
    return S;
  }

  return {
    launch,
    running: () => !!(session && !session.over),
    front: () => { if (session && !session.over) session.front(); },
    write: (name, text) => { if (session && !session.over) session.write(name, text); },
    stop: () => { if (session && !session.over) session.stop(); },
    toast: (kind, title, body) => { if (session && !session.over) session.toast([title, body].filter(Boolean).join(': ')); },
    owns: sender => !!(session && !session.over && session.owns(sender)),
    ipc: (ch, ...a) => (session && !session.over ? session.ipc(ch, ...a) : null),
    logFile,
    gameDir
  };
}

module.exports = { asciiJson, createFusion, SAVE_NAME };
