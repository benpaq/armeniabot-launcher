'use strict';
// Ruffle for Windows (64-bit), the Flash player Club Penguin's native port runs on (src/native/waddle.js), into
// native/ruffle/ before the app is built (build.yml, test.yml). It is Ruffle's own desktop program, the same nightly
// as the WebAssembly Ruffle the bot's Club Penguin page plays in browsers (0.8.0-nightly 2026-10-13), from Ruffle's
// GitHub release, and must match the sha256 below. Not kept in git (.gitignore).
// Ruffle is MIT / Apache-2.0 licensed (native/ruffle/LICENSE.md goes with it).
//   node scripts/fetch-ruffle.js            download + check + unpack (skipped when it's already there)
//   node scripts/fetch-ruffle.js <zip>      the same from a zip already on this PC
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const VERSION = 'nightly-2026-10-13';
const URL_ = 'https://github.com/ruffle-rs/ruffle/releases/download/nightly-2026-10-13/ruffle-nightly-2026_10_13-windows-x86_64.zip';
const SHA256 = 'f498c8e94a780d9459effac0837f791dfdbfca99b5170fc0f3946ddb085919a4';
const KEEP = /^(ruffle\.exe|LICENSE\.md|README\.md)$/;
const DEST = path.join(__dirname, '..', 'native', 'ruffle');

// (2026-12-16, the Steam Deck build) on Linux: the same nightly's Linux build (a .tar.gz with the ruffle program)
const LINUX_URL = 'https://github.com/ruffle-rs/ruffle/releases/download/nightly-2026-10-13/ruffle-nightly-2026_10_13-linux-x86_64.tar.gz';
const LINUX_SHA256 = '5d04171f3573d0fb8d3f79b263183fee04f677341c4803ce9c3d54921d778beb';

async function linux() {
  const stamp = path.join(DEST, '.sha256');
  if (fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8').trim() === LINUX_SHA256 && fs.existsSync(path.join(DEST, 'ruffle'))) {
    console.log(`Ruffle ${VERSION} (Linux) is already in native/ruffle`);
    return;
  }
  console.log('downloading', LINUX_URL);
  const r = await fetch(LINUX_URL);
  if (!r.ok) throw new Error(`download failed: ${r.status}`);
  const buf = Buffer.from(await r.arrayBuffer());
  const got = crypto.createHash('sha256').update(buf).digest('hex');
  if (got !== LINUX_SHA256) throw new Error(`ruffle linux tar.gz: sha256 ${got}, expected ${LINUX_SHA256}`);
  const os = require('os');
  const { execFileSync } = require('child_process');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ruffle-'));
  fs.writeFileSync(path.join(tmp, 'r.tgz'), buf);
  execFileSync('tar', ['xzf', 'r.tgz'], { cwd: tmp });
  fs.rmSync(DEST, { recursive: true, force: true });
  fs.mkdirSync(DEST, { recursive: true });
  for (const n of ['ruffle', 'LICENSE.md', 'README.md']) if (fs.existsSync(path.join(tmp, n))) fs.copyFileSync(path.join(tmp, n), path.join(DEST, n));
  fs.rmSync(tmp, { recursive: true, force: true });
  if (!fs.existsSync(path.join(DEST, 'ruffle'))) throw new Error('ruffle was not in the tar.gz');
  fs.chmodSync(path.join(DEST, 'ruffle'), 0o755);
  fs.writeFileSync(stamp, LINUX_SHA256 + '\n');
  console.log(`Ruffle ${VERSION} (Linux) in native/ruffle:`, fs.readdirSync(DEST).sort().join(', '));
}

async function main() {
  if (process.platform === 'linux') return linux();
  const stamp = path.join(DEST, '.sha256');
  if (fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8').trim() === SHA256 && fs.existsSync(path.join(DEST, 'ruffle.exe'))) {
    console.log(`Ruffle ${VERSION} is already in native/ruffle`);
    return;
  }
  let buf;
  if (process.argv[2]) buf = fs.readFileSync(process.argv[2]);
  else {
    console.log('downloading', URL_);
    const r = await fetch(URL_);
    if (!r.ok) throw new Error(`download failed: ${r.status}`);
    buf = Buffer.from(await r.arrayBuffer());
  }
  const got = crypto.createHash('sha256').update(buf).digest('hex');
  if (got !== SHA256) throw new Error(`ruffle windows zip: sha256 ${got}, expected ${SHA256}`);
  fs.rmSync(DEST, { recursive: true, force: true });
  fs.mkdirSync(DEST, { recursive: true });
  const yauzl = require('yauzl');
  const names = await new Promise((resolve, reject) => {
    yauzl.fromBuffer(buf, { lazyEntries: true }, (err, zip) => {
      if (err) return reject(err);
      const out = [];
      zip.on('error', reject);
      zip.on('end', () => resolve(out));
      zip.on('entry', e => {
        const name = path.posix.basename(e.fileName);
        if (/\/$/.test(e.fileName) || !KEEP.test(name)) { zip.readEntry(); return; }
        zip.openReadStream(e, (e2, rs) => {
          if (e2) return reject(e2);
          const ws = fs.createWriteStream(path.join(DEST, name));
          rs.on('error', reject);
          ws.on('error', reject);
          ws.on('finish', () => { out.push(name); zip.readEntry(); });
          rs.pipe(ws);
        });
      });
      zip.readEntry();
    });
  });
  if (!names.includes('ruffle.exe')) throw new Error('ruffle.exe was not in the zip');
  fs.writeFileSync(stamp, SHA256 + '\n');
  console.log(`Ruffle ${VERSION} in native/ruffle:`, names.sort().join(', '));
}

main().catch(err => { console.error(err.message || err); process.exit(1); });
