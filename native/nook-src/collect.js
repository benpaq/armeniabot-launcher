'use strict';
// The native program's files for the app (native/nook/bin): Nookery's install folder without its debug files.
//   node native/nook-src/collect.js <nookery checkout> <out>
const fs = require('fs');
const path = require('path');

const from = path.join(path.resolve(process.argv[2] || 'nookery'), 'build', 'install');
const to = path.resolve(process.argv[3] || 'out');
const SKIP = /(\.pdb|\.dbg|\.ilk|\.lib|\.exp|^debug\.(7z|tar\.xz))$/i;
fs.rmSync(to, { recursive: true, force: true });
let n = 0, bytes = 0;
(function copy(rel) {
  for (const e of fs.readdirSync(path.join(from, rel), { withFileTypes: true })) {
    const r = path.join(rel, e.name);
    if (e.isDirectory()) { copy(r); continue; }
    if (SKIP.test(e.name)) continue;
    fs.mkdirSync(path.join(to, rel), { recursive: true });
    fs.copyFileSync(path.join(from, r), path.join(to, r));
    n++; bytes += fs.statSync(path.join(to, r)).size;
  }
})('');
const exe = fs.readdirSync(to).find(f => /^(acgc|nookery|Nookery)(\.exe)?$/i.test(f));
if (!exe) throw new Error(`no game program in ${from}: ${fs.readdirSync(to).join(', ')}`);
fs.writeFileSync(path.join(to, 'nook-native.json'), JSON.stringify({ exe, files: n, bytes, built: new Date().toISOString() }, null, 1));
console.log(`nook-src: ${n} files (${(bytes / 1048576).toFixed(1)} MB) in ${to}, program ${exe}`);
