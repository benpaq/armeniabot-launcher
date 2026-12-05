'use strict';
// Updates, the same way as benpaq's other apps (Multicram): when the app opens (and every 6 hours after),
// ask GitHub for the newest release of the public releases repo. Its tag is build-<n>; when n is newer than
// this app's own build, offer it. "Install and restart" downloads the installer to the temp folder, checks
// its size and that it starts with "MZ", runs it silently and quits; the installer opens the app again.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const SILENT = ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/CLOSEAPPLICATIONS'];
const EVERY = 6 * 60 * 60 * 1000;
// the installer's switches: SILENT plus the app's own (settings.js: /MERGETASKS=!desktopicon = no desktop shortcut this time;
// Inno Setup otherwise ticks the shortcut again from the last install, so one deleted by hand came back with every update)
function installArgs(extra) {
  return [...SILENT, ...(Array.isArray(extra) ? extra.filter(a => /^\/MERGETASKS=[!a-z,]+$/i.test(String(a))) : [])];
}

// "build-42" -> 42 (anything else: 0)
function tagBuild(tag) {
  const m = /^build-(\d+)$/.exec(String(tag || '').trim());
  return m ? Number(m[1]) : 0;
}

// What a release offers this app: { build, notes, url, size } or null (nothing newer, or no installer in it).
function pick(release, ownBuild, file) {
  if (!release || release.draft || release.prerelease) return null;
  const build = tagBuild(release.tag_name);
  if (!build || build <= ownBuild) return null;
  const asset = (release.assets || []).find(a => a && a.name === file);
  if (!asset || !asset.browser_download_url || !(asset.size > 0)) return null;
  return { build, notes: String(release.body || '').trim(), url: asset.browser_download_url, size: asset.size };
}

// A downloaded installer looks right: the size GitHub said, and a Windows program ("MZ" first).
function looksRight(buf, size) {
  return Buffer.isBuffer(buf) && buf.length === size && buf.length > 2 && buf[0] === 0x4d && buf[1] === 0x5a;
}

function createUpdater({ app, dialog, net, getWindow, ownBuild, repo, file, setupArgs = () => [], log = console }) {
  let busy = false, skipped = 0, timer = null;

  async function latest() {
    const r = await net.fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'armeniabot-activities-updater' }
    });
    if (r.status === 404) return null;      // no release yet
    if (!r.ok) throw new Error(`GitHub said ${r.status}`);
    return r.json();
  }

  async function install(offer) {
    const r = await net.fetch(offer.url, { headers: { 'User-Agent': 'armeniabot-activities-updater' } });
    if (!r.ok) throw new Error(`Download failed (${r.status})`);
    const buf = Buffer.from(await r.arrayBuffer());
    if (!looksRight(buf, offer.size)) throw new Error('The download was not complete. Try again later.');
    const out = path.join(os.tmpdir(), `armeniabot-Activities-Setup-build-${offer.build}.exe`);
    fs.writeFileSync(out, buf);
    spawn(out, installArgs(setupArgs()), { detached: true, stdio: 'ignore', windowsHide: false }).unref();
    app.quit();
  }

  // asked = the person pressed "Check for updates" (then "you're up to date" is said too)
  async function check(asked = false) {
    if (busy) return { state: 'busy' };
    if (process.platform !== 'win32' && !asked) return { state: 'skipped' };
    if (!ownBuild && !asked) return { state: 'dev' };     // a build made by hand (npm start): no updates
    busy = true;
    try {
      const offer = pick(await latest(), ownBuild, file);
      if (!offer) {
        if (asked) await dialog.showMessageBox(getWindow(), { type: 'info', title: 'armeniabot Activities', message: 'You have the newest version.', detail: `Build ${ownBuild || 'dev'}` });
        return { state: 'current' };
      }
      if (!asked && skipped === offer.build) return { state: 'skipped', build: offer.build };
      const notes = offer.notes ? `\n\nWhat's new:\n${offer.notes.slice(0, 900)}` : '';
      const { response } = await dialog.showMessageBox(getWindow(), {
        type: 'info', title: 'Update ready', buttons: ['Install and restart', 'Later'], defaultId: 0, cancelId: 1, noLink: true,
        message: `armeniabot Activities build ${offer.build} is out.`,
        detail: `You have build ${ownBuild || 'dev'}. It takes a few seconds and the app opens again by itself.${notes}`
      });
      if (response !== 0) { skipped = offer.build; return { state: 'later', build: offer.build }; }
      if (process.platform !== 'win32') return { state: 'not-windows', build: offer.build };
      await install(offer);
      return { state: 'installing', build: offer.build };
    } catch (err) {
      log.error('[update]', err.message);
      if (asked) await dialog.showMessageBox(getWindow(), { type: 'warning', title: 'armeniabot Activities', message: 'Could not check for updates.', detail: err.message });
      return { state: 'error', error: err.message };
    } finally {
      busy = false;
    }
  }

  function start() {
    setTimeout(() => check(false), 8000);
    timer = setInterval(() => check(false), EVERY);
  }
  return { check, start, stop: () => clearInterval(timer) };
}

module.exports = { createUpdater, tagBuild, pick, looksRight, installArgs, SILENT };
