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
  // (as LF whatever this checkout made of it: the port's files are LF)
  const lf = path.join(root, '.armeniabot.patch');
  fs.writeFileSync(lf, fs.readFileSync(patch, 'utf8').replace(/\r\n/g, '\n'));
  execFileSync('git', ['apply', '--whitespace=nowarn', lf], { cwd: root, stdio: 'inherit' });
  fs.unlinkSync(lf);
  console.log('applied port.patch');
}
const src = path.join(here, 'src');
if (fs.existsSync(src)) {
  const to = path.join(root, 'port', 'armeniabot');
  fs.mkdirSync(to, { recursive: true });
  for (const f of fs.readdirSync(src)) { fs.copyFileSync(path.join(src, f), path.join(to, f)); console.log('copied', f); }
}
// port/CMakeLists.txt: the game's network through the app (net_app.c in net_win.c's place, for the game only: the
// server and the tests keep Winsock), the line and the pilot, and KHDAYS_ARMENIABOT for the patch's hooks
const cm = path.join(root, 'port', 'CMakeLists.txt');
let text = fs.readFileSync(cm, 'utf8');
const was = /^(\s*)host\/net\/net_win\.c(\s+# \.\.\. on Winsock)\s*$/m;
if (!was.test(text)) throw new Error('port/CMakeLists.txt: net_win.c of khdays-native not found');
text = text.replace(was, '$1armeniabot/net_app.c$2 (the app\'s line: armeniabot)\n$1armeniabot/app_line.c\n$1armeniabot/pilot_app.c');
text += '\n# armeniabot Activities (the PC app)\ntarget_compile_definitions(khdays-native PRIVATE KHDAYS_ARMENIABOT=1)\n';
fs.writeFileSync(cm, text);
console.log('port/CMakeLists.txt: net_app.c, app_line.c, pilot_app.c');
