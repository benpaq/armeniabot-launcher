'use strict';
// node scripts/engines.js <out folder> [releases repo]
// Before the app is built (build.yml): zips each game engine in native/ (the list is src/native/engines.js) and
// writes src/engines.json, the versions this app build downloads (src/native/engines.js). An engine's version is a
// hash of its files, so it only changes when the engine does. When the releases repo already has that version
// (tag engine-<name>-<version>), its zip is used as it is (downloaded to read its size and sha256); otherwise the
// new zip is put in <out folder> and its tag + file are listed in <out folder>/upload.txt for build.yml to publish.
// An engine that isn't in native/ on this machine is left out (its games then say "not available" in the app).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { ENGINES, spec } = require('../src/native/engines');

const NATIVE = path.join(__dirname, '..', 'native');
const out = process.argv[2];
const repo = process.argv[3] || 'benpaq/armeniabot-launcher-releases';
if (!out) { console.error('usage: node scripts/engines.js <out folder> [releases repo]'); process.exit(1); }

function files(root, include) {
  const list = [];
  (function walk(rel) {
    for (const d of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) walk(r);
      else if (d.isFile() && include.test(r)) list.push(r);
    }
  })('');
  return list.sort();
}

const sha = buf => crypto.createHash('sha256').update(buf).digest('hex');

function zip(root, list, to) {
  const yazl = require('yazl');
  const z = new yazl.ZipFile();
  const when = new Date('2026-01-01T00:00:00Z');
  for (const r of list) z.addFile(path.join(root, r), r, { mtime: when, mode: 0o100644 });
  z.end();
  return new Promise((resolve, reject) => {
    const ws = fs.createWriteStream(to);
    z.outputStream.pipe(ws).on('finish', resolve).on('error', reject);
  });
}

// the zip already on the releases repo, or null when there is none (404). Any other answer is asked again and then
// stops the build: a new zip made because GitHub had a hiccup isn't published (its tag is there already), and if it
// isn't the same to the byte, every PC with this build would find that engine's download "damaged"
async function published(url) {
  let why = '';
  for (let i = 0; i < 4; i++) {
    if (i) await new Promise(r => setTimeout(r, 3000 * i));
    try {
      const r = await fetch(url);
      if (r.ok) return Buffer.from(await r.arrayBuffer());
      if (r.status === 404) return null;
      why = `HTTP ${r.status}`;
    } catch (err) { why = err.message; }
  }
  throw new Error(`Couldn't tell whether ${url} is there (${why}).`);
}

async function main() {
  fs.mkdirSync(out, { recursive: true });
  const manifest = {};
  const upload = [];
  // (2026-12-16) this computer's kind of engine: the Windows build zips Windows programs, the Linux (Steam Deck)
  // build Linux ones (engines.js LINUX); each kind's zip has its own version, so both sit on the releases repo side by side
  for (const name of Object.keys(ENGINES)) {
    const e = spec(name, process.env.ENGINES_PLATFORM || process.platform);
    if (!e) { console.log(`${name}: no version for this platform, left out`); continue; }
    const root = path.join(NATIVE, e.src);
    if (!fs.existsSync(root)) { console.log(`${name}: not in native/${e.src}, left out`); continue; }
    const list = files(root, e.include);
    const missing = (e.needs || []).filter(f => !list.includes(f));
    if (!list.length || missing.length) { console.log(`${name}: native/${e.src} has no ${missing.join(', ') || 'files'}, left out`); continue; }
    const h = crypto.createHash('sha256');
    for (const r of list) h.update(`${r}\0${sha(fs.readFileSync(path.join(root, r)))}\n`);
    const version = h.digest('hex').slice(0, 12);
    const tag = `engine-${name}-${version}`;
    const file = `${name}-${version}.zip`;
    // (ENGINES_BASE_URL: the engines from somewhere else, e.g. a local server in installer-test.yml; nothing is reused)
    const base = process.env.ENGINES_BASE_URL || '';
    const url = base ? `${base.replace(/\/?$/, '/')}${file}` : `https://github.com/${repo}/releases/download/${tag}/${file}`;
    let buf = null;
    if (!base) buf = await published(url);
    if (buf) console.log(`${name} ${version}: already on ${repo} (${buf.length} bytes)`);
    else {
      const to = path.join(out, file);
      await zip(root, list, to);
      buf = fs.readFileSync(to);
      upload.push(`${tag} ${to}`);
      console.log(`${name} ${version}: new, ${list.length} files, ${buf.length} bytes`);
    }
    manifest[name] = { version, url, size: buf.length, sha256: sha(buf) };
  }
  fs.writeFileSync(path.join(__dirname, '..', 'src', 'engines.json'), JSON.stringify({ engines: manifest }, null, 1) + '\n');
  fs.writeFileSync(path.join(out, 'upload.txt'), upload.join('\n') + (upload.length ? '\n' : ''));
}

main().catch(err => { console.error(err); process.exit(1); });
