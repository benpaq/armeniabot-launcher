'use strict';
// The preload of Quest 64's window (src/native/quest64.js). The bot's own Quest 64 page runs in it, unchanged in what
// it does, but its N64 is the PC build of the same core instead of the WebAssembly one: q64core.js (q64-web-39 and
// newer) sees window.armeniaNativeQ64 and calls its load(), which gives back an object with q64core.js's own API.
//
//   window.armeniaNativeQ64.load({ rom, srm, canvas, log, opts, BTN, MAP })   the core, as q64core.js's load() gives it
//   .pass()   the pass the page signs in with (POST hello, "Authorization: Q64Pass <pass>")
//   .rom()    the cartridge from the ROMs folder: { name, data } or null
//   .back()   BACK: this window closes and the library comes forward
//
// The core runs inside an ArrayBuffer this page owns (q64host's q64_load hands it to the core before it starts), so
// core.M.HEAPU8 is that memory, as it is the WebAssembly memory on the web: the page's scripts (q64mods.js and the rest)
// read and write the N64's RDRAM directly (it is at offset 0, the cartridge at 8 MB). Nothing in the core calls back
// into JavaScript: the page calls in for a frame, then takes the picture and the sound.
//
// This window has contextIsolation off (the page must share the memory block with this file, which contextBridge
// can't), so this file only ever puts one object on the page; the window opens the bot's own page and nothing else.
const { ipcRenderer } = require('electron');
const fs = require('fs');
const path = require('path');

const info = ipcRenderer.sendSync('quest64:ipc', 'info') || {};
const say = t => { try { ipcRenderer.send('quest64:log', String(t)); } catch { /* gone */ } };

let lib = null;
function bind() {
  if (lib) return lib;
  const koffi = require('koffi');
  // ANGLE (libGLESv2.dll, then libEGL.dll, from native\quest64\angle) first, so the emulator's DLLs find it loaded
  if (info.angle) for (const n of ['libGLESv2.dll', 'libEGL.dll']) { try { koffi.load(path.join(info.angle, n)); } catch (e) { say(`[q64] ${n}: ${e.message}`); } }
  const L = koffi.load(info.host);
  const f = s => L.func(s);
  lib = {
    open: f('int q64_open(const char*, const char*, const char*, const char*)'),
    option: f('int q64_option(const char*, const char*)'),
    memNeed: f('uint32_t q64_mem_need()'), memOffset: f('uint32_t q64_mem_offset(uint32_t)'),
    load: f('int q64_load(const char*, const void*, uint32_t, void*, uint32_t, const void*, uint32_t)'),
    glInfo: f('const char* q64_gl_info()'),
    input: f('void q64_input(uint32_t, uint32_t, int)'),
    run: f('int q64_run()'),
    picSize: f('uint32_t q64_picture_size()'), pic: f('uint32_t q64_picture(void*, uint32_t)'),
    sound: f('uint32_t q64_sound(void*, uint32_t)'), soundDrop: f('void q64_sound_drop()'),
    stateSize: f('uint32_t q64_state_size()'), stateSave: f('uint32_t q64_state_save(void*, uint32_t)'), stateLoad: f('int q64_state_load(const void*, uint32_t)'),
    srmSize: f('uint32_t q64_srm_size()'), srmRead: f('uint32_t q64_srm_read(void*, uint32_t)'), srmWrite: f('int q64_srm_write(const void*, uint32_t)'),
    rbInit: f('int q64_rb_init(int)'), rbSave: f('int q64_rb_save(int)'), rbLoad: f('int q64_rb_load(int)'), rbResim: f('void q64_rb_resim(int)'),
    rbForget: f('void q64_rb_forget()'), rbHash: f('uint32_t q64_rb_hash(int)'), setSize: f('int q64_set_size(int, int)'),
    close: f('void q64_close()')
  };
  return lib;
}

// a fresh copy of the core's file for this page (mupen64plus keeps its state in globals: a page that reloads in the
// same process gets a new instance), and the old copies cleared away
function coreCopy() {
  const dir = info.work;
  fs.mkdirSync(dir, { recursive: true });
  for (const n of fs.readdirSync(dir)) { if (/^core-/.test(n)) { try { fs.unlinkSync(path.join(dir, n)); } catch { /* still loaded */ } } }
  const to = path.join(dir, `core-${process.pid}-${Date.now().toString(36)}${path.extname(info.core)}`);
  fs.copyFileSync(info.core, to);
  return to;
}

let opened = false;
async function load({ rom, srm, canvas, log = () => {}, opts = {}, BTN, MAP }) {
  const q = bind();
  fs.mkdirSync(info.system, { recursive: true });
  const r = q.open(coreCopy(), info.system, info.system, info.log);
  if (r < 0) throw new Error(`the N64 emulator could not start (${r}); its log: ${info.log}`);
  opened = true;
  for (const [k, v] of Object.entries(opts)) q.option(k, String(v));
  const need = q.memNeed();
  if (!need) throw new Error('the N64 emulator is too old for this page');
  const mem = new ArrayBuffer(need);
  const HEAPU8 = new Uint8Array(mem);
  const z = rom instanceof Uint8Array ? rom : new Uint8Array(rom);
  say(`[q64] cartridge: ${Object.prototype.toString.call(rom)} ${z.length} bytes`);
  const s = srm && srm.length ? (srm instanceof Uint8Array ? srm : new Uint8Array(srm)) : null;
  const rate = q.load('quest64.z64', z, z.length, mem, need, s, s ? s.length : 0);
  if (rate <= 0) throw new Error(`the N64 emulator could not start the game (${rate}); its log: ${info.log}`);
  const rdram = q.memOffset(0);
  log(`[core] native: ${q.glInfo()}; sound ${rate} Hz; memory ${(need / 1048576).toFixed(1)} MB`);
  say(`[q64] started: ${q.glInfo()}`);

  // ---- the picture: each new frame into the page's canvas (once per screen refresh)
  const g2 = canvas.getContext('2d', { alpha: false, desynchronized: true });
  let img = null, dirty = false, drawing = false;
  function draw() {
    drawing = false;
    if (!dirty) return;
    dirty = false;
    const wh = q.picSize();
    const w = wh >>> 16, h = wh & 0xffff;
    if (!w || !h) return;
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; img = null; }
    if (!img) img = g2.createImageData(w, h);
    const px = new Uint8Array(img.data.buffer, img.data.byteOffset, img.data.byteLength);
    if (q.pic(px, px.length)) g2.putImageData(img, 0, 0);
  }
  const newPicture = () => { dirty = true; if (!drawing) { drawing = true; requestAnimationFrame(draw); } };

  // ---- the sound: the core's samples, played through a master volume and a bass shelf (q64core.js's own)
  const audio = { vol: 1, duck: 1, ctx: null, master: null, low: null, at: 0 };
  try {
    const ac = new AudioContext({ latencyHint: 'interactive' });
    const master = ac.createGain(); master.gain.value = 1;
    const low = ac.createBiquadFilter(); low.type = 'lowshelf'; low.frequency.value = 160; low.gain.value = 0;
    master.connect(low); low.connect(ac.destination);
    Object.assign(audio, { ctx: ac, master, low });
  } catch (e) { log(`[core] no sound: ${e.message || e}`); }
  const sbuf = new Int16Array(8192 * 2);
  function pumpSound() {
    const n = q.sound(sbuf, 8192);
    const ac = audio.ctx;
    if (!n || !ac || ac.state !== 'running') return;
    const now = ac.currentTime;
    if (audio.at < now + 0.02 || audio.at > now + 0.25) audio.at = now + 0.05;   // (start, a gap, or too far behind: catch up)
    const b = ac.createBuffer(2, n, rate);
    const L = b.getChannelData(0), R = b.getChannelData(1);
    for (let i = 0; i < n; i++) { L[i] = sbuf[i * 2] / 32768; R[i] = sbuf[i * 2 + 1] / 32768; }
    const src = ac.createBufferSource();
    src.buffer = b; src.connect(audio.master); src.start(audio.at);
    audio.at += n / rate;
  }

  // ---- the pad: q64core.js's own mapping onto EmulatorJS's input numbers (the core answers them the same way)
  const held = new Int32Array(24).fill(-1);
  function setInput(i, v) { if (held[i] !== v) { held[i] = v; q.input(0, i, v); } }
  function setPad(pad) {
    const b = pad.b | 0;
    for (const [bit, i, on] of MAP) setInput(i, b & bit ? on : 0);
    const x = Math.max(-127, Math.min(127, pad.x | 0)), y = Math.max(-127, Math.min(127, pad.y | 0));
    setInput(16, x > 0 ? Math.round(x * 0x7fff / 127) : 0); setInput(17, x < 0 ? Math.round(-x * 0x7fff / 127) : 0);
    setInput(18, y > 0 ? Math.round(y * 0x7fff / 127) : 0); setInput(19, y < 0 ? Math.round(-y * 0x7fff / 127) : 0);
  }
  for (let i = 0; i < 24; i++) setInput(i, 0);

  let ran = 0;
  const hashOf = () => {
    const H = new Int32Array(mem, rdram, 0x100000);   // 4 MB, as on the web
    let a = 0x811c9dc5 | 0, b = 0x12345678 | 0;
    for (let i = 0; i < H.length; i++) { const v = H[i]; a = Math.imul(a ^ v, 16777619); b = (b + v + (b << 5)) | 0; }
    return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
  };
  const setVol = () => { if (audio.master) audio.master.gain.value = audio.vol * audio.duck; };
  const core = {
    log, native: true,
    M: { HEAPU8 }, F: {}, BTN,
    get ran() { return ran; },
    ready: () => true,
    frame(pad) {
      setPad(pad || { b: 0, x: 0, y: 0 });
      if (q.run()) newPicture();
      ran++;
      pumpSound();
      return true;
    },
    rdramBase: () => rdram,
    setSize: (w, h) => q.setSize(w | 0, h | 0) === 1,
    rb: {
      init: n => q.rbInit(n) > 0,
      save: k => q.rbSave(k) === 1,
      load: k => q.rbLoad(k),
      forget: () => q.rbForget(),
      again(pad) {
        setPad(pad || { b: 0, x: 0, y: 0 });
        q.rbResim(1);
        try { q.run(); } finally { q.rbResim(0); }
        ran++;
        return true;
      },
      hash() { const a = q.rbHash(0) >>> 0, b = q.rbHash(1) >>> 0; return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0'); }
    },
    hash: hashOf,
    saveState() {
      const n = q.stateSize();
      const out = new Uint8Array(n);
      const got = q.stateSave(out, n);
      if (!got) throw new Error('could not make a snapshot');
      return got === n ? out : out.slice(0, got);
    },
    loadState(bytes, target) {
      const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      if (!q.stateLoad(b, b.length)) { log('[core] the snapshot did not go in'); return false; }
      if (target && hashOf() !== target) { log('[core] the snapshot went in, but the memory is not the same'); return false; }
      return true;
    },
    readSrm() {
      const n = q.srmSize();
      if (!n) return null;
      const out = new Uint8Array(n);
      return q.srmRead(out, n) ? out : null;
    },
    writeSrm(bytes) { const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes); return q.srmWrite(b, b.length) === 1; },
    setVolume(v) { audio.vol = v; setVol(); },
    duck(k) { audio.duck = k; setVol(); },
    bass(sec = 4) {
      const l = audio.low, ac = audio.ctx;
      if (!l || !ac) return;
      const t = ac.currentTime;
      l.gain.cancelScheduledValues(t); l.gain.setValueAtTime(l.gain.value, t); l.gain.linearRampToValueAtTime(22, t + 0.08);
      l.gain.setValueAtTime(22, t + sec); l.gain.linearRampToValueAtTime(0, t + sec + 0.6);
    },
    soundBlocked: () => !!(audio.ctx && audio.ctx.state === 'suspended'),
    resumeSound: () => { if (audio.ctx && audio.ctx.state === 'suspended') audio.ctx.resume().catch(() => {}); }
  };
  return core;
}

// the FULL SCREEN button (every native port, benpaq 2026-12-06). The page has its own bar of buttons along the top that
// shows while the mouse moves (#hud): the button goes in it, before Keys, in the page's own look; F11 and Alt+Enter do
// the same (the window does those). A page without that bar gets a pill top left that shows while the mouse moves.
function fullscreenButton() {
  if (document.getElementById('nativeFullscreen')) return;
  const hud = document.getElementById('hud');
  const b = document.createElement('button');
  b.id = 'nativeFullscreen'; b.tabIndex = -1; b.title = 'Full screen (F11)';
  const icon = on => `<svg width="12" height="12" viewBox="0 0 13 13" fill="none" stroke="#f2c14e" stroke-width="1.6" style="vertical-align:-1px;margin-right:6px">${on
    ? '<path d="M4.5 0v4.5H0M8.5 0v4.5H13M0 8.5h4.5V13M13 8.5H8.5V13"/>'
    : '<path d="M0 4.5V0h4.5M8.5 0H13v4.5M0 8.5V13h4.5M8.5 13H13V8.5"/>'}</svg>`;
  let on = false;
  // (in the page's bar: the icon only, as its other small buttons, so the bar still fits)
  const draw = () => { b.innerHTML = hud ? icon(on).replace('margin-right:6px', 'margin:0 1px') : `${icon(on)}${on ? 'EXIT FULL SCREEN&nbsp; (F11)' : 'FULL SCREEN&nbsp; (F11)'}`; b.title = on ? 'Leave full screen (F11)' : 'Full screen (F11)'; };
  draw();
  b.addEventListener('mousedown', e => e.preventDefault());   // (the game keeps the keyboard)
  b.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); ipcRenderer.send('quest64:fullscreen'); });
  ipcRenderer.on('quest64:fullscreen', (e, v) => { on = !!v; draw(); });
  if (hud) {
    b.className = 'small';
    const keys = document.getElementById('keysBtn');
    if (keys && keys.parentElement === hud) hud.insertBefore(b, keys); else hud.appendChild(b);
    return;
  }
  b.style.cssText = 'position:fixed;left:10px;top:10px;z-index:2147483646;padding:7px 14px 7px 11px;border-radius:999px;'
    + 'border:1px solid rgba(255,255,255,.25);background:rgba(8,13,18,.72);color:#ebf2fa;font:600 13px Figtree,system-ui,sans-serif;'
    + 'letter-spacing:.04em;cursor:pointer;opacity:0;transition:opacity .4s;pointer-events:none';
  let idle = null;
  window.addEventListener('mousemove', () => {
    b.style.opacity = '1'; b.style.pointerEvents = 'auto';
    clearTimeout(idle);
    idle = setTimeout(() => { b.style.opacity = '0'; b.style.pointerEvents = 'none'; }, 2500);
  }, { passive: true });
  document.body.appendChild(b);
}
window.addEventListener('DOMContentLoaded', fullscreenButton);

// the core stops before this page's memory goes away
window.addEventListener('pagehide', () => { if (opened && lib) { opened = false; try { lib.close(); } catch { /* gone */ } } });

window.armeniaNativeQ64 = Object.freeze({
  version: 1,
  load,
  pass: () => String(info.pass || ''),
  rom: async () => {
    const r = ipcRenderer.sendSync('quest64:ipc', 'rom');
    return r && r.data ? { name: String(r.name || 'Quest 64.z64'), data: r.data } : null;
  },
  back: () => ipcRenderer.sendSync('quest64:ipc', 'back')
});
