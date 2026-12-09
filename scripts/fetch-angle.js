'use strict';
// ANGLE (libEGL.dll + libGLESv2.dll: OpenGL ES on Direct3D 11) for Quest 64's PC emulator, into native/quest64/angle/
// before the app is built (build.yml, test.yml). Electron 44 and newer have ANGLE inside electron.exe with nothing
// exported, so the emulator can't use the app's own: these two DLLs come from Electron 43.0.0's Windows release
// (Chromium's ANGLE, BSD-licensed, needing only Windows' own DLLs) and must match the sha256s below. Not kept in git.
//   node scripts/fetch-angle.js            download + check + unpack (skipped when it's already there)
//   node scripts/fetch-angle.js <zip>      the same from electron-v43.0.0-win32-x64.zip already on this PC
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const URL_ = 'https://github.com/electron/electron/releases/download/v43.0.0/electron-v43.0.0-win32-x64.zip';
const FILES = {
  'libEGL.dll': 'd158fd5973c9827ebbccb28cc15056503490ed2f9c6ce9ff426586eee4cc21d8',
  'libGLESv2.dll': '81377041d32990dbc7a6224606675c98d814d84ca38bb6534a1c878da80393b0'
};
const DEST = path.join(__dirname, '..', 'native', 'quest64', 'angle');
const sha = b => crypto.createHash('sha256').update(b).digest('hex');

async function main() {
  const have = Object.entries(FILES).every(([n, h]) => { try { return sha(fs.readFileSync(path.join(DEST, n))) === h; } catch { return false; } });
  if (have) { console.log('ANGLE is already in native/quest64/angle'); return; }
  let buf;
  if (process.argv[2]) buf = fs.readFileSync(process.argv[2]);
  else {
    console.log('downloading', URL_);
    const r = await fetch(URL_);
    if (!r.ok) throw new Error(`download failed: ${r.status}`);
    buf = Buffer.from(await r.arrayBuffer());
  }
  const yauzl = require('yauzl');
  const got = await new Promise((resolve, reject) => {
    yauzl.fromBuffer(buf, { lazyEntries: true }, (err, zip) => {
      if (err) return reject(err);
      const out = {};
      zip.on('error', reject);
      zip.on('end', () => resolve(out));
      zip.on('entry', e => {
        if (!FILES[e.fileName]) { zip.readEntry(); return; }
        zip.openReadStream(e, (e2, rs) => {
          if (e2) return reject(e2);
          const parts = [];
          rs.on('error', reject);
          rs.on('data', d => parts.push(d));
          rs.on('end', () => { out[e.fileName] = Buffer.concat(parts); zip.readEntry(); });
        });
      });
      zip.readEntry();
    });
  });
  for (const [n, h] of Object.entries(FILES)) {
    if (!got[n]) throw new Error(`${n} was not in the zip`);
    if (sha(got[n]) !== h) throw new Error(`${n}: sha256 ${sha(got[n])}, expected ${h}`);
  }
  fs.mkdirSync(DEST, { recursive: true });
  for (const n of Object.keys(FILES)) fs.writeFileSync(path.join(DEST, n), got[n]);
  console.log('ANGLE in native/quest64/angle:', Object.keys(FILES).join(', '));
}

main().catch(err => { console.error(err.message || err); process.exit(1); });
