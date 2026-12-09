'use strict';
// Quest 64's emulator in a real app window, as the game runs it: Electron opens a window with the Quest 64 preload
// (src/native/q64-preload.js: koffi, ANGLE on Windows (scripts/fetch-angle.js), q64host + the core from native/quest64/bin or
// ARMENIABOT_Q64_BIN), and a page that loads a made-up cartridge (test/fixtures/q64-cart.js) through
// window.armeniaNativeQ64.load, as q64core.js does, then runs frames, reads the N64's memory, and saves + loads a state.
//   npx electron scripts/q64-smoke.js        (exit code 0 = it all worked; the CI's Windows test job runs it)
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { binaries } = require('../src/native/quest64');
const { cart } = require('../test/fixtures/q64-cart');

const ROOT = path.join(__dirname, '..');
const bin = binaries(process.env.ARMENIABOT_Q64_BIN || path.join(ROOT, 'native', 'quest64', 'bin'));
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'q64smoke-'));
const logFile = path.join(work, 'quest64-native.log');
const info = {
  pass: 'ab'.repeat(24), host: bin.host, core: bin.core,
  angle: process.platform === 'win32' ? path.join(ROOT, 'native', 'quest64', 'angle') : '',
  work: path.join(work, 'run'), system: path.join(work, 'system'), log: logFile
};
const done = (code, msg) => {
  console.log(msg);
  if (code) { try { console.log(fs.readFileSync(logFile, 'utf8').slice(-4000)); } catch { /* none */ } }
  app.exit(code);
};
setTimeout(() => done(1, 'FAIL: timed out'), 90000).unref();

ipcMain.on('quest64:ipc', (e, ch) => { e.returnValue = ch === 'info' ? info : null; });
ipcMain.on('quest64:log', (e, line) => console.log(line));

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false, width: 640, height: 480,
    webPreferences: { preload: path.join(ROOT, 'src', 'native', 'q64-preload.js'), contextIsolation: false, sandbox: false, nodeIntegration: false, backgroundThrottling: false }
  });
  const rom = cart(7).toString('base64');
  // twice: the second time after the page reloads in the same window (a new copy of the core in the same process)
  for (let round = 1; round <= 2; round++) {
  if (round === 1) await win.loadURL('data:text/html,<canvas id=c></canvas>');
  else await new Promise(ok => { win.webContents.once('did-finish-load', ok); win.webContents.reload(); });
  const r = await win.webContents.executeJavaScript(`(async () => {
    const N = window.armeniaNativeQ64;
    if (!N || typeof N.load !== 'function') return { err: 'no armeniaNativeQ64' };
    const lines = [];
    const rom = Uint8Array.from(atob(${JSON.stringify(rom)}), ch => ch.charCodeAt(0));
    const core = await N.load({ rom, srm: null, canvas: document.getElementById('c'), log: t => lines.push(t), opts: {}, BTN: {}, MAP: [] });
    const dv = new DataView(core.M.HEAPU8.buffer);
    const counter = () => dv.getUint32(core.rdramBase() + 0x100000, true);
    for (let i = 0; i < 30; i++) core.frame();
    const c30 = counter();
    const st = core.saveState();
    for (let i = 0; i < 20; i++) core.frame();
    const c50 = counter();
    const back = core.loadState(st);
    for (let i = 0; i < 20; i++) core.frame();
    const again = counter();
    const rb = core.rb.init(2) && core.rb.save(0);
    const size = core.setSize(320, 240);
    for (let i = 0; i < 3; i++) core.frame();
    return { lines, c30, c50, back, again, rb, size, ran: core.ran, state: st.length };
  })().catch(e => ({ err: String(e && e.stack || e) }))`);
  if (r.err) return done(1, 'FAIL: ' + r.err);
  console.log(JSON.stringify(r, null, 1));
  const gl = r.lines.join(' ');
  const ok = r.c30 > 0 && r.c30 % 7 === 0 && r.c50 > r.c30 && r.back && r.again === r.c50 && r.rb && r.size && r.ran === 73
    && (process.platform !== 'win32' || /ANGLE|Direct3D|D3D/i.test(gl));
  if (!ok) return done(1, `FAIL (round ${round}): see above`);
  console.log(`round ${round} OK`);
  }
  done(0, 'OK: the emulator ran in an app window, and again after the page reloaded');
});
