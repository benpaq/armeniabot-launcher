'use strict';
// node scripts/runtime-key.js <the built app folder, dist/win-unpacked>
// The app's "runtime": every file outside resources\ (Electron itself, its DLLs and language files). Its hash, the
// runtime key, goes in resources\runtime.txt and is printed. A small update (armeniabot-Activities-Update-<key>.exe,
// only resources\) is offered to a PC whose app has the same key (updater.js); any other PC gets the whole app.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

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
  for (const r of list.sort()) h.update(`${r}\0${crypto.createHash('sha256').update(fs.readFileSync(path.join(root, r))).digest('hex')}\n`);
  return h.digest('hex').slice(0, 16);
}

if (require.main === module) {
  const root = process.argv[2];
  if (!root || !fs.existsSync(path.join(root, 'resources'))) { console.error('usage: node scripts/runtime-key.js <dist/win-unpacked>'); process.exit(1); }
  const key = runtimeKey(root);
  fs.writeFileSync(path.join(root, 'resources', 'runtime.txt'), key + '\n');
  console.log(key);
}

module.exports = { runtimeKey };
