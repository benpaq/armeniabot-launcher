'use strict';
// Files from this PC: an installed game's own files (answered in place of the bot's), and the ROMs folder.
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');

const MIME = {
  '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.mp4': 'video/mp4',
  '.webm': 'video/webm', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf', '.txt': 'text/plain',
  '.xml': 'application/xml', '.data': 'application/octet-stream', '.bin': 'application/octet-stream'
};

// A Response for a file on this PC (with Range, for songs and videos).
function fileResponse(full, range) {
  const size = fs.statSync(full).size;
  const type = MIME[path.extname(full).toLowerCase()] || 'application/octet-stream';
  const base = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache', 'Cross-Origin-Resource-Policy': 'same-origin', 'X-Armeniabot-From': 'pc' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(range || '');
  if (m && (m[1] || m[2])) {
    const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
    const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (start >= size || start > end) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
    return new Response(Readable.toWeb(fs.createReadStream(full, { start, end })),
      { status: 206, headers: { ...base, 'Content-Length': String(end - start + 1), 'Content-Range': `bytes ${start}-${end}/${size}` } });
  }
  return new Response(Readable.toWeb(fs.createReadStream(full)), { status: 200, headers: { ...base, 'Content-Length': String(size) } });
}

// ---- the ROMs folder (Documents\armeniabot Activities\ROMs): the player's own ROMs, for the games that need one.
// Games read them through the app (window.armeniaNative.roms); nothing in it is ever uploaded or downloaded.
const ROM_EXT = /\.(gba|gb|gbc|nds|n64|z64|v64|sfc|smc|nes|iso|gcm|rvz|ciso|wbfs|xiso|zip|7z|ups|ips|bps|bin|cue|chd|sav)$/i;
const ROM_MAX = 2 * 1024 * 1024 * 1024;
// fallback: the folder used when Windows won't let the app write in Documents (Defender's "controlled folder access", or
// Documents on a drive that isn't there): the app used to stop right there, with no window at all
function createRoms(folder, fallback = '') {
  try { fs.mkdirSync(folder, { recursive: true }); } catch (err) {
    if (!fallback) throw err;
    folder = fallback;
    fs.mkdirSync(folder, { recursive: true });
  }
  const readme = path.join(folder, 'Put your ROMs here.txt');
  if (!fs.existsSync(readme)) {
    try { fs.writeFileSync(readme, 'Put the ROMs (and patches) for the games that need one in this folder.\r\n'
      + 'The armeniabot Activities app finds them here, so you don\'t have to pick them every time.\r\n'
      + 'They stay on this PC: the app never uploads or downloads ROMs.\r\n'); } catch { /* the folder works without it */ }
  }
  // a name inside the folder (one level of subfolders), or null
  function at(name) {
    const parts = String(name || '').replace(/\\/g, '/').split('/').filter(Boolean);
    if (!parts.length || parts.length > 2 || parts.some(p => p === '..' || p === '.' || /[:*?"<>|]/.test(p))) return null;
    return path.join(folder, ...parts);
  }
  function list() {
    const out = [];
    const walk = (dir, rel, depth) => {
      let ents = [];
      try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of ents) {
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory() && depth < 1) walk(path.join(dir, e.name), r, depth + 1);
        else if (e.isFile() && ROM_EXT.test(e.name)) {
          let st;
          try { st = fs.statSync(path.join(dir, e.name)); } catch { continue; }      // (gone since the folder was read)
          out.push({ name: r, size: st.size, modified: st.mtimeMs });
        }
      }
    };
    walk(folder, '', 0);
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }
  function read(name) {
    const full = at(name);
    if (!full || !ROM_EXT.test(full)) throw new Error('Not a ROM file name.');
    const st = fs.statSync(full);
    if (!st.isFile() || st.size > ROM_MAX) throw new Error('That file is too big.');
    const buf = fs.readFileSync(full);
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  }
  return { folder, list, read };
}

module.exports = { fileResponse, createRoms, MIME, ROM_EXT };
