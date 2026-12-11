'use strict';
// node scripts/runtime-key.js <the built app folder, dist/win-unpacked>
// The app's "runtime": every file outside resources\ (Electron itself, its DLLs and language files). Its hash, the
// runtime key, goes in resources\runtime.txt and is printed. A small update (armeniabot-Activities-Update-<key>.exe,
// only resources\) is offered to a PC whose app has the same key (updater.js); any other PC gets the whole app.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// electron-builder writes app.asar's sha256 into the app's .exe (its INTEGRITY resource) and Windows' PE checksum
// changes with it, so the .exe differs every build even when Electron doesn't. Both are blanked before hashing. (The
// app doesn't turn on the fuse that checks that hash, enableEmbeddedAsarIntegrityValidation; if it ever does, a small
// update would have to carry the .exe too.)
function normalized(buf, name) {
  if (!/\.exe$/i.test(name) || buf.length < 0x100 || buf[0] !== 0x4d || buf[1] !== 0x5a) return buf;
  const b = Buffer.from(buf);
  const pe = b.readUInt32LE(0x3c);
  if (pe + 92 < b.length && b.readUInt32LE(pe) === 0x00004550) b.writeUInt32LE(0, pe + 24 + 64);   // OptionalHeader.CheckSum
  const re = /"alg":"SHA256","value":"[0-9a-f]{64}"/g;
  const text = b.toString('latin1');
  let m;
  while ((m = re.exec(text))) b.fill(0x30, m.index + m[0].length - 65, m.index + m[0].length - 1);
  return b;
}

function runtimeKey(root) {
  const list = [];
  (function walk(rel) {
    for (const d of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${d.name}` : d.name;
      if (!rel && d.name === 'resources') continue;
      if (d.isDirectory()) walk(r);
      else if (d.isFile()) list.push(r);
    }
  })('');
  const h = crypto.createHash('sha256');
  for (const r of list.sort()) h.update(`${r}\0${crypto.createHash('sha256').update(normalized(fs.readFileSync(path.join(root, r)), r)).digest('hex')}\n`);
  return h.digest('hex').slice(0, 16);
}

if (require.main === module) {
  const root = process.argv[2];
  if (!root || !fs.existsSync(path.join(root, 'resources'))) { console.error('usage: node scripts/runtime-key.js <dist/win-unpacked>'); process.exit(1); }
  const key = runtimeKey(root);
  fs.writeFileSync(path.join(root, 'resources', 'runtime.txt'), key + '\n');
  console.log(key);
}

module.exports = { runtimeKey, normalized };
