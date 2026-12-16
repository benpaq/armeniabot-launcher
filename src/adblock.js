'use strict';
// Ad blocking for videos (benpaq 2026-12-16: YouTube and Twitch in Armiinia Home's theater "definitely should" block ads).
// Ghostery's open-source blocker (@ghostery/adblocker-electron, MPL-2.0) with its prebuilt "ads and tracking" lists
// (EasyList, uBlock Origin's lists and others, fetched from the project's GitHub, kept in userData and renewed every
// few days). It only looks at requests to the video sites and to the big ad networks (URLS below): the library, the
// bot, the games and the sign-in are never touched, so nothing of ours can be blocked by a list.
// Network-level only: it catches the ad and tracking requests, not ads stitched into the video stream itself (Twitch
// does that), and YouTube changes how it serves ads now and then. What it did goes to app.log ('[adblock]').
const fs = require('fs');
const path = require('path');

// the sites whose requests are checked (Electron URL patterns: '*.x' also covers x itself)
const VIDEO = ['youtube.com', 'youtube-nocookie.com', 'youtu.be', 'ytimg.com', 'googlevideo.com', 'twitch.tv', 'ttvnw.net', 'jtvnw.net'];
const ADS = ['doubleclick.net', 'googlesyndication.com', 'googleadservices.com', 'google-analytics.com', 'imasdk.googleapis.com',
  'amazon-adsystem.com', 'adnxs.com', 'scorecardresearch.com'];
const URLS = [...VIDEO, ...ADS].map(h => `*://*.${h}/*`);
const MAX_AGE = 3 * 24 * 3600 * 1000;      // the lists are fetched again after 3 days

const onHost = (host, list) => list.some(h => host === h || host.endsWith('.' + h));
const hostOf = u => { try { return new URL(u).hostname; } catch { return ''; } };

// fetchImpl: Electron's net.fetch (uses the PC's proxy settings); lib: the module, swappable for tests
function createAdblock({ dir, fetchImpl, enabled = true, log = () => {}, lib = null, engine = null }) {
  const file = path.join(dir, 'adblock-engine.bin');
  let on = !!enabled;
  let blocker = engine;           // a ready ElectronBlocker (tests hand one in)
  let loading = null;
  let blocked = 0;
  let mod = lib;
  const L = () => (mod = mod || require('@ghostery/adblocker-electron'));

  async function load() {
    const { ElectronBlocker } = L();
    let stale = true;
    try { stale = Date.now() - fs.statSync(file).mtimeMs > MAX_AGE; } catch { /* no copy yet */ }
    if (!stale) {
      try { blocker = ElectronBlocker.deserialize(new Uint8Array(fs.readFileSync(file))); log('[adblock] lists from this PC'); return blocker; } catch (e) { log('[adblock] saved lists unreadable:', e.message); }
    }
    try {
      const fresh = await ElectronBlocker.fromPrebuiltAdsAndTracking(fetchImpl);
      blocker = fresh;
      try { fs.writeFileSync(file + '.tmp', Buffer.from(fresh.serialize())); fs.renameSync(file + '.tmp', file); } catch (e) { log('[adblock] could not keep the lists:', e.message); }
      log('[adblock] lists fetched');
    } catch (e) {
      log('[adblock] could not fetch the lists:', e.message);
      // offline: an older copy is better than none
      try { blocker = ElectronBlocker.deserialize(new Uint8Array(fs.readFileSync(file))); log('[adblock] using the older lists'); } catch { /* none */ }
    }
    return blocker;
  }

  function start() {
    if (!on || blocker || loading) return loading;
    loading = load().catch(e => { log('[adblock] failed:', e.message); return null; }).finally(() => { loading = null; });
    return loading;
  }

  // part of the app's one onBeforeRequest listener (main.js): a {cancel} / {redirectURL} answer, or null to let it through
  function check(d) {
    if (!on || !blocker || !d || !d.url) return null;
    const host = hostOf(d.url);
    if (!onHost(host, VIDEO) && !onHost(host, ADS)) return null;
    if (d.resourceType === 'mainFrame') return null;      // the app's own window is never a video site
    let res;
    try { res = blocker.match(L().fromElectronDetails(d)); } catch { return null; }
    if (res && res.redirect) { blocked++; return { redirectURL: res.redirect.dataUrl }; }
    if (res && res.match) {
      blocked++;
      if (blocked <= 20 || blocked % 100 === 0) log('[adblock] blocked', host, `(${blocked} so far)`);
      return { cancel: true };
    }
    return null;
  }

  return {
    URLS,
    check,
    start,
    set(v) { on = !!v; if (on) start(); },
    on: () => on,
    ready: () => !!blocker,
    count: () => blocked,
  };
}

module.exports = { createAdblock, URLS, VIDEO, ADS, onHost };
