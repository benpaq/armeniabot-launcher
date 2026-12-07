'use strict';
// The games played lately on this PC, newest first, for the tray menu (tray.js, build 21). Kept in
// %APPDATA%\armeniabot Activities\recent.json. The library tells the app what it has open (its rich presence line,
// sent whether or not rich presence is on), and native ports say when they start: either counts as playing it.
const fs = require('fs');
const path = require('path');

const MAX = 5;
const okId = id => typeof id === 'string' && /^[a-z0-9_-]{1,40}$/i.test(id);
const okUrl = u => typeof u === 'string' && u.length <= 300 && /^https?:\/\//i.test(u);

function clean(list) {
  const out = [], seen = new Set();
  for (const r of Array.isArray(list) ? list : []) {
    if (!r || !okId(r.id) || seen.has(r.id)) continue;
    seen.add(r.id);
    out.push({ id: r.id, title: typeof r.title === 'string' && r.title.trim() ? r.title.trim().slice(0, 80) : r.id,
      image: okUrl(r.image) ? r.image : '', at: Number(r.at) || 0 });
    if (out.length >= MAX) break;
  }
  return out;
}

function createRecent(dir, onChange = () => {}, now = () => Date.now()) {
  const file = path.join(dir, 'recent.json');
  let list;
  try { list = clean(JSON.parse(fs.readFileSync(file, 'utf8'))); } catch { list = []; }
  const save = () => {
    try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file + '.part', JSON.stringify(list, null, 2)); fs.renameSync(file + '.part', file); } catch { /* kept for this run */ }
    try { onChange(list.map(r => ({ ...r }))); } catch { /* fine */ }
  };
  return {
    all: () => list.map(r => ({ ...r })),
    // a game was opened: to the top (title and picture kept from before when not given)
    played(id, title, image) {
      if (!okId(id)) return false;
      const old = list.find(r => r.id === id) || {};
      const next = clean([{ id, title: title || old.title, image: okUrl(image) ? image : old.image, at: now() }, ...list.filter(r => r.id !== id)]);
      if (list.length && list[0].id === id && JSON.stringify(next[0]) === JSON.stringify({ ...list[0], at: next[0].at })) {
        list = next;              // the same game still open: only its time, no redraw
        return false;
      }
      list = next;
      save();
      return true;
    },
    forget(id) {
      const n = list.length;
      list = list.filter(r => r.id !== id);
      if (list.length !== n) save();
    }
  };
}

module.exports = { createRecent, MAX };
