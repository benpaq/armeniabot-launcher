'use strict';
// node scripts/sims2-smoke.js <engines folder (with sims2/ and mingw/)> [work folder]
// The Sims 2's PC engines work on Windows (.github/workflows/sims2-native.yml), without the game: the compiler the app
// ships compiles a stand-in for the recompiled code (native/sims2-src/smoke: no functions, so it only checks that the
// runtime links and starts), links it with the runtime exactly as src/native/sims2.js does, and the program answers
// --version with the release it is made for. The recompiler starts and says what it needs.
// (SIMS2_SMOKE_CXX: a compiler that runs on this computer, e.g. Linux llvm-mingw, while working on it elsewhere)
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const [eng, work0] = process.argv.slice(2);
if (!eng) { console.error('usage: node scripts/sims2-smoke.js <engines folder> [work folder]'); process.exit(1); }
const rt = path.resolve(eng, 'sims2'), tc = path.resolve(eng, 'mingw');
const work = path.resolve(work0 || fs.mkdtempSync(path.join(os.tmpdir(), 'sims2-smoke-')));
fs.mkdirSync(work, { recursive: true });
const info = JSON.parse(fs.readFileSync(path.join(rt, 'sims2-native.json'), 'utf8'));
const cc = JSON.parse(fs.readFileSync(path.join(tc, 'mingw.json'), 'utf8'));
const cxx = process.env.SIMS2_SMOKE_CXX || path.join(tc, ...cc.cxx.split('/'));
const stub = path.join(__dirname, '..', 'native', 'sims2-src', 'smoke', 'x86_func_mapping.cpp');
const fail = m => { console.error(`::error::${m}`); process.exit(1); };
function run(exe, args, o = {}) {
  const t0 = Date.now();
  const r = spawnSync(exe, args, { cwd: work, encoding: 'utf8', timeout: 300000, ...o });
  console.log(`$ ${path.basename(exe)} ${args.slice(-4).join(' ')} -> ${r.status} (${Date.now() - t0} ms)`);
  if (r.error) fail(`${path.basename(exe)}: ${r.error.message}`);
  return r;
}

fs.writeFileSync(path.join(work, 'xbe_sha1.cpp'), `extern const char kImageSha1[] = "${info.xbeSha1}";\n`);
const objs = [];
for (const src of [stub, path.join(work, 'xbe_sha1.cpp')]) {
  const o = path.join(work, path.basename(src).replace(/\.cpp$/, '.o'));
  const r = run(cxx, [...info.compile, '-I', path.join(rt, 'include'), '-c', src, '-o', o]);
  if (r.status !== 0) fail(`compile ${path.basename(src)}:\n${r.stderr}`);
  objs.push(o);
}
const exe = path.join(work, 'Sims2.exe');
const q = s => `"${String(s).replace(/\\/g, '/').replace(/"/g, '\\"')}"`;
fs.writeFileSync(path.join(work, 'link.rsp'), [...objs.map(q), q(`-L${path.join(rt, 'lib')}`), ...info.link.map(q), '-o', q(exe)].join('\n'));
const l = run(cxx, ['@' + path.join(work, 'link.rsp')]);
if (l.status !== 0) fail(`link:\n${l.stderr}`);
console.log(`Sims2.exe: ${fs.statSync(exe).size} bytes`);

if (process.platform === 'win32') {
  const v = run(exe, ['--version'], { env: { ...process.env, SIMS2_QUIET: '1' } });
  const said = `${v.stdout || ''}${v.stderr || ''}`.trim();
  console.log(`--version: ${said}`);
  if (v.status !== 0 || !said.includes(info.xbeSha1)) fail(`Sims2.exe --version said "${said}" (${v.status})`);
  // no disc anywhere: the game says so and stops with 2 (SIMS2_QUIET: no message box)
  const nd = run(exe, [], { env: { ...process.env, SIMS2_QUIET: '1', SIMS2_DISC: path.join(work, 'no-disc.iso') }, timeout: 60000 });
  if (nd.status !== 2) fail(`Sims2.exe without a disc stopped with ${nd.status}, not 2`);
  const r = run(path.join(rt, 'recomp', 'xbe_recomp.exe'), ['config/none.toml', '--xdk', 'xdk']);
  if (r.status === null || r.status === 0) fail('xbe_recomp.exe with no config should stop with an error');
  console.log(`xbe_recomp: ${(r.stdout + r.stderr).trim().split('\n').slice(-1)[0]}`);
}
console.log('ok');
