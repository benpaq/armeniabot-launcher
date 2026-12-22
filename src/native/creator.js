'use strict';
// Custom Emerald as a native Windows game (2026-12-06; benpaq: "do it! make sure you can still use the creator (which
// would obviously be web)").
//
// The game is the same Lua game as on the web (gen1recomp's Gen 3 engine on LÖVE): the browser runs it with love.js,
// the PC with LÖVE 11.5 itself. Its file (game.data) comes from the bot every start (gamefiles.js), so both always
// play the same build. The Creator (MAKE) and WATCH stay web pages in the library: only PLAY is native. What the
// game's page (creator/index.html + creator-game.js) did, this file does, with the same addresses:
//   - before the start: your creations and where you put them (bundle?t=). If the starters and Birch's chaser
//     aren't made yet the game can't start: launch() says so ({ gate }) and the library opens the web page, whose
//     screen sends you to the Creator. Otherwise every picture becomes the game's 64x64 RGBA (32x64 party icon),
//     every cry its WAV, and pack.lua the table creator.lua reads, all in the game's /tmp/creator/ (in memory)
//   - the server's settings (config.json), the admins' wipe number (wipe.txt)
//   - while playing: the short notes the game shows (/tmp/creator_toast), the spectate link (watch?role=play: where
//     you are, and while someone watches about 8 small pictures a second, which the game takes of its own screen)
//   - the ROM: the ROMs folder first (a clean Pokémon Emerald .gba, or a .zip with one), else the PC's file picker
const fs = require('fs');
const path = require('path');
const net = require('net');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { prepareGame } = require('./gamefiles');
const { frame, reader, unzipFiles } = require('./crystal');

// the clean Emerald the game takes (USA/Europe)
const EMERALD_SHA1 = new Set(['f3ae088181bf583e55daf962a92bb46f4f1d07b7']);

const sleep = ms => new Promise(r => setTimeout(r, ms));
const limit = ms => new Promise(r => { setTimeout(r, ms).unref(); });      // (how long something may take: it keeps nothing open)
const sha1 = buf => crypto.createHash('sha1').update(buf).digest('hex');

async function emeraldRomIn(name, data) {
  const buf = Buffer.from(data);
  if (/\.zip$/i.test(name)) {
    for (const [inner, b] of await unzipFiles(buf, /\.gba$/i, 40 * 1024 * 1024)) if (EMERALD_SHA1.has(sha1(b))) return { name: inner, data: b };
    return null;
  }
  return EMERALD_SHA1.has(sha1(buf)) ? { name, data: buf } : null;
}

// ---- the page's creator-game.js, in Node -------------------------------------------------------------
function luaStr(s) {
  return '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/[\x00-\x1f]/g, '') + '"';
}
function toLua(v) {
  if (v === null || v === undefined) return 'nil';
  if (typeof v === 'number') return isFinite(v) ? String(v) : '0';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'string') return luaStr(v);
  if (Array.isArray(v)) return '{' + v.map(toLua).join(',') + '}';
  return '{' + Object.keys(v).map(k => (/^\d+$/.test(k) ? `[${k}]` : `[${luaStr(k)}]`) + '=' + toLua(v[k])).join(',') + '}';
}
function b64bytes(dataUrl) { return Buffer.from(String(dataUrl).split(',')[1] || '', 'base64'); }
// a picture { width, height, rgba } drawn at w x h with no smoothing (the page's canvas, imageSmoothingEnabled off)
function scaleNearest(img, w, h) {
  if (!img) return null;
  if (img.width === w && img.height === h) return Buffer.from(img.rgba);
  const out = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    const sy = Math.min(img.height - 1, Math.floor((y + 0.5) * img.height / h));
    for (let x = 0; x < w; x++) {
      const sx = Math.min(img.width - 1, Math.floor((x + 0.5) * img.width / w));
      img.rgba.copy(out, (y * w + x) * 4, (sy * img.width + sx) * 4, (sy * img.width + sx) * 4 + 4);
    }
  }
  return out;
}
// the party icon: the front picture at half size, twice (the second frame a pixel higher, like a hop)
function makeIcon(front) {
  const out = Buffer.alloc(32 * 64 * 4);
  for (let f = 0; f < 2; f++) for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
    let best = -1, bi = 0;
    for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
      const i = ((y * 2 + dy) * 64 + x * 2 + dx) * 4;
      if (front[i + 3] > best) { best = front[i + 3]; bi = i; }
    }
    const ty = y + (f === 1 ? -1 : 0) + 32 * f;
    if (ty < 32 * f || ty >= 32 * (f + 1)) continue;
    const o = (ty * 32 + x) * 4;
    out[o] = front[bi]; out[o + 1] = front[bi + 1]; out[o + 2] = front[bi + 2]; out[o + 3] = front[bi + 3] > 127 ? 255 : 0;
  }
  return out;
}
// a player's own 32x32 party picture: the same twice, the second frame a pixel higher
function hopIcon(px) {
  const out = Buffer.alloc(32 * 64 * 4);
  for (let f = 0; f < 2; f++) for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
    const ty = y - f; if (ty < 0) continue;
    const i = (y * 32 + x) * 4, o = ((ty + 32 * f) * 32 + x) * 4;
    out[o] = px[i]; out[o + 1] = px[i + 1]; out[o + 2] = px[i + 2]; out[o + 3] = px[i + 3] > 127 ? 255 : 0;
  }
  return out;
}
// the cry's loudness, one value (0-255) a frame at 60 a second, 10 seconds at most ("moves to its cry")
function cryEnvelope(bytes) {
  if (!bytes || bytes.length < 46) return null;
  const rate = bytes[24] | bytes[25] << 8 | bytes[26] << 16 | bytes[27] << 24, bits = bytes[34] | bytes[35] << 8;
  if (bits !== 8 || !rate) return null;
  let off = 12, dataOff = 44, dataLen = bytes.length - 44;
  while (off + 8 <= bytes.length) {
    const id = String.fromCharCode(bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]);
    const len = (bytes[off + 4] | bytes[off + 5] << 8 | bytes[off + 6] << 16 | bytes[off + 7] << 24) >>> 0;
    if (id === 'data') { dataOff = off + 8; dataLen = Math.min(len, bytes.length - dataOff); break; }
    off += 8 + len + (len & 1);
  }
  const per = rate / 60, n = Math.min(600, Math.ceil(dataLen / per)), raw = [];
  let peak = 1;
  for (let f = 0; f < n; f++) {
    const a = Math.floor(f * per), b = Math.min(dataLen, Math.floor((f + 1) * per));
    let sum = 0;
    for (let i = a; i < b; i++) { const v = bytes[dataOff + i] - 128; sum += v * v; }
    const rms = Math.sqrt(sum / Math.max(1, b - a));
    raw.push(rms); if (rms > peak) peak = rms;
  }
  const out = [];
  let e = 0;
  for (let j = 0; j < n; j++) { e = Math.max(raw[j] / peak, e * 0.85); out.push(Math.round(e * 255)); }
  return out;
}
// empty rows under the picture: how far down it sits in battle
function bottomGap(px) {
  for (let y = 63; y >= 0; y--) for (let x = 0; x < 64; x++) if (px[(y * 64 + x) * 4 + 3] > 127) return 63 - y;
  return 0;
}
const capWords = t => String(t || '').replace(/(^|\s)([a-z\u00e0-\u00ff])/g, (m, a, c) => a + c.toUpperCase());

// what the starters' gate still misses (the page's startMissing / startersReady)
function startMissing(bundle) {
  const byId = {};
  ((bundle && bundle.mons) || []).forEach(m => { byId[m.id] = m; });
  const s = (bundle && bundle.assign && bundle.assign.starters) || [];
  const story = (bundle && bundle.assign && bundle.assign.story) || {};
  const lineDone = id => {
    const a = byId[id], b = a && a.evos && a.evos[0] && byId[a.evos[0].to], c = b && b.evos && b.evos[0] && byId[b.evos[0].to];
    return !!c;
  };
  let starters = 0, lines = 0;
  for (let i = 0; i < 3; i++) if (byId[s[i]]) { starters++; if (lineDone(s[i])) lines++; }
  return { starters, lines, birch: !!byId[story.birch] };
}
const startersReady = b => { const m = startMissing(b); return m.starters === 3 && m.lines === 3 && m.birch; };

// the bundle -> the game's /tmp/creator/ files ({ name: Buffer }), the page's writeBundle
// decode(dataUrl) -> { width, height, rgba } | null (Electron's nativeImage)
function bundleFiles(bundle, decode) {
  const files = {};
  const pic = (url, w, h) => { if (!url) return null; let img = null; try { img = decode(url); } catch { img = null; } return img ? scaleNearest(img, w, h) : null; };
  files['creator/wipe.txt'] = Buffer.from(String(Number(bundle.wipe) || 0));
  // (gone: creations deleted in the Creator that this player's save still has. The game needs their pictures and stats
  // too: drawing a Pokémon it knows nothing about stopped it for good)
  const mons = bundle.mons || [], gone = bundle.gone || [];
  for (const m of mons.concat(gone)) {
    const f = m.files || {};
    const d = `creator/${m.id}`;
    const pics = [pic(f.front, 64, 64), pic(f.back, 64, 64), pic(f.front_shiny, 64, 64), pic(f.back_shiny, 64, 64), pic(f.icon, 32, 32)];
    ['front', 'back', 'front_shiny', 'back_shiny'].forEach((k, i) => { if (pics[i]) files[`${d}/${k}.rgba`] = pics[i]; });
    if (pics[4]) files[`${d}/icon.rgba`] = hopIcon(pics[4]);
    if (pics[0]) {
      if (!pics[4]) files[`${d}/icon.rgba`] = makeIcon(pics[0]);
      m.frontY = bottomGap(pics[0]);
    }
    if (pics[1]) m.backY = Math.max(0, bottomGap(pics[1]) - 4);
    if (f.cry) files[`${d}/cry.wav`] = b64bytes(f.cry);
    // an entrance intro (Creator build 19): a PNG strip of 240x160 frames, kept as it is; the game reads it when it
    // plays it, once, over the whole battle when this one comes out against you
    // Creator build 21: its own sound (intro.wav, played with the clip) and when it plays (introMode: "together"
    // with its entrance animation and cry, or "before" it)
    if (f.intro && m.introFrames > 0) {
      files[`${d}/intro.png`] = b64bytes(f.intro);
      if (f.introSound) files[`${d}/intro.wav`] = b64bytes(f.introSound);
      m.introSound = !!f.introSound;
    } else { m.introFrames = 0; m.introSound = false; }
  }
  const SIZES = { title: [128, 128], logo: [184, 80] };
  for (const [key, url] of Object.entries(bundle.art || {})) {
    if (!/^[a-z0-9_]{1,24}$/.test(key) || key === 'cover' || key === 'music') continue;
    const [w, h] = SIZES[key] || [64, 64];
    const px = pic(url, w, h);
    if (px) files[`creator/art/${key}.rgba`] = px;
  }
  const a = bundle.assign || {};
  const packMon = m => ({ id: m.id, name: capWords(m.name), types: m.types, abilities: m.abilities, nature: m.nature, stats: m.stats,
      moves: m.moves, growth: m.growth, catchRate: m.catchRate, expYield: m.expYield, gender: m.gender,
      category: capWords(m.category), height: Math.max(1, Math.round((+m.height || 1) * 10)), weight: Math.max(1, Math.round((+m.weight || 20) * 10)),
      credit: m.credit, blurb: m.blurb || '',
      evos: m.evos || [], frontY: m.frontY || 0, anim: m.anim == null ? null : m.anim, introFrames: m.introFrames || 0, introFps: m.introFps || 15, introSound: !!m.introSound, introMode: m.introMode === 'before' ? 'before' : 'together', backAnim: m.backAnim == null ? null : m.backAnim,
      cryEnv: m.anim === 'cry' && m.files && m.files.cry ? cryEnvelope(b64bytes(m.files.cry)) : null,
      backY: m.backY || 0,
      theme: m.hasTheme && m.theme ? { loopStart: m.theme.loopStart || 0, loopEnd: m.theme.loopEnd || 0 } : null });
  const pack = {
    owner: bundle.owner || '',
    mons: mons.map(packMon), gone: gone.map(packMon), nextId: Number(bundle.nextId) || 0,
    wild: a.wild || {}, trainers: a.trainers || {}, gifts: a.gifts || {}, starters: a.starters || [], story: a.story || {},
    trainerNames: a.names || {},
    // Creator build 22: the player's own songs (songFiles fetches the files once the game runs)
    music: Object.fromEntries(Object.entries(bundle.songs || {}).filter(([k, v]) => /^\d{1,4}$/.test(k) && v).map(([k, v]) => [k, { loopStart: v.loopStart || 0, loopEnd: v.loopEnd || 0 }]))
  };
  files['creator/pack.lua'] = Buffer.from('return ' + toLua(pack), 'utf8');
  return files;
}

// the songs to fetch (Creator build 22): battle themes first, then battle songs, then the rest -> [{ url, name, v }]
const BATTLE_SONGS = new Set([442, 470, 471, 472, 474, 475, 476, 477, 478, 479, 480, 481, 482, 483]);   // (MUS_VS_*, as the Creator's songs.js "Battles")
function songJobs(bundle) {
  const jobs = [];
  for (const m of (bundle && bundle.mons) || []) if (m.hasTheme) jobs.push({ url: `theme/${m.id}`, name: `creator/${m.id}/theme.wav`, v: (m.theme && m.theme.at) || 0, first: 0 });
  for (const [k, v] of Object.entries((bundle && bundle.songs) || {})) {
    if (!/^\d{1,4}$/.test(k)) continue;
    jobs.push({ url: `song/${k}`, name: `creator/music/${k}.wav`, v: (v && v.at) || 0, first: BATTLE_SONGS.has(Number(k)) ? 1 : 2 });
  }
  return jobs.sort((a, b) => a.first - b.first);
}

// opts (as crystal.js's, plus):
//   decodeImage(dataUrl)          -> { width, height, rgba } | null
//   encodeFrame(rgba, w, h)       -> a data: URL (JPEG) for the spectate link, or null
function createCreator(opts) {
  const { server, fetch, dataDir, shimDir } = opts;
  const log = opts.log || console;
  const emit = opts.emit || (() => {});
  const GAME = 'creator';
  fs.mkdirSync(dataDir, { recursive: true });
  let session = null;

  const logFile = path.join(dataDir, 'emerald-native.log');
  function gameLog(line) {
    try {
      if (fs.existsSync(logFile) && fs.statSync(logFile).size > 2 * 1024 * 1024) fs.renameSync(logFile, logFile + '.old');
      fs.appendFileSync(logFile, `${new Date().toISOString().slice(11, 23)} ${line}\n`);
    } catch { /* fine */ }
  }

  async function getBundle(base, q) {
    const r = await Promise.race([fetch(`${base}bundle?${q}`, { cache: 'no-store' }), limit(30000).then(() => { throw new Error('the bot didn\'t answer'); })]);
    if (!r.ok) throw new Error(`Couldn't get your creations from the bot (${r.status}).`);
    return r.json();
  }

  // -> { ok } | { gate: { starters, lines, birch } } (not ready: the web page's screen says what's missing)
  async function launch({ ticket }) {
    if (session && !session.over) { session.front(); return { ok: true, already: true }; }
    if (!/^(\d{5,25})\./.test(String(ticket || ''))) throw new Error('No pass for Custom Emerald from the bot.');
    const rt = opts.runtime();
    if (!rt || !rt.exe || !fs.existsSync(rt.exe)) throw new Error('The native engine is missing from this app. Reinstall the app, or play the web version.');
    const base = `${server}/creator/`;
    const q = `t=${encodeURIComponent(ticket)}`;
    const bundle = await getBundle(base, q);
    if (!startersReady(bundle)) return { ok: false, gate: startMissing(bundle) };
    session = createSession({ ticket: String(ticket), rt, base, q, bundle });
    session.start().catch(err => {
      log.error('[emerald] start failed:', err && err.stack || err);
      session.fail(err.message || String(err));
    });
    return { ok: true };
  }

  function createSession({ ticket, rt, base, q, bundle: firstBundle }) {
    let bundle = firstBundle;
    const uid = /^(\d+)\./.exec(ticket)[1];
    const S = { over: false, proc: null, srv: null, conn: null, state: 'starting' };
    const box = new Map();
    const text = name => (box.has(name) ? box.get(name).toString('utf8') : '');
    function put(name, data) {
      const b = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
      box.set(name, b);
      if (S.conn && !S.conn.destroyed) S.conn.write(frame('W', name, b));
    }
    function drop(name) { box.delete(name); if (S.conn && !S.conn.destroyed) S.conn.write(frame('D', name, '')); }
    function say(op, how) { if (S.conn && !S.conn.destroyed) S.conn.write(frame(op, how || '', '')); }
    const state = (st, extra) => { S.state = st; emit({ type: 'state', game: GAME, state: st, ...extra }); };
    const timers = [];
    const every = (ms, fn) => { const t = setInterval(() => { try { fn(); } catch (err) { log.error('[emerald]', err); } }, ms); timers.push(t); return t; };
    let toastN = 0;
    function toast(kind, title, body) {
      toastN++;
      const prev = text('native_toast').split('\n').filter(Boolean).slice(-4);
      put('native_toast', [...prev, `${toastN}\t${kind}\t${String(title).replace(/[\t\n]/g, ' ')}\t${String(body || '').replace(/[\t\n]/g, ' ')}`].join('\n'));
    }

    let configText = null, packFiles = null;
    // ---- the save, the same on every device: the bot's copy goes in as coop_cloud before the start, and every save
    // the game writes (coop_cloudsave) goes up. If the bot can't be asked, this PC's own save plays and nothing goes
    // up this time (blind), so an old save never lands on top of a newer one.
    let cloudText = null, blind = false, cloudUp = null, cloudBusy = null;
    let cloudAt = '', cloudFails = 0;            // (the time of the bot's save as this game last knew it)
    const savedAtOf = t => { const m = /\n  meta = \{[\s\S]*?\n    savedAt = (\d+)/.exec(t || ''); return m ? m[1] : ''; };
    async function getSave() {
      const from = Date.now();
      for (let tries = 1; ; tries++) {
        try {
          const r = await Promise.race([fetch(`${base}save?${q}`, { cache: 'no-store' }), limit(25000).then(() => { throw new Error('no answer'); })]);
          if (r.status === 200) { cloudText = await r.text(); cloudAt = savedAtOf(cloudText); return; }
          if (r.status === 204) { cloudText = ''; cloudAt = ''; return; }
          throw new Error(`HTTP ${r.status}`);
        } catch (err) {
          if (Date.now() - from >= 70000) {
            blind = true; cloudText = '';
            log.warn('[emerald] cloud save: could not get it from the bot (' + err.message + '): blind this time');
            gameLog('[cloud] could not get the save from the bot (' + err.message + '): this PC\'s save plays, nothing goes up');
            return;
          }
          if (!S.conn) state('starting', { note: 'Getting your save from the bot…' });
          await sleep(Math.min(8000, 1500 * tries));
        }
      }
    }
    function cloudPush() {
      if (blind || !box.has('coop_cloudsave')) return Promise.resolve();
      if (cloudBusy) return cloudBusy;
      const body = text('coop_cloudsave');
      if (!body || body === cloudUp) return Promise.resolve();
      // (w: the admins' wipe number this game started with, at: the bot's save as this game knows it. An older bot
      // doesn't look at them)
      const failed = why => {
        gameLog(`[cloud] couldn't send the save: ${why}`);
        if (++cloudFails === 10) toast('other', 'Your last save is on this PC but hasn\'t reached the bot yet. Still trying.', '');
      };
      cloudBusy = fetch(`${base}save?${q}&w=${Number(bundle.wipe) || 0}&at=${cloudAt}`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body })
        .then(r => {
          if (r.ok) { cloudUp = body; cloudAt = savedAtOf(body); cloudFails = 0; gameLog(`[cloud] save sent up (${body.length} bytes)`); }
          else if (r.status === 409) { blind = true; gameLog('[cloud] this run was wiped by an admin'); toast('other', 'This run was wiped by an admin. Open the game again to start fresh.', ''); }
          else failed(`the bot said ${r.status}`);
        }, err => failed(err.message))
        .then(() => { cloudBusy = null; });
      return cloudBusy;
    }
    // (leaving: the save up first, a few seconds at most)
    function cloudThen() { return Promise.race([cloudPush().then(() => cloudPush()), limit(5000)]); }
    async function getConfig() {
      try {
        const r = await fetch(`${base}config.json`, { cache: 'no-store' });
        const t = r.ok ? await r.text() : null;
        if (typeof t === 'string' && t !== configText) { configText = t; if (S.conn) put('coop_config', t); }
      } catch { /* next minute */ }
    }

    let gameDir = null;
    S.start = async () => {
      state('starting', { note: 'Getting the game files from the bot…' });
      const before = Promise.all([getConfig(), getSave()]);
      let lastNote = '';
      const prep = await prepareGame({ base, fetch, cacheDir: dataDir, shimDir, log,
        progress: p => {
          const note = p.step === 'download' ? `Downloading the game… ${Math.round(p.done / 1048576)} / ${Math.round(p.total / 1048576)} MB` : p.step === 'unpack' ? 'Unpacking the game…' : 'Getting the game files from the bot…';
          if (note !== lastNote) { lastNote = note; state('starting', { note, done: p.done, total: p.total }); }
        } });
      gameDir = prep.dir;
      state('starting', { note: 'Getting your Pokémon ready…' });
      packFiles = bundleFiles(bundle, opts.decodeImage);
      await before;
      if (S.over) return;
      await listen();
      run();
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
              connected();
              return;
            }
            if (sock !== S.conn) return;
            fromGame(op, name, data);
          });
          sock.on('data', chunk => { try { onData(chunk); } catch (err) { log.warn('[emerald] line:', err.message); sock.destroy(); } });
          sock.on('error', () => {});
          sock.on('close', () => { if (S.conn === sock) S.conn = null; });
        });
        S.srv.on('error', reject);
        S.srv.listen(0, '127.0.0.1', resolve);
      });
    }
    function run() {
      const env = { ...process.env, ARMENIABOT_BRIDGE_PORT: String(S.srv.address().port), ARMENIABOT_BRIDGE_KEY: key,
        ARMENIABOT_GAME_IDENTITY: `armeniabot-emerald-${uid}` };
      const args = [...(rt.args || []), gameDir];
      log.info('[emerald] starting', rt.exe, args.join(' '));
      gameLog(`---- start ${new Date().toISOString()} ${path.basename(gameDir)}`);
      S.proc = spawn(rt.exe, args, { cwd: gameDir, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false });
      const out = d => String(d).split(/\r?\n/).filter(Boolean).forEach(l => { if (!heard.delete(l)) gameLog(`[out] ${l}`); });
      S.proc.stdout.on('data', out);
      S.proc.stderr.on('data', out);
      S.proc.on('error', err => S.fail(`The native engine wouldn't start: ${err.message}`));
      S.proc.on('exit', (code, sig) => { gameLog(`---- the game ended (${code === null ? sig : code})`); ended(code); });
      state('running');
    }

    // a (re)start of the game: what the page handed over before LÖVE ran (its preRun), then go
    let started = 0;
    async function connected() {
      started++;
      if (started > 1) {          // the game started itself again (a page reload on the web): your newest creations
        try { bundle = await getBundle(base, q); packFiles = bundleFiles(bundle, opts.decodeImage); } catch (err) { log.warn('[emerald] bundle again:', err.message); }
        await cloudThen().catch(() => {});
        drop('coop_cloudsave');       // (before "blind" goes: what a game saved without the bot's copy never goes up)
        cloudText = null; blind = false;
        await getSave();
        drop('coop_cloudsave');
      }
      for (const [name, data] of Object.entries(packFiles)) put(name, data);
      put('coop_world', '');
      put('coop_cloud', cloudText || '');
      if (configText !== null) put('coop_config', configText);
      put('web_touch', '0');
      say('G');
      startWatch();
      songFiles(bundle).catch(err => log.warn('[emerald] songs:', err.message));
    }

    // the player's songs and battle themes, one at a time (kept in userData by their save time, so a song is fetched
    // once). A song the game asks for before it's here plays Emerald's own.
    async function songFiles(b) {
      const dir = path.join(dataDir, 'songs');
      fs.mkdirSync(dir, { recursive: true });
      for (const j of songJobs(b)) {
        if (S.over) return;
        const cache = path.join(dir, `${j.url.replace('/', '-')}-${j.v}.wav`);
        let buf = null;
        try { buf = fs.readFileSync(cache); } catch { /* not yet */ }
        for (let tries = 0; !buf && tries < 3; tries++) {
          try {
            const r = await Promise.race([fetch(`${base}${j.url}?${q}&v=${j.v}`, { cache: 'no-store' }), limit(60000).then(() => { throw new Error('no answer'); })]);
            if (!r.ok) throw new Error(`the bot said ${r.status}`);
            buf = Buffer.from(await r.arrayBuffer());
            try {
              for (const old of fs.readdirSync(dir)) if (old.startsWith(j.url.replace('/', '-') + '-')) fs.unlinkSync(path.join(dir, old));
              fs.writeFileSync(cache, buf);
            } catch { /* the cache is only a help */ }
          } catch (err) { log.warn('[emerald] song', j.url, err.message); await sleep(3000); }
        }
        if (buf && !S.over) put(j.name, buf);
      }
    }

    // ---- what the game says
    const heard = new Set();
    let crashed = false;
    function fromGame(op, name, data) {
      if (op === 'W') { box.set(name, Buffer.from(data)); changed(name); }
      else if (op === 'D') box.delete(name);
      else if (op === 'U') link(data.toString('utf8'));
      else if (op === 'Q') cloudPush();
      else if (op === 'L') {
        const t = data.toString('utf8');
        gameLog(t);
        heard.add(t);
        if (heard.size > 400) heard.delete(heard.values().next().value);
      } else if (op === 'E') {
        const t = data.toString('utf8');
        gameLog(`[error] ${t}`);
        if (!crashed) { crashed = true; emit({ type: 'crash', game: GAME, message: t.split('\n')[0].slice(0, 300) }); }
      }
    }
    function changed(name) {
      if (name === 'creator_toast') {
        const t = text('creator_toast').trim();
        drop('creator_toast');                       // (the page took it away too: the same note can come again)
        if (t) toast('other', t, '');
      } else if (name === 'creator_where') {
        W.where = text('creator_where');
      } else if (name === 'native_frame') {
        sendFrame(box.get('native_frame'));
      } else if (name === 'coop_cloudsave') {
        cloudPush();
      }
    }
    async function link(url) {
      if (!url.startsWith('pcgweb:') && !url.startsWith('native:')) return;
      const qs = new URLSearchParams(url.includes('?') ? url.slice(url.indexOf('?') + 1) : '');
      if (url.startsWith('pcgweb:cry')) fetchCry(qs.get('kind'), qs.get('key'), qs.get('to'));
      else if (url.startsWith('pcgweb:close')) {                // START > QUIT
        await cloudThen();
        S.closing = true;
        say('X');
        emit({ type: 'close', game: GAME });
      } else if (url.startsWith('pcgweb:need-rom')) needRom(qs.get('error') || '');
      else if (url.startsWith('pcgweb:pick')) pickAny(qs.get('kind') || 'rom');
      else if (url === 'native:pickrom') pickRom();
      else if (url === 'native:romfolder') { try { opts.openFolder(opts.roms.folder); } catch { /* fine */ } }
    }

    // ---- the ROM (the first start on this PC)
    let romTold = 0;
    async function needRom(problem) {
      romTold++;
      if (!problem && romTold === 1) {
        put('native_rom', 'looking\t');
        const found = await findRom();
        if (found) { giveRom(found); return; }
      }
      put('native_rom', `need\t${problem ? String(problem).replace(/[\t\n]/g, ' ') : ''}`);
      emit({ type: 'state', game: GAME, state: 'running', note: 'Waiting for your Pokémon Emerald ROM' });
    }
    async function findRom() {
      let list = [];
      try { list = await opts.roms.list(); } catch { list = []; }
      list = list.filter(r => /\.(gba|zip)$/i.test(r.name) && r.size < 64 * 1024 * 1024)
        .sort((a, b) => (/emerald/i.test(b.name) ? 1 : 0) - (/emerald/i.test(a.name) ? 1 : 0));
      for (const r of list) {
        try { const got = await emeraldRomIn(r.name, await opts.roms.read(r.name)); if (got) return got; } catch { /* next */ }
      }
      return null;
    }
    function giveRom(rom) {
      gameLog(`[rom] ${rom.name} (sha1 ${sha1(rom.data)})`);
      drop('web_progress');
      put('web_pick/first.gbc', rom.data);                   // (the web build's one name for the first ROM, any kind)
      put('native_rom', '');
    }
    async function pickRom() {
      let picked = null;
      try { picked = await opts.pickRom('rom'); } catch { picked = null; }
      if (!picked) return;
      let rom = null;
      try { rom = await emeraldRomIn(picked.name, picked.data); } catch { rom = null; }
      if (!rom) { put('native_rom', 'need\tThat isn\'t a clean Pokémon Emerald ROM (USA/Europe, a .gba dump of the cartridge, not a hack).'); return; }
      giveRom(rom);
    }
    async function pickAny(kind) {
      let picked = null;
      try { picked = await opts.pickRom(kind); } catch { picked = null; }
      if (!picked) return;
      const name = String(picked.name || 'picked').replace(/[^\w.-]+/g, '_').slice(-80) || 'picked';
      put(`web_pick/${name}`, Buffer.from(picked.data));
      put('web_pick/ready', name);
    }

    // ---- cries the game asks for (newer Pokémon's own, into its save folder), as the page did
    const cryWanted = new Set();
    async function fetchCry(kind, key, to) {
      if (!/^(gba|legacy|latest)$/.test(kind || '') || !/^[a-z0-9_]+$/.test(key || '') || typeof to !== 'string') return;
      const root = path.resolve(opts.saveRoot());
      const full = path.resolve(to);
      const low = s => (process.platform === 'win32' ? s.toLowerCase() : s);
      if (!low(full).startsWith(low(root + path.sep)) || to.includes('..') || cryWanted.has(full)) return;
      cryWanted.add(full);
      try {
        const r = await fetch(`${base}cries/${kind}/${key}`);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const buf = Buffer.from(await r.arrayBuffer());
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full + '.part', buf);
        fs.renameSync(full + '.part', full);
      } catch (err) { log.warn(`[emerald] cry ${kind}/${key}: ${err.message}`); }
    }

    // ---- spectate: where you are, and pictures of the game while anyone watches (the page's startPlayer)
    const W = { ws: null, watchers: 0, tries: 0, where: '', sentWhere: null, timer: null, snap: 0, dead: false, retry: null };
    function startWatch() {
      if (W.ws || W.dead || !opts.WebSocket) return;
      const url = new URL(`${base}watch?role=play&${q}`);
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      let sock;
      try { sock = new opts.WebSocket(url.toString(), { headers: { 'User-Agent': opts.userAgent || 'armeniabot Activities', Origin: new URL(server).origin } }); } catch { return watchRetry(); }
      W.ws = sock;
      sock.onopen = () => { W.tries = 0; W.sentWhere = null; };
      sock.onmessage = e => {
        let d = null;
        try { d = JSON.parse(typeof e.data === 'string' ? e.data : ''); } catch { return; }
        if (d && typeof d.watchers === 'number') {
          W.watchers = d.watchers;
          clearInterval(W.timer);
          W.timer = W.watchers > 0 ? setInterval(() => { W.snap++; put('native_snap', String(W.snap)); }, 125) : null;
        }
      };
      sock.onclose = e => {
        if (W.ws !== sock) return;
        W.ws = null; W.watchers = 0; clearInterval(W.timer); W.timer = null;
        if (!(e && e.code === 4000)) return watchRetry();
        // 4000: this player opened the game somewhere else (both would go on saving over each other without a word)
        toast('other', 'Custom Emerald is open in another window or device too. Whichever saves last is the save you keep.', '');
      };
      sock.onerror = () => { try { sock.close(); } catch { /* gone */ } };
    }
    function watchRetry() {
      if (W.dead) return;
      W.tries++;
      clearTimeout(W.retry);
      W.retry = setTimeout(startWatch, Math.min(30000, 1000 * Math.pow(2, Math.min(W.tries, 5))));
    }
    // the game's picture of its own screen: "<w> <h>\n" + RGBA, made a small JPEG
    function sendFrame(buf) {
      if (!buf || !W.ws || W.ws.readyState !== 1 || W.watchers < 1) return;
      if ((W.ws.bufferedAmount || 0) > 64 * 1024) return;      // a slow link: skip a picture rather than pile up
      const nl = buf.indexOf(10);
      const m = nl > 0 && /^(\d+) (\d+)$/.exec(buf.subarray(0, nl).toString('utf8'));
      if (!m) return;
      const w = +m[1], h = +m[2], px = buf.subarray(nl + 1);
      if (px.length !== w * h * 4) return;
      let url = null;
      try { url = opts.encodeFrame ? opts.encodeFrame(px, w, h) : null; } catch { url = null; }
      if (!url) return;
      const msg = { frame: url };
      if (W.where !== W.sentWhere) { msg.where = W.where; W.sentWhere = W.where; }
      try { W.ws.send(JSON.stringify(msg)); } catch { /* gone */ }
    }
    every(3000, () => {
      if (W.ws && W.ws.readyState === 1 && W.where !== W.sentWhere) { W.sentWhere = W.where; try { W.ws.send(JSON.stringify({ where: W.where })); } catch { /* gone */ } }
    });
    every(60000, () => getConfig());
    every(2000, () => { if (S.conn) cloudPush(); });

    // ---- the end
    let endedOnce = false;
    async function ended(code) {
      if (endedOnce || S.over) return;             // (S.over: it failed, and the library was told)
      endedOnce = true;
      await cloudThen().catch(() => {});
      finish();
      emit({ type: 'ended', game: GAME, code, crashed });
    }
    function finish() {
      S.over = true;
      W.dead = true;
      clearInterval(W.timer); clearTimeout(W.retry);
      try { if (W.ws) W.ws.close(); } catch { /* gone */ }
      for (const t of timers) clearInterval(t);
      try { if (S.srv) S.srv.close(); } catch { /* fine */ }
    }
    S.fail = msg => {
      if (S.over) return;
      finish();
      try { if (S.proc && S.proc.exitCode === null) S.proc.kill(); } catch { /* fine */ }
      emit({ type: 'ended', game: GAME, error: msg });
    };
    S.front = () => say('F', 'front');
    S.stop = () => {
      if (S.over) return;
      if (!S.proc) { S.fail(''); return; }  // (still getting ready: it doesn't start any more)
      say('X');
      setTimeout(() => { try { if (S.proc && S.proc.exitCode === null) S.proc.kill(); } catch { /* fine */ } }, 8000);
    };
    S.info = () => ({ state: S.state });
    S.toast = (kind, title, body) => { if (S.conn) toast(kind, title, body); };
    return S;
  }

  return {
    launch,
    running: () => !!(session && !session.over),
    info: () => (session && !session.over ? session.info() : null),
    front: () => { if (session && !session.over) session.front(); },
    write: () => {},
    stop: () => { if (session && !session.over) session.stop(); },
    toast: (kind, title, body) => { if (session && !session.over) session.toast(/^(ach|note)$/.test(kind) ? kind : 'other', String(title || '').slice(0, 120), String(body || '').slice(0, 300)); },
    logFile
  };
}

module.exports = { createCreator, emeraldRomIn, bundleFiles, songJobs, startMissing, startersReady, toLua, cryEnvelope, scaleNearest, EMERALD_SHA1 };
