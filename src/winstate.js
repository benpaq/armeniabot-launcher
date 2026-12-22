'use strict';
// Where the library's window was, kept in window.json (main.js), made fit for the screens there are now. A window last
// left on a monitor that isn't connected any more opened where nobody could see it.

// saved: { x, y, width, height }; areas: every screen's work area. Gives { width?, height?, x?, y? }: no x / y = in the
// middle of the main screen.
function fitBounds(saved, areas) {
  const ok = v => typeof v === 'number' && Number.isFinite(v);
  const b = saved && typeof saved === 'object' ? saved : {};
  const out = {};
  if (ok(b.width) && ok(b.height) && b.width > 0 && b.height > 0) { out.width = Math.round(b.width); out.height = Math.round(b.height); }
  if (!ok(b.x) || !ok(b.y) || !out.width) return out;
  // enough of its top edge (what you hold to move it) must be on a screen
  const seen = (Array.isArray(areas) ? areas : []).some(a => {
    const wide = Math.min(b.x + out.width, a.x + a.width) - Math.max(b.x, a.x);
    return wide >= 120 && b.y >= a.y - 20 && b.y <= a.y + a.height - 60;
  });
  if (seen) { out.x = Math.round(b.x); out.y = Math.round(b.y); }
  return out;
}

// window.json's text, always an object
function readState(text) {
  try { const s = JSON.parse(text); return s && typeof s === 'object' && !Array.isArray(s) ? s : {}; } catch { return {}; }
}

module.exports = { fitBounds, readState };
