// The PC app's Mario Kart (2026-12-14): the game runs as its own program on the PC, and this
// page does for it what it does for mkdd.wasm in a browser: the room service (fetch), the
// race relay (WebSocket), starting over and the page's hooks. The app carries the game's
// messages to here and back (window.armeniaNativeGame.onGame / .toGame).
//
// Messages (type letter + bytes), the same as gcn-recomp/runtime/web/page_host.cpp:
//   from the game  'S' u32 call, path \0 body | 'O' u32 link, path \0 hello | 'W' u32 link, bytes
//                  'X' u32 link | 'G' name \0 arg | 'L' KEY=VALUE lines (the game then exits)
//   to the game    's' u32 call, i32 status, body | 'r' u32 link, i32 state, u32 players, slot,
//                  delay, error | 'm' u32 link, bytes | 'q'
(function (root) {
  'use strict';
  const enc = new TextEncoder(), dec = new TextDecoder();
  const u32 = (p, at) => (p[at] | p[at + 1] << 8 | p[at + 2] << 16 | p[at + 3] << 24) >>> 0;
  const head = (...nums) => { const b = new Uint8Array(nums.length * 4); const v = new DataView(b.buffer); nums.forEach((n, i) => v.setInt32(i * 4, n | 0, true)); return b; };
  const join = (...parts) => { let n = 0; for (const p of parts) n += p.length; const b = new Uint8Array(n); let at = 0; for (const p of parts) { b.set(p, at); at += p.length; } return b; };
  const split0 = (bytes) => { const z = bytes.indexOf(0); return z < 0 ? [dec.decode(bytes), ''] : [dec.decode(bytes.subarray(0, z)), dec.decode(bytes.subarray(z + 1))]; };

  // opts: send(type, Uint8Array), service (base URL of the room service), headers() -> {},
  //       relay (base URL of the race relay), base (the page's own URL),
  //       WebSocket, fetch, onRelaunch(vars), onHook(name, arg), log(text)
  function KartNativeNet(opts) {
    const WS = opts.WebSocket || root.WebSocket, get = opts.fetch || ((...a) => root.fetch(...a));
    const log = opts.log || (() => {});
    const base = opts.base || (root.location && root.location.href);
    const links = new Map();   // link number -> { ws, done }
    const send = (type, bytes) => opts.send(type, bytes);

    function service(p) {
      const id = u32(p, 0);
      const [path, body] = split0(p.subarray(4));
      const answer = (status, text) => send('s', join(head(id, status), enc.encode(text)));
      if (!opts.service) { answer(0, '{"error":"service-unavailable"}'); return; }
      let url;
      try { url = new URL(path, new URL(opts.service, base)); } catch (e) { answer(0, '{"error":"service-unavailable"}'); return; }
      const headers = Object.assign({ 'Content-Type': 'application/json' }, (opts.headers && opts.headers()) || {});
      get(String(url), { method: 'POST', headers, body })
        .then((r) => r.text().then((t) => answer(r.status, t)))
        .catch(() => answer(0, '{"error":"service-unavailable"}'));
    }

    function open(p) {
      const gen = u32(p, 0);
      const [path, hello] = split0(p.subarray(4));
      for (const [g, l] of links) { if (g !== gen) close(g); }
      const link = { ws: null, done: false, started: false };
      links.set(gen, link);
      const state = (s, players, slot, delay, error) => send('r', join(head(gen, s, players, slot, delay), enc.encode(error || '')));
      const fail = (why) => { if (link.done) return; link.done = true; state(-1, 0, 0, 0, why); };
      try {
        const url = new URL(path, new URL(opts.relay || base, base));
        url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
        const ws = new WS(String(url));
        link.ws = ws;
        ws.binaryType = 'arraybuffer';
        ws.onopen = () => ws.send(hello);
        ws.onmessage = (e) => {
          if (link.done) return;
          if (typeof e.data === 'string') {
            let m = null;
            try { m = JSON.parse(e.data); } catch (x) { /* bad */ }
            if (m && m.t === 'start') { link.started = true; state(1, m.players | 0, m.slot | 0, m.delay | 0, ''); }
            else if (m && m.t === 'error') fail(String(m.message || 'error'));
          } else send('m', join(head(gen), new Uint8Array(e.data)));
        };
        ws.onclose = () => fail('The connection to the race closed.');
        ws.onerror = () => fail('Could not reach the race server.');
      } catch (e) { fail('Could not reach the race server: ' + e); }
    }

    function close(gen) {
      const link = links.get(gen);
      if (!link) return;
      links.delete(gen);
      link.done = true;
      try { if (link.ws) link.ws.close(); } catch (e) { /* gone */ }
    }

    function write(p) {
      const link = links.get(u32(p, 0));
      if (link && link.ws && link.ws.readyState === 1) link.ws.send(p.slice(4));
    }

    function relaunch(p) {
      const vars = {};
      for (const line of dec.decode(p).split('\n')) {
        const at = line.indexOf('=');
        // only the game's own settings (a PC's environment has much more in it)
        if (at > 0 && /^(GCN|MKDD|SDL)_/.test(line.slice(0, at))) vars[line.slice(0, at)] = line.slice(at + 1);
      }
      for (const g of [...links.keys()]) close(g);
      if (opts.onRelaunch) opts.onRelaunch(vars);
    }

    return {
      handle(type, bytes) {
        const p = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
        try {
          if (type === 'S') service(p);
          else if (type === 'O') open(p);
          else if (type === 'W') write(p);
          else if (type === 'X') close(u32(p, 0));
          else if (type === 'G') { const [name, arg] = split0(p); if (opts.onHook) opts.onHook(name, arg); }
          else if (type === 'L') relaunch(p);
        } catch (e) { log('native line: ' + (e && e.message || e)); }
      },
      // the game ended (or crashed): every race link goes with it
      reset() { for (const g of [...links.keys()]) close(g); },
      quit() { send('q', new Uint8Array(0)); },
    };
  }
  if (typeof module === 'object' && module.exports) module.exports = KartNativeNet;
  else root.KartNativeNet = KartNativeNet;
})(typeof window !== 'undefined' ? window : globalThis);
