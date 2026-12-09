'use strict';
// node native/kh-src/collect.js <khdays-port checkout> <out>: the program and what it needs beside it (the Visual C++
// runtime DLLs it imports, the port's license and notices).
const fs = require('fs');
const path = require('path');
const root = path.resolve(process.argv[2] || 'kh');
const out = path.resolve(process.argv[3] || 'out');
const rel = path.join(root, 'build', 'port', 'obj-release-x64');
fs.mkdirSync(out, { recursive: true });
const exe = path.join(rel, 'khdays-native.exe');
fs.copyFileSync(exe, path.join(out, 'khdays-native.exe'));
// the DLLs it imports by name (its import directory)
function imports(file) {
  const b = fs.readFileSync(file);
  const pe = b.readUInt32LE(0x3c);
  const opt = pe + 24;
  const dirRva = b.readUInt32LE(opt + 112 + 8), nsec = b.readUInt16LE(pe + 6), secAt = opt + b.readUInt16LE(pe + 20);
  const off = rva => { for (let i = 0; i < nsec; i++) { const s = secAt + 40 * i, va = b.readUInt32LE(s + 12), sz = b.readUInt32LE(s + 8); if (rva >= va && rva < va + sz) return rva - va + b.readUInt32LE(s + 20); } return -1; };
  const names = [];
  for (let d = off(dirRva); d > 0 && b.readUInt32LE(d + 12); d += 20) { const n = off(b.readUInt32LE(d + 12)); names.push(b.toString('latin1', n, b.indexOf(0, n))); }
  // delay-loaded too
  const dl = b.readUInt32LE(opt + 112 + 13 * 8);
  for (let d = off(dl); dl && d > 0 && b.readUInt32LE(d + 4); d += 32) { const n = off(b.readUInt32LE(d + 4)); names.push(b.toString('latin1', n, b.indexOf(0, n))); }
  return names;
}
const names = imports(exe);
console.log('imports:', names.join(', '));
const redist = process.env.VCToolsRedistDir || '';
const search = [rel];
if (redist) { for (const d of fs.readdirSync(path.join(redist, 'x64'))) search.push(path.join(redist, 'x64', d)); }
else {
  // Visual Studio's redistributable folders
  const vs = ['C:\\Program Files\\Microsoft Visual Studio', 'C:\\Program Files (x86)\\Microsoft Visual Studio'];
  const walk = (d, depth) => { if (depth > 7) return; let es; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; } for (const e of es) { if (!e.isDirectory()) continue; const p = path.join(d, e.name); if (/Microsoft\.VC\d+\.CRT$/i.test(e.name) && /\\x64\\/i.test(p + '\\') && !/onecore|debug/i.test(p)) search.push(p); else walk(p, depth + 1); } };
  for (const v of vs) walk(v, 0);
}
// the newest redistributable first: an app-local MSVCP140.dll older than the compiler that built the game can crash
// it (Visual Studio also keeps older ones, VC142 14.29, beside its own)
const ver = d => { const m = /\\MSVC\\(\d+)\.(\d+)\.(\d+)/i.exec(d); return m ? [+m[1], +m[2], +m[3]] : [0, 0, 0]; };
const rank = d => (d === rel ? [999, 0, 0] : ver(d));
search.sort((a, b) => { const x = rank(a), y = rank(b); return y[0] - x[0] || y[1] - x[1] || y[2] - x[2]; });
console.log('CRT folders, newest first:', search.slice(0, 4).join(' | '));
for (const n of names) {
  if (!/^(vcruntime|msvcp|concrt|vccorlib)/i.test(n) && !/^SDL/i.test(n)) continue;
  const hit = search.map(d => path.join(d, n)).find(p => fs.existsSync(p));
  if (hit) { fs.copyFileSync(hit, path.join(out, n)); console.log('copied', hit); } else { console.log('NOT FOUND', n); process.exitCode = 1; }
}
for (const n of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) fs.copyFileSync(path.join(root, n), path.join(out, n));
// the port's installer's starting settings (its controls preset), for a player with none yet (src/native/kh.js)
fs.copyFileSync(path.join(root, 'installer', 'default_settings.ini'), path.join(out, 'default_settings.ini'));
for (const f of fs.readdirSync(rel)) if (/\.pdb$/i.test(f) && /khdays-native/i.test(f)) console.log('pdb', f, fs.statSync(path.join(rel, f)).size);
console.log(fs.readdirSync(out));
