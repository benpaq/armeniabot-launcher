'use strict';
// The app's changes onto Nookery's source (native/nook-src/README.md):  node native/nook-src/apply.js <nookery checkout>
// The checkout must be upstream.json's commit with its submodules at upstream.json's commits.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.resolve(process.argv[2] || 'nookery');
const here = __dirname;
const up = require('./upstream.json');
const git = (dir, ...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8' }).trim();

for (const [dir, want] of [[root, up.commit], [path.join(root, 'extern/aurora'), up.aurora], [path.join(root, 'extern/borealis'), up.borealis]]) {
  const have = git(dir, 'rev-parse', 'HEAD');
  if (have !== want) throw new Error(`${dir} is at ${have}, not ${want}`);
}
git(root, 'apply', '--whitespace=nowarn', path.join(here, 'nookery.patch'));
git(path.join(root, 'extern/aurora'), 'apply', '--whitespace=nowarn', path.join(here, 'aurora.patch'));
git(path.join(root, 'extern/borealis'), 'apply', '--whitespace=nowarn', path.join(here, 'borealis.patch'));
fs.cpSync(path.join(here, 'files'), root, { recursive: true });
console.log('nook-src: the app\'s changes are on', root);
