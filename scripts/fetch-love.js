'use strict';
// LÖVE 11.5 for Windows (64-bit), the engine Procedural Crystal's native port runs on (src/native/host.js), into
// native/love/ before the app is built (build.yml). It comes from LÖVE's own GitHub release and must match the
// sha256 below, so the app always ships the exact files this was tested with. Not kept in git (.gitignore).
// LÖVE is zlib-licensed (native/love/license.txt goes with it).
//   node scripts/fetch-love.js            download + check + unpack (skipped when it's already there)
//   node scripts/fetch-love.js <zip>      the same from a zip already on this PC
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const URL_ = 'https://github.com/love2d/love/releases/download/11.5/love-11.5-win64.zip';
const SHA256 = 'ba6e56be2685e53c817749c4a5007f51137136fe5a3ab64920508babc2e74369';
const KEEP = /^(love\.exe|love\.dll|lua51\.dll|mpg123\.dll|msvcp120\.dll|msvcr120\.dll|OpenAL32\.dll|SDL2\.dll|license\.txt)$/;
const DEST = path.join(__dirname, '..', 'native', 'love');

// (2026-12-16, the Steam Deck build) on Linux: LÖVE 11.5's own AppImage, unpacked into native/love (AppRun, bin/love,
// lib/, share/), so the app's own AppImage can start it without FUSE (src/native/host.js runs its AppRun)
const LINUX_URL = 'https://github.com/love2d/love/releases/download/11.5/love-11.5-x86_64.AppImage';
const LINUX_SHA256 = '65a673406431eff7167a15a032bf7a2e4ba50108e091eb7b176465831f9b5e00';

async function linux() {
  const stamp = path.join(DEST, '.sha256');
  if (fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8').trim() === LINUX_SHA256 && fs.existsSync(path.join(DEST, 'AppRun'))) {
    console.log('LÖVE 11.5 (Linux) is already in native/love');
    return;
  }
  let buf;
  if (process.argv[2] && process.argv[2] !== '--linux') buf = fs.readFileSync(process.argv[2]);
  else {
    console.log('downloading', LINUX_URL);
    const r = await fetch(LINUX_URL);
    if (!r.ok) throw new Error(`download failed: ${r.status}`);
    buf = Buffer.from(await r.arrayBuffer());
  }
  const got = crypto.createHash('sha256').update(buf).digest('hex');
  if (got !== LINUX_SHA256) throw new Error(`love-11.5-x86_64.AppImage: sha256 ${got}, expected ${LINUX_SHA256}`);
  const os = require('os');
  const { execFileSync } = require('child_process');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'love-'));
  const img = path.join(tmp, 'love.AppImage');
  fs.writeFileSync(img, buf, { mode: 0o755 });
  // (an AppImage unpacks itself: no FUSE needed for that)
  execFileSync(img, ['--appimage-extract'], { cwd: tmp, stdio: 'ignore' });
  const root = path.join(tmp, 'squashfs-root');
  fs.rmSync(DEST, { recursive: true, force: true });
  fs.mkdirSync(DEST, { recursive: true });
  for (const n of ['AppRun', 'bin', 'lib', 'share', 'license.txt']) fs.cpSync(path.join(root, n), path.join(DEST, n), { recursive: true, dereference: false });
  fs.rmSync(tmp, { recursive: true, force: true });
  if (!fs.existsSync(path.join(DEST, 'bin', 'love'))) throw new Error('bin/love was not in the AppImage');
  fs.writeFileSync(stamp, LINUX_SHA256 + '\n');
  console.log('LÖVE 11.5 (Linux) in native/love:', fs.readdirSync(DEST).sort().join(', '));
}

async function main() {
  if (process.platform === 'linux' || process.argv.includes('--linux')) return linux();
  const stamp = path.join(DEST, '.sha256');
  if (fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8').trim() === SHA256 && fs.existsSync(path.join(DEST, 'love.exe'))) {
    console.log('LÖVE 11.5 is already in native/love');
    return;
  }
  let buf;
  if (process.argv[2]) buf = fs.readFileSync(process.argv[2]);
  else {
    console.log('downloading', URL_);
    const r = await fetch(URL_);
    if (!r.ok) throw new Error(`download failed: ${r.status}`);
    buf = Buffer.from(await r.arrayBuffer());
  }
  const got = crypto.createHash('sha256').update(buf).digest('hex');
  if (got !== SHA256) throw new Error(`love-11.5-win64.zip: sha256 ${got}, expected ${SHA256}`);
  fs.rmSync(DEST, { recursive: true, force: true });
  fs.mkdirSync(DEST, { recursive: true });
  const yauzl = require('yauzl');
  const names = await new Promise((resolve, reject) => {
    yauzl.fromBuffer(buf, { lazyEntries: true }, (err, zip) => {
      if (err) return reject(err);
      const out = [];
      zip.on('error', reject);
      zip.on('end', () => resolve(out));
      zip.on('entry', e => {
        const name = path.posix.basename(e.fileName);
        if (/\/$/.test(e.fileName) || !KEEP.test(name)) { zip.readEntry(); return; }
        zip.openReadStream(e, (e2, rs) => {
          if (e2) return reject(e2);
          const ws = fs.createWriteStream(path.join(DEST, name));
          rs.on('error', reject);
          ws.on('error', reject);
          ws.on('finish', () => { out.push(name); zip.readEntry(); });
          rs.pipe(ws);
        });
      });
      zip.readEntry();
    });
  });
  if (!names.includes('love.exe')) throw new Error('love.exe was not in the zip');
  fs.writeFileSync(stamp, SHA256 + '\n');
  console.log('LÖVE 11.5 in native/love:', names.sort().join(', '));
}

main().catch(err => { console.error(err.message || err); process.exit(1); });
