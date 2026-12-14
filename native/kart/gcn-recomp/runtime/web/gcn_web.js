// Browser side of runtime/web/web.cpp. Every function marked __async is a JSPI
// "suspending" import: the WebAssembly stack that calls it is suspended until the
// promise it returns settles. The C shadow stack pointer is global, so each one puts back
// the caller's before the caller continues.
addToLibrary({
  $GcnWeb: { resume: new Map(), dirty: false, syncing: false },

  // WebCoro: { i32 started; u32 sp; u32 base; u32 limit; fnptr fn }
  gcn_coro_switch_js__async: true,
  gcn_coro_switch_js__deps: ['$GcnWeb', '$stackSave', '$stackRestore', 'emscripten_stack_set_limits', 'gcn_coro_entry'],
  gcn_coro_switch_js: (from, to) => {
    HEAPU32[(from + 4) >>> 2] = stackSave();
    // Whoever switches back to this stack puts its stack pointer and limits back before
    // waking it (below), so waking it is all the promise has to do.
    const back = new Promise((r) => GcnWeb.resume.set(from, r));
    if (!HEAP32[to >>> 2]) {
      // A stack that has never run starts once this one has suspended.
      queueMicrotask(() => {
        HEAP32[to >>> 2] = 1;
        _emscripten_stack_set_limits(HEAPU32[(to + 8) >>> 2], HEAPU32[(to + 12) >>> 2]);
        stackRestore(HEAPU32[(to + 8) >>> 2]);
        // A JSPI export: runs on a stack of its own, and never returns while the game runs.
        Promise.resolve(_gcn_coro_entry(to)).catch((e) => { if (Module.gcnFatal) Module.gcnFatal(e); else throw e; });
      });
    } else {
      // No more of this stack's code runs before it suspends, so the other stack's pointer
      // can go back now; it wakes as soon as this one has suspended.
      const r = GcnWeb.resume.get(to);
      if (!r) throw new Error('gcn: resuming a stack that is not suspended');
      GcnWeb.resume.delete(to);
      _emscripten_stack_set_limits(HEAPU32[(to + 8) >>> 2], HEAPU32[(to + 12) >>> 2]);
      stackRestore(HEAPU32[(to + 4) >>> 2]);
      r();
    }
    return back;
  },

  gcn_coro_forget_js__deps: ['$GcnWeb'],
  gcn_coro_forget_js: (c) => { GcnWeb.resume.delete(c); },

  gcn_frame_wait_js__async: true,
  gcn_frame_wait_js__deps: ['$stackSave', '$stackRestore'],
  gcn_frame_wait_js: () => {
    const sp = stackSave();
    return new Promise((r) => {
      // A hidden tab gets no animation frames; keep the game ticking slowly there.
      if (typeof document !== 'undefined' && document.hidden) setTimeout(r, 16);
      else requestAnimationFrame(() => r());
    }).then(() => stackRestore(sp));
  },

  // Sleeps of 4 ms or more use a timer (the browser rounds those to its own steps); shorter
  // ones, and 0, take one turn of the page's event loop, which the browser does not delay.
  gcn_sleep_js__async: true,
  gcn_sleep_js__deps: ['$GcnWeb', '$stackSave', '$stackRestore'],
  gcn_sleep_js: (ms) => {
    const sp = stackSave();
    return new Promise((r) => {
      if (typeof document !== 'undefined' && document.hidden) setTimeout(r, Math.max(ms, 4));
      else if (ms >= 4) setTimeout(r, ms - 1);
      else {
        if (!GcnWeb.tick) {
          GcnWeb.tick = new MessageChannel();
          GcnWeb.ticks = [];
          GcnWeb.tick.port1.onmessage = () => { const t = GcnWeb.ticks.shift(); if (t) t(); };
        }
        GcnWeb.ticks.push(r);
        GcnWeb.tick.port2.postMessage(0);
      }
    }).then(() => stackRestore(sp));
  },

  // The page's drawing-size cap (Module.gcnMaxWidth, pixels wide; 0 = the window's size).
  // The game draws at a multiple of 640 wide up to it, and the browser scales the result.
  gcn_max_width_js: () => Module.gcnMaxWidth | 0,

  // Module.gcnDrawEvery: 2 draws every other frame (30 fps drawing), 0 draws every frame
  // the game is on time for (30 to 60), else every frame.
  gcn_draw_every_js: () => (Module.gcnDrawEvery === 2 ? 2 : Module.gcnDrawEvery === 0 ? 0 : 1),

  gcn_stats_js: (speed, fps, busy, game, readbacks, skipped, switches, soundDry, soundCut) => {
    Module.gcnStats = { speed, fps, busy, game, readbacks, skipped, switches, soundDry, soundCut };
    if (Module.onGcnStats) Module.onGcnStats(Module.gcnStats);
  },

  gcn_disc_present_js: () => (Module.gcnDisc ? 1 : 0),
  gcn_disc_size_js: () => (Module.gcnDisc ? Module.gcnDisc.size : 0),

  gcn_disc_read_js__async: true,
  gcn_disc_read_js__deps: ['$stackSave', '$stackRestore'],
  gcn_disc_read_js: (offset, dst, len) => {
    const sp = stackSave();
    const disc = Module.gcnDisc;
    if (!disc || offset < 0 || offset + len > disc.size) return 0;
    return disc.slice(offset, offset + len).arrayBuffer().then((buf) => {
      stackRestore(sp);
      HEAPU8.set(new Uint8Array(buf), dst >>> 0);
      return 1;
    }, (e) => { stackRestore(sp); err('disc read failed: ' + e); return 0; });
  },

  gcn_saves_dirty_js__deps: ['$GcnWeb'],
  gcn_saves_dirty_js: () => {
    GcnWeb.dirty = true;
    if (GcnWeb.syncing) return;
    GcnWeb.syncing = true;
    setTimeout(function flush() {
      GcnWeb.dirty = false;
      FS.syncfs(false, (e) => {
        if (e) err('saving to the browser failed: ' + e);
        if (GcnWeb.dirty) setTimeout(flush, 1000); else GcnWeb.syncing = false;
      });
    }, 1000);
  },

  // ---- Online play: the page's service (Module.gcnService), its relay (Module.gcnRelay)
  // and starting over with a new environment (Module.gcnRelaunch). See web.h.
  $GcnNet: { calls: new Map(), next: 1, relay: null },
  gcn_service_start_js__deps: ['$GcnNet'],
  gcn_service_start_js: (path, body) => {
    const id = GcnNet.next++;
    const call = { done: false, status: 0, text: '' };
    GcnNet.calls.set(id, call);
    const base = Module.gcnService;
    if (!base) { call.done = true; call.text = '{"error":"service-unavailable"}'; return id; }
    const headers = Object.assign({ 'Content-Type': 'application/json' }, Module.gcnServiceHeaders || {});
    fetch(new URL(UTF8ToString(path), new URL(base, location.href)), { method: 'POST', headers, body: UTF8ToString(body) })
      .then((r) => r.text().then((t) => { call.status = r.status; call.text = t; }))
      .catch(() => { call.status = 0; call.text = '{"error":"service-unavailable"}'; })
      .finally(() => { call.done = true; });
    return id;
  },
  gcn_service_poll_js__deps: ['$GcnNet', '$stringToNewUTF8'],
  gcn_service_poll_js: (id, status) => {
    const call = GcnNet.calls.get(id);
    if (!call) { HEAP32[status >>> 2] = 0; return stringToNewUTF8('{"error":"service-unavailable"}'); }
    if (!call.done) return 0;
    GcnNet.calls.delete(id);
    HEAP32[status >>> 2] = call.status;
    return stringToNewUTF8(call.text);
  },
  gcn_relay_open_js__deps: ['$GcnNet'],
  gcn_relay_open_js: (path, hello) => {
    if (GcnNet.relay) try { GcnNet.relay.ws.close(); } catch (e) { /* gone */ }
    const relay = { ws: null, state: 0, error: '', players: 0, slot: 0, delay: 0, queue: [] };
    GcnNet.relay = relay;
    const fail = (why) => { if (relay.state >= 0) { relay.state = -1; relay.error = relay.error || why; } };
    try {
      const url = new URL(UTF8ToString(path), new URL(Module.gcnRelay || location.href, location.href));
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(url);
      relay.ws = ws;
      ws.binaryType = 'arraybuffer';
      const text = UTF8ToString(hello);
      ws.onopen = () => ws.send(text);
      ws.onmessage = (e) => {
        if (typeof e.data === 'string') {
          let m = null;
          try { m = JSON.parse(e.data); } catch (x) { /* bad */ }
          if (m && m.t === 'start') { relay.state = 1; relay.players = m.players | 0; relay.slot = m.slot | 0; relay.delay = m.delay | 0; }
          else if (m && m.t === 'error') { relay.error = String(m.message || 'error'); fail(relay.error); }
        } else relay.queue.push(new Uint8Array(e.data));
      };
      ws.onclose = () => fail('The connection to the race closed.');
      ws.onerror = () => fail('Could not reach the race server.');
    } catch (e) { fail('Could not reach the race server: ' + e); }
  },
  gcn_relay_state_js__deps: ['$GcnNet', '$stringToNewUTF8'],
  gcn_relay_state_js: (state, players, slot, delay) => {
    const r = GcnNet.relay;
    // queued input still counts while it lasts: the race can finish what arrived
    const s = !r ? -1 : (r.state < 0 && r.queue.length) ? 1 : r.state;
    HEAP32[state >>> 2] = s;
    if (r) { HEAP32[players >>> 2] = r.players; HEAP32[slot >>> 2] = r.slot; HEAP32[delay >>> 2] = r.delay; }
    return s < 0 ? stringToNewUTF8(r ? r.error : 'No race connection.') : 0;
  },
  gcn_relay_send_js__deps: ['$GcnNet'],
  gcn_relay_send_js: (data, size) => {
    const r = GcnNet.relay;
    if (r && r.ws && r.ws.readyState === 1) r.ws.send(HEAPU8.slice(data, data + size));
  },
  gcn_relay_recv_js__deps: ['$GcnNet'],
  gcn_relay_recv_js: (data, size) => {
    const r = GcnNet.relay;
    if (!r) return -1;
    if (!r.queue.length) return r.state < 0 ? -1 : 0;
    const m = r.queue.shift();
    if (m.length > size) return -1;
    HEAPU8.set(m, data);
    return m.length;
  },
  gcn_relay_close_js__deps: ['$GcnNet'],
  gcn_relay_close_js: () => {
    const r = GcnNet.relay;
    GcnNet.relay = null;
    if (r && r.ws) try { r.ws.close(); } catch (e) { /* gone */ }
  },
  // Starting over (online play, into a race and back). The page may start the next game in
  // itself, calling shutdown() first: this game lets go of the page's events, sound and
  // network, then stops for good (gcn_halt_js) so it can be thrown away. Returns 1 then;
  // 0 when the page reloads instead.
  gcn_relaunch_js__deps: ['$JSEvents', '$GcnNet'],
  gcn_relaunch_js: (env) => {
    const vars = {};
    for (const line of UTF8ToString(env).split('\n')) {
      const at = line.indexOf('=');
      if (at > 0) vars[line.slice(0, at)] = line.slice(at + 1);
    }
    if (!Module.gcnRelaunch) { err('this page cannot start the game again'); return 0; }
    const shutdown = () => {
      try { JSEvents.removeAllEventListeners(); } catch (e) { /* none */ }
      try { if (Module.SDL2 && Module.SDL2.audioContext) Module.SDL2.audioContext.close(); } catch (e) { /* closed */ }
      try { const r = GcnNet.relay; GcnNet.relay = null; if (r && r.ws) r.ws.close(); } catch (e) { /* gone */ }
    };
    return Module.gcnRelaunch(vars, shutdown) === true ? 1 : 0;
  },
  gcn_halt_js__async: true,
  gcn_halt_js: () => new Promise(() => {}),
});
