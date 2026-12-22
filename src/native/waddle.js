'use strict';
// Club Penguin (Waddle Forever) as a native Windows game (app build 24, 2026-12-09).
//
// Club Penguin is Flash. On the web and in Discord its page plays it with Ruffle's WebAssembly build inside the
// browser; here it plays on Ruffle's own Windows program (ruffle.exe, the same emulator built for the desktop:
// scripts/fetch-ruffle.js), in its own window, with no browser at all. The island itself stays on the bot (its Waddle
// Forever server), so your penguin, coins, clothes, igloo, puffles and stamps are the same ones as on the web: they
// were always kept there, never in the browser.
//
// The game expects a Waddle Forever server on this PC, the way the original Waddle Forever app runs it. So the app
// stands in for one:
//   - an HTTP server on 127.0.0.1 (any free port) that hands the game its files: each one comes from the bot's /cp/
//     (the same files the web page plays), and the game files (SWFs, sounds, the bot says "public, max-age") are kept
//     on this PC (%APPDATA%\armeniabot Activities\native\waddle\cache), so later starts and rooms load from the disk
//   - the game's two sockets (login and world, 127.0.0.1:24106 and :24107 on a normal bot, read from the bot's page),
//     each one carried to the bot's WebSockets (/cp/ws/login, /cp/ws/world) with the player's pass, exactly what the
//     web page's Ruffle does; the pass is what makes it your own penguin, with no login screen
const fs = require('fs');
const path = require('path');
const http = require('http');
const net = require('net');
const crypto = require('crypto');
const { spawn } = require('child_process');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const GAME = 'waddle';
const CACHE_MAX = 2 * 1024 * 1024 * 1024;     // the kept game files: the oldest go past 2 GB
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost']);
const MOVIE_ALIAS = '/Club%20Penguin';

// what the bot's Club Penguin page says (games/waddle/waddle/compiled/server/file-server/overriders/index.html.js):
// the movie it plays, its flashvars, and the sockets Ruffle carries to the bot ({ host, port, path } with path
// relative to /cp/). Anything missing falls back to what Waddle Forever 1.5.1 serves.
function parsePage(html) {
  html = String(html || '');
  const unent = v => v.replace(/&(amp|quot|#39|apos|lt|gt);/g, (_, e) => ({ amp: '&', quot: '"', '#39': "'", apos: "'", lt: '<', gt: '>' })[e]);
  const attr = (tag, name) => { const m = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i').exec(tag); return m ? unent(m[2] !== undefined ? m[2] : m[3]) : null; };
  let movie = null, flashvars = '';
  const obj = /<object\b[^>]*>/i.exec(html);
  if (obj) movie = attr(obj[0], 'data');
  if (!movie) { const emb = /<embed\b[^>]*>/i.exec(html); if (emb) { movie = attr(emb[0], 'src'); flashvars = attr(emb[0], 'flashvars') || ''; } }
  for (const p of html.match(/<param\b[^>]*>/gi) || []) {
    const n = (attr(p, 'name') || '').toLowerCase();
    if (n === 'flashvars') flashvars = attr(p, 'value') || '';
    else if (!movie && n === 'movie') movie = attr(p, 'value');
  }
  const sockets = [];
  const re = /\{\s*host:\s*"([^"]*)",\s*port:\s*(\d+),\s*proxyUrl:\s*socketUrl\('([^']+)'\)\s*\}/g;
  let m;
  while ((m = re.exec(html))) sockets.push({ host: m[1], port: Number(m[2]), path: m[3] });
  const vars = {};
  for (const pair of String(flashvars).split('&')) {
    if (!pair) continue;
    const i = pair.indexOf('=');
    const k = i < 0 ? pair : pair.slice(0, i), v = i < 0 ? '' : pair.slice(i + 1);
    try { vars[decodeURIComponent(k)] = decodeURIComponent(v.replace(/\+/g, ' ')); } catch { vars[k] = v; }
  }
  if (!movie || /^[a-z]+:/i.test(movie) && !/^https?:/i.test(movie)) movie = '/boots.swf';
  if (!sockets.length) sockets.push({ host: '127.0.0.1', port: 24106, path: 'ws/login' }, { host: '127.0.0.1', port: 24107, path: 'ws/world' });
  return { movie, vars, sockets };
}

// a movie path from the page (root-absolute, relative to /cp/, or a full address on the bot) as a path on this PC's
// stand-in server
function moviePath(movie, server) {
  try {
    const u = new URL(movie, `${server}/cp/`);
    let p = u.pathname;
    if (p === '/cp' || p.startsWith('/cp/')) p = p.slice(3) || '/';
    return p + u.search;
  } catch { return '/boots.swf'; }
}

// ---- the kept game files (cache/<sha1 of the path>.bin + .json { path, type, etag, lastModified, maxAge, at, used })
function createCache(dir, log) {
  fs.mkdirSync(dir, { recursive: true });
  const key = p => crypto.createHash('sha1').update(p).digest('hex');
  const files = k => ({ bin: path.join(dir, `${k}.bin`), meta: path.join(dir, `${k}.json`) });
  function get(p) {
    const f = files(key(p));
    try {
      const meta = JSON.parse(fs.readFileSync(f.meta, 'utf8'));
      if (meta.path !== p || !fs.existsSync(f.bin)) return null;
      return { meta, read: () => fs.readFileSync(f.bin), touch: () => { try { meta.used = Date.now(); fs.writeFileSync(f.meta, JSON.stringify(meta)); } catch { /* fine */ } } };
    } catch { return null; }
  }
  function put(p, body, meta) {
    const f = files(key(p));
    try {
      fs.writeFileSync(f.bin + '.part', body);
      fs.renameSync(f.bin + '.part', f.bin);
      fs.writeFileSync(f.meta, JSON.stringify({ ...meta, path: p, at: Date.now(), used: Date.now(), size: body.length }));
    } catch (err) { log.warn(`[waddle] couldn't keep ${p}: ${err.message}`); }
  }
  function fresh(p, meta) {
    const f = files(key(p));
    try { fs.writeFileSync(f.meta, JSON.stringify({ ...meta, at: Date.now(), used: Date.now() })); } catch { /* fine */ }
  }
  // the oldest-used files go when the cache is past `max`
  function prune(max = CACHE_MAX) {
    let list = [];
    for (const n of fs.readdirSync(dir)) {
      if (!n.endsWith('.json')) continue;
      try { const m = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')); list.push({ k: n.slice(0, -5), used: m.used || 0, size: m.size || 0 }); } catch { /* skip */ }
    }
    let total = list.reduce((s, x) => s + x.size, 0);
    if (total <= max) return 0;
    list.sort((a, b) => a.used - b.used);
    let gone = 0;
    for (const x of list) {
      if (total <= max * 0.9) break;
      const f = files(x.k);
      try { fs.rmSync(f.bin, { force: true }); fs.rmSync(f.meta, { force: true }); total -= x.size; gone++; } catch { /* fine */ }
    }
    return gone;
  }
  return { get, put, fresh, prune };
}
const maxAgeOf = cc => { const m = /(?:^|,)\s*max-age=(\d+)/i.exec(String(cc || '')); return /\bpublic\b/i.test(String(cc || '')) && m ? Number(m[1]) : 0; };

// opts:
//   server, fetch(url, o)      the bot, and Electron's net.fetch
//   WebSocket                  a WebSocket class (Node's own)
//   dataDir                    the app's own folder for this game (the kept files, Ruffle's settings, the log)
//   runtime()                  -> { exe, args } (ruffle.exe)
//   emit(ev), log
function createWaddle(opts) {
  const { server, fetch, dataDir } = opts;
  const WS = opts.WebSocket || globalThis.WebSocket;
  const log = opts.log || console;
  const emit = opts.emit || (() => {});
  fs.mkdirSync(dataDir, { recursive: true });
  const cache = createCache(path.join(dataDir, 'cache'), log);
  let session = null;

  const logFile = path.join(dataDir, 'waddle-native.log');
  function gameLog(line) {
    try {
      if (fs.existsSync(logFile) && fs.statSync(logFile).size > 1024 * 1024) fs.renameSync(logFile, logFile + '.old');
      fs.appendFileSync(logFile, `${new Date().toISOString().slice(11, 23)} ${line}\n`);
    } catch { /* fine */ }
  }

  async function launch({ ticket }) {
    if (session && !session.over) { session.front(); return { ok: true, already: true }; }
    if (!/^[\w-]{8,2000}\.[\w-]{20,200}$/.test(String(ticket || ''))) throw new Error('No pass for Club Penguin from the bot.');
    const rt = opts.runtime();
    if (!rt || !rt.exe || !fs.existsSync(rt.exe)) throw new Error('The Flash player (Ruffle) is missing from this app. Reinstall the app, or play the web version.');
    session = createSession({ ticket: String(ticket), rt });
    session.start().catch(err => {
      log.error('[waddle] start failed:', err && err.stack || err);
      gameLog(`[start] failed: ${err.message || err}`);
      session.fail(err.message || String(err));
    });
    return { ok: true };
  }

  function createSession({ ticket, rt }) {
    const S = { over: false, proc: null, web: null, sockets: [], links: new Set(), state: 'starting' };
    const state = (st, extra) => { S.state = st; emit({ type: 'state', game: GAME, state: st, ...extra }); };
    const stats = { files: 0, kept: 0, down: 0 };

    // ---- the game's files: from the kept ones while the bot says they're good, else from the bot's /cp/
    async function fromBot(req, body) {
      const p = req.url === MOVIE_ALIAS ? S.movie : req.url;
      const kept = req.method === 'GET' ? cache.get(p) : null;
      if (kept && Date.now() - kept.meta.at < kept.meta.maxAge * 1000) {
        kept.touch(); stats.kept++;
        return { status: 200, type: kept.meta.type, body: kept.read() };
      }
      const headers = {};
      if (req.headers['content-type']) headers['Content-Type'] = req.headers['content-type'];
      if (kept && kept.meta.etag) headers['If-None-Match'] = kept.meta.etag;
      else if (kept && kept.meta.lastModified) headers['If-Modified-Since'] = kept.meta.lastModified;
      let r;
      try {
        r = await fetch(`${server}/cp${p}`, { method: req.method, headers, body: body && body.length ? body : undefined, cache: 'no-store', redirect: 'follow' });
      } catch (err) {
        if (kept) { kept.touch(); return { status: 200, type: kept.meta.type, body: kept.read() }; }   // (offline: the old copy)
        throw err;
      }
      if (r.status === 304 && kept) {
        cache.fresh(p, kept.meta); stats.kept++;
        return { status: 200, type: kept.meta.type, body: kept.read() };
      }
      const buf = Buffer.from(await r.arrayBuffer());
      const type = r.headers.get('content-type') || 'application/octet-stream';
      stats.down += buf.length;
      const maxAge = maxAgeOf(r.headers.get('cache-control'));
      if (req.method === 'GET' && r.status === 200 && maxAge > 0) {
        cache.put(p, buf, { type, maxAge, etag: r.headers.get('etag') || '', lastModified: r.headers.get('last-modified') || '' });
      }
      if (r.status >= 400) gameLog(`[http] ${req.method} ${p} -> ${r.status}`);
      return { status: r.status, type, body: buf };
    }
    function listenWeb() {
      return new Promise((resolve, reject) => {
        S.web = http.createServer((req, res) => {
          const chunks = [];
          req.on('data', c => chunks.push(c));
          req.on('end', () => {
            stats.files++;
            // only this PC's own programs reach it, and only paths (no other hosts)
            if (!/^\//.test(req.url || '') || !['GET', 'POST', 'HEAD'].includes(req.method)) { res.writeHead(400); res.end(); return; }
            fromBot(req, Buffer.concat(chunks)).then(o => {
              res.writeHead(o.status, { 'Content-Type': o.type, 'Content-Length': o.body.length, 'Cache-Control': 'no-store' });
              res.end(req.method === 'HEAD' ? undefined : o.body);
            }, err => {
              gameLog(`[http] ${req.method} ${req.url}: ${err.message}`);
              res.writeHead(502, { 'Content-Type': 'text/plain' });
              res.end('The bot did not answer.');
            });
          });
        });
        S.web.on('error', reject);
        S.web.listen(0, '127.0.0.1', () => { if (S.over) S.web.close(); resolve(S.web.address() ? S.web.address().port : 0); });
      });
    }

    // ---- the game's sockets, carried to the bot's WebSockets (one WebSocket per connection, like Ruffle on the web)
    const wsBase = `${server.replace(/^http/, 'ws')}/cp/`;
    function link(sock, where) {
      sock.setNoDelay(true);
      const url = `${new URL(where, wsBase).href.split('?')[0]}?t=${encodeURIComponent(ticket)}`;
      const name = where.replace(/^.*\//, '');
      let ws, open = false, rest = Buffer.alloc(0), closed = false;
      const out = [];
      const end = why => {
        if (closed) return;
        closed = true;
        S.links.delete(sock);
        gameLog(`[${name}] closed (${why})`);
        try { sock.destroy(); } catch { /* fine */ }
        try { if (ws && ws.readyState < 2) ws.close(); } catch { /* fine */ }
      };
      S.links.add(sock);
      try { ws = new WS(url); } catch (err) { gameLog(`[${name}] ${err.message}`); return end('no WebSocket'); }
      ws.binaryType = 'arraybuffer';
      // whole packets only: the bot reads each WebSocket message as one or more packets ending in \0
      const send = d => { if (open) ws.send(d); else out.push(d); };
      sock.on('data', d => {
        rest = rest.length ? Buffer.concat([rest, d]) : d;
        const cut = rest.lastIndexOf(0);
        if (cut < 0) { if (rest.length > 1024 * 1024) end('a packet too big'); return; }
        send(rest.subarray(0, cut + 1));
        rest = Buffer.from(rest.subarray(cut + 1));
      });
      ws.onopen = () => { open = true; gameLog(`[${name}] connected to the bot`); for (const d of out.splice(0)) ws.send(d); };
      ws.onmessage = e => { if (!closed) sock.write(Buffer.from(e.data instanceof ArrayBuffer ? new Uint8Array(e.data) : Buffer.from(String(e.data)))); };
      ws.onclose = e => end(`the bot closed it${e && e.code ? ` ${e.code}` : ''}`);
      ws.onerror = () => end('the bot could not be reached');
      sock.on('error', () => end('the game closed it'));
      sock.on('close', () => end('the game closed it'));
    }
    function listenSockets(list) {
      return Promise.all(list.map(s => new Promise((resolve, reject) => {
        if (!LOCAL_HOSTS.has(s.host)) return reject(new Error(`The bot's Club Penguin page points the game at ${s.host}, which this app can't stand in for.`));
        const srv = net.createServer(sock => link(sock, s.path));
        srv.on('error', err => reject(err.code === 'EADDRINUSE'
          ? new Error(`Another program on this PC is using port ${s.port} (the Waddle Forever app, maybe?). Close it and press PLAY again.`)
          : err));
        srv.listen(s.port, s.host === 'localhost' ? '127.0.0.1' : s.host, () => {
          // (it ended meanwhile, e.g. the other port was taken: let go of this one, or the next PLAY finds it in use)
          if (S.over) srv.close(); else S.sockets.push(srv);
          resolve();
        });
      })));
    }

    S.start = async () => {
      state('starting', { note: 'Asking the bot for the island…' });
      gameLog(`---- start ${new Date().toISOString()}`);
      try { const gone = cache.prune(); if (gone) gameLog(`[cache] ${gone} old files let go`); } catch { /* fine */ }
      let page;
      try {
        const r = await Promise.race([fetch(`${server}/cp/?t=${encodeURIComponent(ticket)}&embed=1&native=1`, { cache: 'no-store' }), sleep(25000).then(() => { throw new Error('the bot didn\'t answer'); })]);
        if (r.status === 503) throw new Error('Club Penguin is starting up on the bot. Try again in a moment.');
        if (!r.ok) throw new Error(`The bot's Club Penguin page answered ${r.status}.`);
        page = parsePage(await r.text());
      } catch (err) { throw new Error(err.message || String(err)); }
      gameLog(`[page] movie ${page.movie}, flashvars ${JSON.stringify(page.vars)}, sockets ${page.sockets.map(s => `${s.host}:${s.port}->${s.path}`).join(', ')}`);
      if (S.over) return;
      const port = await listenWeb();
      await listenSockets(page.sockets);
      if (S.over) return;
      S.movie = moviePath(page.movie, server);
      // (the movie is asked for by the game's own name: Ruffle's window says "Ruffle - Club Penguin", not the file's)
      run(`http://127.0.0.1:${port}${MOVIE_ALIAS}`, page);
    };

    function run(url, page) {
      const ruffleDir = path.join(dataDir, 'ruffle');
      for (const d of ['config', 'saves', 'cache']) fs.mkdirSync(path.join(ruffleDir, d), { recursive: true });
      const args = [...(rt.args || []), url,
        ...Object.entries(page.vars).map(([k, v]) => `-P${k}=${v}`),
        '--no-gui',                                      // just the game (F11 / Alt+Enter: full screen; right-click: Ruffle's menu)
        '--tcp-connections', 'allow',                    // (only to this PC: the stand-in sockets above)
        ...page.sockets.map(s => ['--socket-allow', `${s.host}:${s.port}`]).flat(),
        '--open-url-mode', 'deny',                       // the same as the web page
        '--filesystem-access-mode', 'deny',
        '--letterbox', 'on',
        '--width', '1216', '--height', '768',
        '--config', path.join(ruffleDir, 'config'),
        '--save-directory', path.join(ruffleDir, 'saves'),
        '--cache-directory', path.join(ruffleDir, 'cache')];
      log.info('[waddle] starting', rt.exe, args.join(' '));
      gameLog(`[run] ${path.basename(rt.exe)} ${args.join(' ')}`);
      const env = { ...process.env, RUST_LOG: process.env.ARMENIABOT_RUFFLE_LOG || 'error', NO_COLOR: '1', RUST_LOG_STYLE: 'never' };
      S.proc = spawn(rt.exe, args, { cwd: path.dirname(rt.exe), env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false });
      let errText = '';
      const out = d => String(d).split(/\r?\n/).filter(Boolean).forEach(l => {
        gameLog(`[out] ${l.slice(0, 400)}`);
        if (/panicked at|\bpanic\b/i.test(l) || errText) errText = (errText + '\n' + l).slice(-2000);
      });
      S.proc.stdout.on('data', out);
      S.proc.stderr.on('data', out);
      S.proc.on('error', err => S.fail(`The Flash player wouldn't start: ${err.message}`));
      S.proc.on('exit', (code, sig) => {
        gameLog(`---- the game ended (${code === null ? sig : code}); ${stats.files} files asked for, ${stats.kept} from this PC, ${Math.round(stats.down / 1048576)} MB from the bot`);
        if (S.over) return;                              // (it was closed because the start failed: told already)
        if ((code || sig) && errText) emit({ type: 'crash', game: GAME, message: errText.trim().split('\n')[0].slice(0, 300) });
        finish();
        emit({ type: 'ended', game: GAME, code });
      });
      state('running');
    }

    function finish() {
      S.over = true;
      for (const s of S.links) { try { s.destroy(); } catch { /* fine */ } }
      for (const s of S.sockets) { try { s.close(); } catch { /* fine */ } }
      try { if (S.web) { S.web.close(); if (S.web.closeAllConnections) S.web.closeAllConnections(); } } catch { /* fine */ }
    }
    S.fail = msg => {
      if (S.over) return;
      finish();
      try { if (S.proc && S.proc.exitCode === null) S.proc.kill(); } catch { /* fine */ }
      emit({ type: 'ended', game: GAME, error: msg });
    };
    S.front = () => { /* Ruffle's window is its own; nothing can bring it forward from outside */ };
    S.stop = () => {
      if (S.over) return;
      try { if (S.proc && S.proc.exitCode === null) S.proc.kill(); else S.fail(''); } catch { /* fine */ }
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

module.exports = { createWaddle, parsePage, moviePath, createCache, maxAgeOf };
