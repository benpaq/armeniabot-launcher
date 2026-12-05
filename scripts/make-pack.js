// Make a game pack for the app from a game's page folder (the same files the bot serves for it).
//
//   node scripts/make-pack.js <id> <page folder> <prefix> <version> [--title "Mario Kart Double Dash"] [--rom]
//   e.g. node scripts/make-pack.js kart ../bot/armeniabot-activities/games/kart/kart /kart/ 3 --rom
//
// Writes dist/packs/<id>-pack-<version>.zip and prints its packs.json entry. Then:
//   1. publish the zip as release pack-<id>-<version> of benpaq/armeniabot-launcher-releases (NOT marked latest:
//      "latest" must stay the app's own installer), and
//   2. put the printed entry under "games" in that repo's packs.json (main branch). Apps pick it up when they open.
// Left out on purpose: ROMs and patches (players bring their own), .gz/.br copies (the app reads the plain file),
// saves, and dot files.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const args = process.argv.slice(2);
const flag = name => { const i = args.indexOf(name); if (i < 0) return null; const v = args[i + 1]; args.splice(i, 2); return v; };
const bool = name => { const i = args.indexOf(name); if (i < 0) return false; args.splice(i, 1); return true; };
const title = flag('--title') || '';
const rom = bool('--rom');
const [id, folder, prefix, versionArg] = args;
const version = Number(versionArg);
const REPO = process.env.ARMENIABOT_RELEASES_REPO || 'benpaq/armeniabot-launcher-releases';
if (!/^[a-z0-9][a-z0-9-]{0,15}$/.test(id || '') || !folder || !/^\/[a-z0-9][a-z0-9_-]*\/$/i.test(prefix || '') || !Number.isInteger(version) || version < 1) {
  console.error('usage: node scripts/make-pack.js <id> <page folder> <prefix like /kart/> <version> [--title "..."] [--rom]');
  process.exit(1);
}
const SKIP = /(^|\/)\.|\.(gz|br)$|\.(gba|gb|gbc|nds|n64|z64|v64|sfc|smc|nes|iso|gcm|rvz|ciso|wbfs|xiso|ups|ips|bps|sav|srm|chd)$/i;

const files = [];
(function walk(dir, rel) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (SKIP.test(r)) continue;
    if (e.isDirectory()) walk(path.join(dir, e.name), r);
    else if (e.isFile()) files.push(r);
  }
})(path.resolve(folder), '');
if (!files.length) { console.error('No files in that folder.'); process.exit(1); }

const yazl = require('yazl');
const outDir = path.join(__dirname, '..', 'dist', 'packs');
fs.mkdirSync(outDir, { recursive: true });
const name = `${id}-pack-${version}.zip`;
const out = path.join(outDir, name);
const zip = new yazl.ZipFile();
for (const r of files.sort()) zip.addFile(path.join(path.resolve(folder), r), r, { compress: !/\.(png|jpe?g|gif|webp|mp3|ogg|m4a|mp4|webm|woff2?|zip)$/i.test(r) });
zip.outputStream.pipe(fs.createWriteStream(out)).on('close', () => {
  const buf = fs.readFileSync(out);
  const entry = {
    title: title || undefined, version, prefix,
    url: `https://github.com/${REPO}/releases/download/pack-${id}-${version}/${name}`,
    size: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex'), rom: rom || undefined
  };
  console.error(`${files.length} files, ${(buf.length / 1048576).toFixed(1)} MB -> ${out}`);
  console.log(JSON.stringify({ [id]: entry }, null, 2));
});
zip.end();
