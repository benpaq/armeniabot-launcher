// node scripts/stamp.js <build number>: writes src/build.json, so the app knows its own build (the release tag is build-<n>)
const fs = require('fs');
const path = require('path');
const n = Number(process.argv[2]);
if (!Number.isInteger(n) || n < 1) { console.error('usage: node scripts/stamp.js <build number>'); process.exit(1); }
fs.writeFileSync(path.join(__dirname, '..', 'src', 'build.json'), JSON.stringify({ build: n }) + '\n');
console.log(`build ${n}`);
