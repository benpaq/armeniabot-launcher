'use strict';
// The bot's games/mk64/mk64/native/manifest.json for an engine build: node manifest.js <dir> <version> <build>
// (the app, src/native/mk64.js, downloads each file and checks its size and sha256)
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const [dir, version, build] = process.argv.slice(2);
if (!dir || !/^[A-Za-z0-9_.-]{1,40}$/.test(version || '') || !/^mk64-native-\d+$/.test(build || '')) {
  console.error('usage: node manifest.js <dir> <version> <mk64-native-N>');
  process.exit(1);
}
const files = fs.readdirSync(dir).filter(n => /^[A-Za-z0-9_-]{1,40}\.(exe|dll)$/.test(n)).sort().map(name => {
  const b = fs.readFileSync(path.join(dir, name));
  return { name, size: b.length, sha256: crypto.createHash('sha256').update(b).digest('hex') };
});
fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ version, build, files }, null, 2) + '\n');
console.log(JSON.stringify({ version, build, files }, null, 2));
