'use strict';
// Stand-ins for The Sims 2's build tools and game (test/sims2.test.js), as node scripts:
//   node fake-sims2-tools.js recomp config/game.toml --xdk xdk     writes generated/game (parts from FAKE_PARTS)
//   node fake-sims2-tools.js cxx ... -c <src> -o <obj>             "compiles": the source, copied
//   node fake-sims2-tools.js cxx @link.rsp                          "links": the objects' names into the exe
//   node fake-sims2-tools.js game <exe>                             "plays": writes a save, exits (FAKE_EXIT)
// Every call is written to FAKE_LOG.
const fs = require('fs');
const path = require('path');
const [what, ...args] = process.argv.slice(2);
if (process.env.FAKE_LOG) fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify([what, ...args.slice(-3)]) + '\n');
if (what === 'recomp') {
  if (!fs.existsSync('assets/default.xbe') || !fs.existsSync('xdk') || !fs.existsSync('config/game.toml')) process.exit(3);
  const gen = path.join('generated', 'game');
  fs.mkdirSync(gen, { recursive: true });
  const parts = Number(process.env.FAKE_PARTS || 3);
  fs.writeFileSync(path.join(gen, 'x86_recomp_shared.h'), '// shared\n');
  fs.writeFileSync(path.join(gen, 'x86_func_mapping.cpp'), '// mapping\n');
  for (let i = 0; i < parts; i++) fs.writeFileSync(path.join(gen, `x86_recomp_${i}.cpp`), `// part ${i} ${process.env.FAKE_CHANGE === String(i) ? 'changed' : ''}\n`);
} else if (what === 'cxx') {
  if (args[0] && args[0].startsWith('@')) {
    const lines = fs.readFileSync(args[0].slice(1), 'utf8').split('\n').map(l => l.replace(/^"|"$/g, ''));
    const out = lines[lines.indexOf('-o') + 1];
    fs.writeFileSync(out, 'EXE ' + lines.filter(l => /\.o$/.test(l)).map(l => path.basename(l)).join(' '));
  } else {
    const src = args[args.indexOf('-c') + 1], obj = args[args.indexOf('-o') + 1];
    if (process.env.FAKE_SLOW) { const t0 = Date.now(); while (Date.now() - t0 < Number(process.env.FAKE_SLOW)); }
    if (process.env.FAKE_FAIL && src.endsWith(process.env.FAKE_FAIL)) { console.error('error: no'); process.exit(1); }
    fs.writeFileSync(obj, fs.readFileSync(src));
  }
} else if (what === 'game') {
  if (!process.env.SIMS2_DISC || process.env.SIMS2_QUIET !== '1') process.exit(5);
  const dir = path.join('hdd', 'E', 'UDATA', '4541038b', 'slot');
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, 'save.bin');
  const n = fs.existsSync(f) ? Number(fs.readFileSync(f, 'utf8')) : 0;
  fs.writeFileSync(f, String(n + 1));
  process.exit(Number(process.env.FAKE_EXIT || 0));
}
