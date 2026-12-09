// Browser side of web_host.cpp. Functions marked __async are JSPI "suspending" imports:
// the WebAssembly stack that calls one is suspended until its promise settles. The C
// shadow stack pointer is a single global, so each puts back the caller's before the
// caller continues. (Same design as the Mario Kart port's gcn_web.js.)
addToLibrary({
  $NookWeb: { resume: new Map() },

  // WebCoro: { i32 started; u32 sp; u32 base; u32 limit; fnptr fn; ptr arg }
  nook_coro_switch_js__async: true,
  nook_coro_switch_js__deps: ['$NookWeb', '$stackSave', '$stackRestore', 'emscripten_stack_set_limits', 'web_coro_entry'],
  nook_coro_switch_js: (from, to) => {
    HEAPU32[(from + 4) >>> 2] = stackSave();
    const back = new Promise((r) => NookWeb.resume.set(from, r));
    if (!HEAP32[to >>> 2]) {
      // A stack that has never run starts once this one has suspended.
      queueMicrotask(() => {
        HEAP32[to >>> 2] = 1;
        _emscripten_stack_set_limits(HEAPU32[(to + 8) >>> 2], HEAPU32[(to + 12) >>> 2]);
        stackRestore(HEAPU32[(to + 8) >>> 2]);
        // A JSPI export: runs on a stack of its own and returns when the thread ends.
        Promise.resolve(_web_coro_entry(to)).catch((e) => { if (Module.nookFatal) Module.nookFatal(e); else throw e; });
      });
    } else {
      const r = NookWeb.resume.get(to);
      if (!r) throw new Error('nookery: resuming a stack that is not suspended');
      NookWeb.resume.delete(to);
      _emscripten_stack_set_limits(HEAPU32[(to + 8) >>> 2], HEAPU32[(to + 12) >>> 2]);
      stackRestore(HEAPU32[(to + 4) >>> 2]);
      r();
    }
    return back;
  },

  // A finished thread hands over to another stack and never runs again.
  nook_coro_exit_js__deps: ['$NookWeb', '$stackRestore', 'emscripten_stack_set_limits'],
  nook_coro_exit_js: (to) => {
    const r = NookWeb.resume.get(to);
    if (!r) throw new Error('nookery: exiting to a stack that is not suspended');
    NookWeb.resume.delete(to);
    queueMicrotask(() => {
      _emscripten_stack_set_limits(HEAPU32[(to + 8) >>> 2], HEAPU32[(to + 12) >>> 2]);
      stackRestore(HEAPU32[(to + 4) >>> 2]);
      r();
    });
  },

  // Waits for an animation frame, at most one per interval_ms on average (a 120 Hz or
  // 144 Hz screen still runs the game at its own speed). 0 means every frame.
  nook_frame_wait_js__async: true,
  nook_frame_wait_js__deps: ['$NookWeb', '$stackSave', '$stackRestore'],
  nook_frame_wait_js: (interval) => {
    const sp = stackSave();
    return new Promise((r) => {
      if (Module.nookBeforeFrame) try { Module.nookBeforeFrame(); } catch (e) { err(e); }
      const done = (now) => {
        if (interval > 0) {
          if (!NookWeb.nextFrame || now - NookWeb.nextFrame > interval * 4) NookWeb.nextFrame = now;
          NookWeb.nextFrame += interval;
        }
        r();
      };
      // A hidden tab gets no animation frames; keep the game ticking there.
      if (typeof document !== 'undefined' && document.hidden) {
        setTimeout(() => done(performance.now()), Math.max(interval, 16));
        return;
      }
      const tick = (now) => {
        if (interval > 0 && NookWeb.nextFrame && now < NookWeb.nextFrame - 4) requestAnimationFrame(tick);
        else done(now);
      };
      requestAnimationFrame(tick);
    }).then(() => stackRestore(sp));
  },

  // Sleeps of 4 ms or more use a timer; shorter ones take one turn of the event loop.
  nook_sleep_js__async: true,
  nook_sleep_js__deps: ['$NookWeb', '$stackSave', '$stackRestore'],
  nook_sleep_js: (ms) => {
    const sp = stackSave();
    return new Promise((r) => {
      if (ms >= 4 || (typeof document !== 'undefined' && document.hidden)) setTimeout(r, Math.max(ms - 1, 1));
      else {
        if (!NookWeb.tick) {
          NookWeb.tick = new MessageChannel();
          NookWeb.ticks = [];
          NookWeb.tick.port1.onmessage = () => { const t = NookWeb.ticks.shift(); if (t) t(); };
        }
        NookWeb.ticks.push(r);
        NookWeb.tick.port2.postMessage(0);
      }
    }).then(() => stackRestore(sp));
  },

  // Saves live in the in-memory file system; the page persists them (Module.nookSavesDirty).
  nook_saves_dirty_js: () => {
    if (Module.nookSavesDirty) Module.nookSavesDirty();
  },

  // An HD texture's file is still an empty placeholder: the page fetches it into the file system (and dedups).
  nook_tex_fetch_js: (path) => {
    if (Module.nookTexFetch) Module.nookTexFetch(UTF8ToString(path));
  },

  // ---- the shared town (web_town.c): the page's link to the bot (Module.nookTown) ----
  // nookTown = { on, seat, inbox: [Uint8Array], send(Uint8Array), event(obj), labels(Float32Array) }
  nook_town_on: () => (Module.nookTown && Module.nookTown.on ? 1 : 0),
  nook_town_need_save: () => (Module.nookTown && Module.nookTown.needSave ? 1 : 0),
  nook_town_debug_save: () => {
    const t = Module.nookTown;
    if (!t || !t.debugSave) return 0;
    const v = t.debugSave === true ? 1 : Number(t.debugSave) || 0;   // (tests: 1 = save now, 2 = Nook's first job done)
    t.debugSave = false;
    return v;
  },
  // (tests: where debug action 3 puts the player)
  nook_town_debug_pos: (ptr) => {
    const t = Module.nookTown, p = (t && t.debugPos) || [0, 0];
    HEAPF32[ptr >> 2] = p[0]; HEAPF32[(ptr >> 2) + 1] = p[1];
  },
  // the player's Discord name, for Rover's "what's your name?" (letters, digits and spaces; up to max): 0 = none
  nook_my_name: (ptr, max) => {
    const raw = String(Module.nookMyName || '').normalize('NFKD').replace(/[^A-Za-z0-9 !%&'(),\-.:<=>?@_]/g, '').replace(/\s+/g, ' ').trim();
    const name = raw.slice(0, max).trim();
    if (!name) return 0;
    for (let i = 0; i < max; i++) HEAPU8[ptr + i] = i < name.length ? name.charCodeAt(i) : 32;
    return name.length;
  },
  nook_town_seat: () => (Module.nookTown ? Module.nookTown.seat : -1),
  nook_town_send: (ptr, len) => {
    if (Module.nookTown) Module.nookTown.send(HEAPU8.slice(ptr, ptr + len));
  },
  nook_town_recv: (ptr, max) => {
    const t = Module.nookTown;
    if (!t || !t.inbox.length) return 0;
    const m = t.inbox.shift();
    if (m.length > max) return -1;
    HEAPU8.set(m, ptr);
    return m.length;
  },
  nook_town_labels: (ptr, n) => {
    if (Module.nookTown && Module.nookTown.labels) Module.nookTown.labels(HEAPF32.slice(ptr >>> 2, (ptr >>> 2) + n));
  },
  nook_town_event: (json) => {
    if (Module.nookTown && Module.nookTown.event) {
      let m = null;
      try { m = JSON.parse(UTF8ToString(json)); } catch (e) { err(e); }
      if (m) Module.nookTown.event(m);
    }
  },

  nook_status_js: (text) => {
    if (Module.nookStatus) Module.nookStatus(UTF8ToString(text));
  },
});
