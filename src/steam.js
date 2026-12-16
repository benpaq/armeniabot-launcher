'use strict';
// "Add to Steam" (Steam Deck build, 2026-12-16). On Linux (a Steam Deck's Desktop Mode, or any Linux PC with Steam)
// the app puts itself in Steam's library as a non-Steam game, with its own artwork, so it opens from Gaming Mode like
// any game:
//   1. the AppImage is copied to ~/Applications/armeniabot-Activities.AppImage (unless it already runs from there), so
//      Steam's shortcut keeps working when the downloaded copy is deleted; updates replace that file (updater.js)
//   2. every Steam account on this computer gets the shortcut in userdata/<id>/config/shortcuts.vdf (Steam's binary
//      KeyValues), the first time with a backup of the file as it was (shortcuts.vdf.armeniabot-backup)
//   3. its pictures go in userdata/<id>/config/grid/ (<appid>p.png the tall cover, <appid>.png the wide one,
//      <appid>_hero.png and <appid>_logo.png the game page's banner), from src/steam/ (scripts/steam-art.py)
//   4. a menu entry for the desktop (~/.local/share/applications/armeniabot-activities.desktop)
// Steam reads shortcuts.vdf when it starts, so a running Steam needs a restart to show it (restartSteam()).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const NAME = 'armeniabot Activities';
const FILE = 'armeniabot-Activities.AppImage';
const DESKTOP_ID = 'armeniabot-activities';

// ---- Steam's binary KeyValues (shortcuts.vdf): 0x00 map, 0x01 string, 0x02 int32, 0x08 end of map; the rarer
// kinds (float, pointer, colour, uint64, int64) are kept as their raw bytes so a file is written back as it was read
const T = { MAP: 0, STR: 1, INT: 2, FLOAT: 3, PTR: 4, WSTR: 5, COLOR: 6, U64: 7, END: 8, I64: 10 };
const RAW_SIZE = { [T.FLOAT]: 4, [T.PTR]: 4, [T.COLOR]: 4, [T.U64]: 8, [T.I64]: 8 };

// a map is an array of [key, value] (order kept); value: { t, v } where v is a string, a number, raw bytes or a map
function parseVdf(buf) {
  let i = 0;
  const cstr = () => {
    const end = buf.indexOf(0, i);
    if (end < 0) throw new Error('shortcuts.vdf: a name with no end');
    const s = buf.toString('utf8', i, end);
    i = end + 1;
    return s;
  };
  function map() {
    const out = [];
    for (;;) {
      if (i >= buf.length) throw new Error('shortcuts.vdf: ends too soon');
      const t = buf[i++];
      if (t === T.END) return out;
      const key = cstr();
      if (t === T.MAP) out.push([key, { t, v: map() }]);
      else if (t === T.STR) out.push([key, { t, v: cstr() }]);
      else if (t === T.INT) { out.push([key, { t, v: buf.readInt32LE(i) }]); i += 4; }
      else if (RAW_SIZE[t]) { out.push([key, { t, v: Buffer.from(buf.subarray(i, i + RAW_SIZE[t])) }]); i += RAW_SIZE[t]; }
      else throw new Error(`shortcuts.vdf: unknown kind ${t}`);
    }
  }
  const root = [];
  while (i < buf.length) {
    const t = buf[i++];
    if (t === T.END) continue;                         // (the file's own closing byte)
    if (t !== T.MAP) throw new Error('shortcuts.vdf: not a map at the top');
    const key = cstr();
    root.push([key, { t, v: map() }]);
  }
  return root;
}

function writeVdf(root) {
  const parts = [];
  const cstr = s => { parts.push(Buffer.from(String(s), 'utf8'), Buffer.from([0])); };
  function map(m) {
    for (const [k, { t, v }] of m) {
      parts.push(Buffer.from([t]));
      cstr(k);
      if (t === T.MAP) map(v);
      else if (t === T.STR) cstr(v);
      else if (t === T.INT) { const b = Buffer.alloc(4); b.writeInt32LE(v | 0); parts.push(b); }
      else parts.push(Buffer.from(v));
    }
    parts.push(Buffer.from([T.END]));
  }
  map(root);
  return Buffer.concat(parts);
}

const S = v => ({ t: T.STR, v: String(v) });
const I = v => ({ t: T.INT, v: v | 0 });
const get = (m, k) => { const e = m.find(([kk]) => kk.toLowerCase() === k.toLowerCase()); return e ? e[1].v : undefined; };
function put(m, k, val) {
  const e = m.find(([kk]) => kk.toLowerCase() === k.toLowerCase());
  if (e) e[1] = val; else m.push([k, val]);
}

// ---- the shortcut's id: what Steam itself gives a non-Steam game (the CRC-32 of the program and its name, top bit
// set). The pictures in grid/ are named by it; steam://rungameid/ uses it shifted up 32 bits with 0x02000000.
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(str) {
  let c = 0xffffffff;
  for (const b of Buffer.from(str, 'utf8')) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
const appIdFor = (exe, name = NAME) => (crc32(`"${exe}"${name}`) | 0x80000000) >>> 0;
const gameIdFor = appId => (BigInt(appId) << 32n | 0x02000000n).toString();

// ---- where Steam keeps each account's files (the usual install, the old ~/.steam link, and Flathub's Steam)
function steamRoots(home = os.homedir()) {
  const c = [path.join(home, '.local', 'share', 'Steam'), path.join(home, '.steam', 'steam'), path.join(home, '.steam', 'root'),
    path.join(home, '.var', 'app', 'com.valvesoftware.Steam', '.local', 'share', 'Steam')];
  const seen = new Set(), out = [];
  for (const d of c) {
    let real;
    try { real = fs.realpathSync(d); } catch { continue; }
    if (seen.has(real) || !fs.existsSync(path.join(real, 'userdata'))) continue;
    seen.add(real);
    out.push(real);
  }
  return out;
}
// every Steam account that has signed in on this computer: userdata/<account id>/config
function accounts(home) {
  const out = [];
  for (const root of steamRoots(home)) {
    let ids = [];
    try { ids = fs.readdirSync(path.join(root, 'userdata')); } catch { continue; }
    for (const id of ids) {
      if (!/^\d+$/.test(id) || id === '0') continue;
      const config = path.join(root, 'userdata', id, 'config');
      if (fs.existsSync(config)) out.push({ root, id, config });
    }
  }
  return out;
}

function readShortcuts(file) {
  if (!fs.existsSync(file)) return [['shortcuts', { t: T.MAP, v: [] }]];
  const root = parseVdf(fs.readFileSync(file));
  if (!root.find(([k]) => k.toLowerCase() === 'shortcuts')) root.push(['shortcuts', { t: T.MAP, v: [] }]);
  return root;
}
const shortcutsOf = root => root.find(([k]) => k.toLowerCase() === 'shortcuts')[1].v;
const unquote = s => String(s || '').replace(/^"(.*)"$/, '$1');
// this app's entry: the same program, or (an older copy somewhere else) the same name with an AppImage
function findOurs(list, exe) {
  return list.find(([, e]) => unquote(get(e.v, 'Exe')) === exe)
    || list.find(([, e]) => get(e.v, 'AppName') === NAME && /\.AppImage$/i.test(unquote(get(e.v, 'Exe'))));
}

// Is it in Steam already (any account), with this program?
function added({ home = os.homedir(), exe } = {}) {
  for (const a of accounts(home)) {
    try { if (findOurs(shortcutsOf(readShortcuts(path.join(a.config, 'shortcuts.vdf'))), exe)) return true; } catch { /* a file we can't read */ }
  }
  return false;
}
const hasSteam = (home = os.homedir()) => accounts(home).length > 0;

// Steam running? (its client process; a restart is needed before it shows a new shortcut)
function steamRunning(proc = '/proc') {
  let pids = [];
  try { pids = fs.readdirSync(proc).filter(p => /^\d+$/.test(p)); } catch { return false; }
  for (const p of pids) {
    try { if (/^steam$/.test(fs.readFileSync(path.join(proc, p, 'comm'), 'utf8').trim())) return true; } catch { /* gone */ }
  }
  return false;
}

// the AppImage where Steam's shortcut will point: ~/Applications/armeniabot-Activities.AppImage
function placeAppImage({ home = os.homedir(), appImage }) {
  if (!appImage || !fs.existsSync(appImage)) throw new Error('This copy isn\'t an AppImage, so there is nothing for Steam to start.');
  const dir = path.join(home, 'Applications');
  const target = path.join(dir, FILE);
  if (path.resolve(appImage) === path.resolve(target)) return target;
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(appImage, target + '.part');
  fs.chmodSync(target + '.part', 0o755);
  fs.renameSync(target + '.part', target);
  return target;
}

function writeAtomic(file, buf) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file + '.part', buf);
  fs.renameSync(file + '.part', file);
}

// add (or bring up to date) the shortcut for every account; art: the folder with capsule/wide/hero/logo/icon.png
function addToSteam({ home = os.homedir(), appImage, art, log = () => {} }) {
  const list = accounts(home);
  if (!list.length) throw new Error('Steam isn\'t set up on this computer (no Steam account folder was found).');
  const exe = placeAppImage({ home, appImage });
  const appId = appIdFor(exe);
  // the icon in a place of the user's own (the AppImage's insides change with every update)
  const icon = path.join(home, '.local', 'share', 'icons', 'hicolor', '256x256', 'apps', `${DESKTOP_ID}.png`);
  try { writeAtomic(icon, fs.readFileSync(path.join(art, 'icon.png'))); } catch (err) { log('[steam] icon:', err.message); }
  let n = 0;
  for (const a of list) {
    const file = path.join(a.config, 'shortcuts.vdf');
    const root = readShortcuts(file);
    const sc = shortcutsOf(root);
    let entry = findOurs(sc, exe);
    if (!entry) {
      const next = sc.reduce((m, [k]) => (/^\d+$/.test(k) ? Math.max(m, Number(k) + 1) : m), 0);
      entry = [String(next), { t: T.MAP, v: [] }];
      sc.push(entry);
    }
    const e = entry[1].v;
    put(e, 'appid', I(appId | 0));
    put(e, 'AppName', S(NAME));
    put(e, 'Exe', S(`"${exe}"`));
    put(e, 'StartDir', S(`"${path.dirname(exe)}/"`));
    put(e, 'icon', S(icon));
    if (get(e, 'ShortcutPath') === undefined) put(e, 'ShortcutPath', S(''));
    if (get(e, 'LaunchOptions') === undefined) put(e, 'LaunchOptions', S(''));
    put(e, 'IsHidden', I(0));
    put(e, 'AllowDesktopConfig', I(1));
    put(e, 'AllowOverlay', I(1));
    if (get(e, 'OpenVR') === undefined) put(e, 'OpenVR', I(0));
    if (get(e, 'Devkit') === undefined) put(e, 'Devkit', I(0));
    if (get(e, 'DevkitGameID') === undefined) put(e, 'DevkitGameID', S(''));
    if (get(e, 'DevkitOverrideAppID') === undefined) put(e, 'DevkitOverrideAppID', I(0));
    if (get(e, 'LastPlayTime') === undefined) put(e, 'LastPlayTime', I(0));
    if (get(e, 'FlatpakAppID') === undefined) put(e, 'FlatpakAppID', S(''));
    if (get(e, 'tags') === undefined) put(e, 'tags', { t: T.MAP, v: [] });
    const backup = file + '.armeniabot-backup';
    if (fs.existsSync(file) && !fs.existsSync(backup)) fs.copyFileSync(file, backup);
    writeAtomic(file, writeVdf(root));
    // the pictures, named by the shortcut's id
    const grid = path.join(a.config, 'grid');
    fs.mkdirSync(grid, { recursive: true });
    for (const [from, to] of [['capsule.png', `${appId}p.png`], ['wide.png', `${appId}.png`], ['hero.png', `${appId}_hero.png`], ['logo.png', `${appId}_logo.png`], ['icon.png', `${appId}_icon.png`]]) {
      try { fs.copyFileSync(path.join(art, from), path.join(grid, to)); } catch (err) { log('[steam] picture', from, err.message); }
    }
    n++;
    log('[steam] added for account', a.id, 'appid', String(appId));
  }
  // a menu entry for the desktop too
  try {
    writeAtomic(path.join(home, '.local', 'share', 'applications', `${DESKTOP_ID}.desktop`), Buffer.from([
      '[Desktop Entry]', 'Type=Application', `Name=${NAME}`, 'Comment=The armeniabot game library',
      `Exec="${exe}" %U`, `Icon=${icon}`, 'Terminal=false', 'Categories=Game;', 'StartupWMClass=armeniabot Activities', ''
    ].join('\n')));
  } catch (err) { log('[steam] menu entry:', err.message); }
  return { accounts: n, exe, appId, gameId: gameIdFor(appId), running: steamRunning() };
}

// Steam closes and opens again (so it reads the new shortcut). Steam's own "-shutdown", then a new Steam once the old
// one has gone (at most 30 s).
function restartSteam({ log = () => {} } = {}) {
  return new Promise(resolve => {
    try { spawn('steam', ['-shutdown'], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref(); } catch { /* no steam command */ }
    const t0 = Date.now();
    const tick = setInterval(() => {
      if (steamRunning() && Date.now() - t0 < 30000) return;
      clearInterval(tick);
      try { spawn('steam', [], { detached: true, stdio: 'ignore' }).on('error', err => log('[steam] start:', err.message)).unref(); } catch (err) { log('[steam] start:', err.message); }
      resolve(true);
    }, 700);
  });
}

module.exports = { parseVdf, writeVdf, crc32, appIdFor, gameIdFor, steamRoots, accounts, added, hasSteam, addToSteam, steamRunning, restartSteam, placeAppImage, NAME, FILE, T };
