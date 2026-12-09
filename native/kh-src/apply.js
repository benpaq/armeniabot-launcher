'use strict';
// node native/kh-src/apply.js <khdays-port checkout>: the app's changes on top of the port's release.
//   port.patch   the port's own files (git apply)
//   src/*        new files, copied to port/armeniabot/
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const root = path.resolve(process.argv[2] || 'kh');
const here = __dirname;
const patch = path.join(here, 'port.patch');
if (fs.existsSync(patch) && fs.statSync(patch).size > 0) {
  execFileSync('git', ['apply', '--whitespace=nowarn', patch], { cwd: root, stdio: 'inherit' });
  console.log('applied port.patch');
}
const src = path.join(here, 'src');
if (fs.existsSync(src)) {
  const to = path.join(root, 'port', 'armeniabot');
  fs.mkdirSync(to, { recursive: true });
  for (const f of fs.readdirSync(src)) { fs.copyFileSync(path.join(src, f), path.join(to, f)); console.log('copied', f); }
}
