'use strict';
// Discord rich presence (benpaq 2026-12-05: "Discord rich presence as an option"). The Discord app on this PC listens
// on a local pipe (\\?\pipe\discord-ipc-0..9 on Windows, discord-ipc-N in the temp folder elsewhere); this talks to it
// the way Discord's own RPC libraries do: a handshake with the bot's application id, then SET_ACTIVITY. Nothing goes
// over the internet from here. No Discord running: it quietly tries again every 20 s. The library page says what to
// show (setGame); the setting richPresence (settings.js) turns it all off and clears it.
const net = require('net');
const os = require('os');
const path = require('path');

const OP = { HANDSHAKE: 0, FRAME: 1, CLOSE: 2, PING: 3, PONG: 4 };
const RETRY_MS = 20000;

function pipePaths() {
  if (process.platform === 'win32') return Array.from({ length: 10 }, (_, i) => `\\\\?\\pipe\\discord-ipc-${i}`);
  const dirs = [process.env.XDG_RUNTIME_DIR, process.env.TMPDIR, process.env.TMP, process.env.TEMP, os.tmpdir(), '/tmp'].filter(Boolean);
  const out = [];
  // (2026-12-16, Steam Deck) Discord from Flathub (how a Deck usually gets it), its Snap, and Vesktop keep the pipe in
  // a folder of their own under XDG_RUNTIME_DIR
  const run = process.env.XDG_RUNTIME_DIR;
  if (run) for (const sub of ['app/com.discordapp.Discord', 'app/com.discordapp.DiscordCanary', 'snap.discord', '.flatpak/dev.vencord.Vesktop/xdg-run', 'app/dev.vencord.Vesktop']) dirs.push(path.join(run, sub));
  for (const d of [...new Set(dirs)]) for (let i = 0; i < 10; i++) out.push(path.join(d, `discord-ipc-${i}`));
  return out;
}

function encode(op, data) {
  const body = Buffer.from(JSON.stringify(data), 'utf8');
  const head = Buffer.alloc(8);
  head.writeInt32LE(op, 0);
  head.writeInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
}
// frames out of a stream: gives back the frames and whatever is left over
function decode(buf) {
  const frames = [];
  while (buf.length >= 8) {
    const op = buf.readInt32LE(0), len = buf.readInt32LE(4);
    if (len < 0 || len > 1 << 20) return { frames, rest: Buffer.alloc(0), bad: true };
    if (buf.length < 8 + len) break;
    let data = null;
    try { data = JSON.parse(buf.slice(8, 8 + len).toString('utf8')); } catch { /* skipped */ }
    frames.push({ op, data });
    buf = buf.slice(8 + len);
  }
  return { frames, rest: buf };
}

const cut = (s, n) => {
  s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
};
const okUrl = u => { try { const x = new URL(u); return x.protocol === 'https:' && u.length <= 256; } catch { return false; } };

// What Discord shows, from what the library said: { id, title, details, state, image, url }.
// Discord wants details/state of 2..128 characters, and https image links of at most 256.
function activityFor(game, startedAt, server) {
  if (!game) return null;
  // (Discord's activity times are in milliseconds)
  const a = { type: 0, timestamps: { start: Math.floor(startedAt) }, instance: false };
  const details = cut(game.details || (game.id ? `Playing ${game.title || 'a game'}` : 'In the library'), 128);
  if (details.length >= 2) a.details = details;
  const state = cut(game.state, 128);
  if (state.length >= 2) a.state = state;
  const assets = {};
  if (okUrl(game.image)) { assets.large_image = game.image; assets.large_text = cut(game.title || 'armeniabot Activities', 128); }
  if (okUrl(game.icon)) { assets.small_image = game.icon; assets.small_text = process.platform === 'win32' ? 'armeniabot Activities for Windows' : 'armeniabot Activities'; }
  if (Object.keys(assets).length) a.assets = assets;
  if (server && /^https:\/\//.test(server)) a.buttons = [{ label: 'Play on armeniabot', url: server.replace(/\/+$/, '') + '/' }];
  return a;
}

// (before the library has said anything, or a library that doesn't yet: "In the library")
const LIBRARY = Object.freeze({ id: '', title: 'armeniabot Activities', details: 'In the library' });

function createPresence({ getClientId, enabled, server = '', log = console, paths = pipePaths, now = Date.now }) {
  let sock = null, ready = false, connecting = false, timer = null, inbuf = Buffer.alloc(0);
  // what happened last, for the library's settings (status()) and the app's presence.log
  let lastError = '', user = '', pipe = '', tries = 0;
  const note = (msg) => { lastError = msg; try { log.warn && log.warn('[presence]', msg); } catch { /* fine */ } };
  let game = LIBRARY, gameKey = '', startedAt = now(), sentKey = '', nonce = 0, stopped = false;

  function send(op, data) { if (sock && !sock.destroyed) sock.write(encode(op, data)); }
  function push() {
    if (!ready) return;
    const activity = enabled() ? activityFor(game, startedAt, server) : null;
    const key = JSON.stringify(activity);
    if (key === sentKey) return;
    sentKey = key;
    send(OP.FRAME, { cmd: 'SET_ACTIVITY', args: { pid: process.pid, activity }, nonce: String(++nonce) });
  }
  function drop() {
    ready = false; sentKey = '';
    if (sock) { try { sock.destroy(); } catch { /* gone */ } sock = null; }
    inbuf = Buffer.alloc(0);
  }
  function later() { clearTimeout(timer); if (!stopped) timer = setTimeout(connect, RETRY_MS); }

  async function connect() {
    if (stopped || connecting || sock || !enabled()) return;
    connecting = true;
    let clientId = '';
    try { clientId = String((await getClientId()) || ''); } catch { clientId = ''; }
    if (!/^\d{5,25}$/.test(clientId)) { connecting = false; note('The bot did not say its Discord application id (/config.json).'); return later(); }
    tries += 1;
    const list = paths();
    const tryAt = i => {
      if (i >= list.length) { connecting = false; note('Discord is not open on this PC (no discord-ipc pipe).'); return later(); }
      const s = net.createConnection(list[i]);
      const fail = () => { s.removeAllListeners(); s.destroy(); tryAt(i + 1); };
      s.once('error', fail);
      s.once('connect', () => {
        s.removeListener('error', fail);
        connecting = false;
        sock = s; pipe = list[i];
        s.on('data', d => {
          const r = decode(Buffer.concat([inbuf, d]));
          inbuf = r.rest;
          if (r.bad) { drop(); return later(); }
          for (const f of r.frames) {
            if (f.op === OP.PING) send(OP.PONG, f.data);
            else if (f.op === OP.CLOSE) { note(`Discord closed the connection: ${(f.data && (f.data.message || f.data.code)) || 'no reason'}`); drop(); return later(); }
            else if (f.op === OP.FRAME && f.data && f.data.evt === 'READY') {
              ready = true; lastError = '';
              user = (f.data.data && f.data.data.user && (f.data.data.user.global_name || f.data.data.user.username)) || '';
              log.info && log.info('[presence] connected to Discord' + (user ? ` as ${user}` : ''));
              push();
            }
            else if (f.op === OP.FRAME && f.data && f.data.evt === 'ERROR') note(`Discord said: ${(f.data.data && f.data.data.message) || 'an error'}`);
          }
        });
        s.on('error', () => {});
        s.on('close', () => { if (sock === s) { drop(); later(); } });
        send(OP.HANDSHAKE, { v: 1, client_id: clientId });
      });
    };
    tryAt(0);
  }

  return {
    // what the library has open now (null: nothing to show); the time played starts over with another game
    setGame(next) {
      const g = next && typeof next === 'object' ? next : LIBRARY;
      const key = g ? String(g.id || '') : '';
      if (key !== gameKey) { gameKey = key; startedAt = now(); }
      game = g;
      push();
    },
    // nothing open (build 21: the library's window was closed to the tray): Discord shows nothing from the app
    clear() { gameKey = ''; game = null; push(); },
    // the setting changed: on connects (or shows at once), off clears it and lets go of Discord
    refresh() {
      if (enabled()) { if (ready) push(); else connect(); return; }
      if (ready) { push(); setTimeout(() => { if (!enabled()) drop(); }, 500); } else drop();
    },
    start() { stopped = false; connect(); },
    stop() { stopped = true; clearTimeout(timer); if (ready) { game = null; sentKey = ''; push(); } setTimeout(drop, 200); },
    state: () => ({ ready, connected: !!sock, game, user, error: lastError, pipe, tries, on: !!enabled() })
  };
}

module.exports = { createPresence, activityFor, encode, decode, pipePaths };
