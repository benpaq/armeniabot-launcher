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

// the small update for an app with this runtime key (scripts/runtime-key.js; resources\runtime.txt)
const patchName = key => (/^[a-f0-9]{16}$/.test(String(key || '')) ? `armeniabot-Activities-Update-${key}.exe` : '');

// What a release offers this app: { build, notes, url, size, small } or null (nothing newer, or no installer in it).
// (2026-12-11) small: the release has a small update (only the app's own files) for this app's runtime key; otherwise
// the installer (the web installer, which downloads the whole app while it installs)
function pick(release, ownBuild, file, runtimeKey = '') {
  if (!release || release.draft || release.prerelease) return null;
  const build = tagBuild(release.tag_name);
  if (!build || build <= ownBuild) return null;
  const usable = a => a && a.browser_download_url && a.size > 0;
  const small = patchName(runtimeKey) && (release.assets || []).find(a => a && a.name === patchName(runtimeKey));
  if (usable(small)) return { build, notes: String(release.body || '').trim(), url: small.browser_download_url, size: small.size, small: true };
  const asset = (release.assets || []).find(a => a && a.name === file);
  if (!asset || !asset.browser_download_url || !(asset.size > 0)) return null;
  return { build, notes: String(release.body || '').trim(), url: asset.browser_download_url, size: asset.size };
}

// A downloaded installer looks right: the size GitHub said, and a Windows program ("MZ" first).
function looksRight(buf, size) {
  return Buffer.isBuffer(buf) && buf.length === size && buf.length > 2 && buf[0] === 0x4d && buf[1] === 0x5a;
}
// (2026-12-16, Steam Deck) a downloaded AppImage looks right: the size GitHub said, and a Linux program ("\x7fELF")
function looksRightLinux(buf, size) {
  return Buffer.isBuffer(buf) && buf.length === size && buf.length > 4 && buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46;
}

// ui (updatewin.js, build 12): the app's own update window; without it, Windows' message boxes (dialog) as before
// (2026-12-16) Linux (the Steam Deck build): appImage = the AppImage this app runs from (its APPIMAGE). The release's
// AppImage (linuxFile) is downloaded next to it, checked, made runnable, put in its place, and the app starts again
// from it. A copy that isn't an AppImage (npm start, an unpacked folder) has nothing to replace and isn't offered any.
function createUpdater({ app, dialog, net, getWindow, ownBuild, repo, file, runtimeKey = '', setupArgs = () => [], ui = null, log = console,
  platform = process.platform, appImage = '', linuxFile = '' }) {
  const linux = platform === 'linux';
  const canInstall = platform === 'win32' || (linux && !!appImage && !!linuxFile);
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
    let buf;
    if (ui && r.body && typeof r.body.getReader === 'function') {   // a piece at a time, so the window can show how far
      const reader = r.body.getReader(), parts = [];
      let got = 0, shown = -1;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(Buffer.from(value)); got += value.length;
        const pct = Math.min(1, got / offer.size);
        if (Math.floor(pct * 50) !== shown) { shown = Math.floor(pct * 50); ui.progress(pct, offer.build); }
      }
      buf = Buffer.concat(parts);
    } else buf = Buffer.from(await r.arrayBuffer());
    if (linux) return installAppImage(offer, buf);
    if (!looksRight(buf, offer.size)) throw new Error('The download was not complete. Try again later.');
    const out = path.join(os.tmpdir(), `armeniabot-Activities-Setup-build-${offer.build}.exe`);
    fs.writeFileSync(out, buf);
    if (ui) ui.progress(null, offer.build);
    const args = installArgs(setupArgs());
    if (log.info) log.info('[update] running the', offer.small ? 'small update' : 'installer', 'for build', offer.build, `(${offer.size} bytes) with`, args.join(' '));
    spawn(out, args, { detached: true, stdio: 'ignore', windowsHide: false }).unref();
    app.quit();
  }

  // the new AppImage in place of this one (same folder, so the swap is one rename), then the app starts again from it
  function installAppImage(offer, buf) {
    if (!looksRightLinux(buf, offer.size)) throw new Error('The download was not complete. Try again later.');
    const part = `${appImage}.update-${offer.build}`;
    try {
      fs.writeFileSync(part, buf, { mode: 0o755 });
      fs.chmodSync(part, 0o755);
      fs.renameSync(part, appImage);
    } catch (err) {
      try { fs.rmSync(part, { force: true }); } catch { /* fine */ }
      throw new Error(`Couldn't replace the app's file (${err.code || err.message}). Is ${path.basename(appImage)} in a folder you can write to?`);
    }
    if (ui) ui.progress(null, offer.build);
    if (log.info) log.info('[update] AppImage replaced with build', offer.build, `(${offer.size} bytes), starting again`);
    app.relaunch({ execPath: appImage, args: process.argv.slice(1).filter(a => !a.startsWith('--engines-selftest')) });
    app.quit();
  }

  // asked = the person pressed "Check for updates" (then "you're up to date" is said too)
  async function check(asked = false) {
    if (busy) return { state: 'busy' };
    if (!canInstall && !asked) return { state: 'skipped' };
    if (!ownBuild && !asked) return { state: 'dev' };     // a build made by hand (npm start): no updates
    busy = true;
    let chose = false;   // (the person said install: a failure after that is always told)
    try {
      const offer = linux ? pick(await latest(), ownBuild, linuxFile || file, '') : pick(await latest(), ownBuild, file, runtimeKey);
      if (!offer) {
        if (asked && ui) await ui.info('info', 'You have the newest version', `Build ${ownBuild || 'dev'}.`);
        else if (asked) await dialog.showMessageBox(getWindow(), { type: 'info', title: 'armeniabot Activities', message: 'You have the newest version.', detail: `Build ${ownBuild || 'dev'}` });
        return { state: 'current' };
      }
      if (!asked && skipped === offer.build) return { state: 'skipped', build: offer.build };
      let yes;
      if (ui) yes = await ui.ask(offer, ownBuild);
      else {
        const notes = offer.notes ? `\n\nWhat's new:\n${offer.notes.slice(0, 900)}` : '';
        const { response } = await dialog.showMessageBox(getWindow(), {
          type: 'info', title: 'Update ready', buttons: ['Install and restart', 'Later'], defaultId: 0, cancelId: 1, noLink: true,
          message: `armeniabot Activities build ${offer.build} is out.`,
          detail: `You have build ${ownBuild || 'dev'}. It takes a few seconds and the app opens again by itself.${notes}`
        });
        yes = response === 0;
      }
      if (!yes) { skipped = offer.build; return { state: 'later', build: offer.build }; }
      chose = true;
      if (!canInstall) return { state: 'not-windows', build: offer.build };
      await install(offer);
      return { state: 'installing', build: offer.build };
    } catch (err) {
      log.error('[update]', err.message);
      if ((asked || chose) && ui) await ui.info('warn', chose ? 'The update didn\'t install' : 'Couldn\'t check for updates', err.message);
      else if (asked) await dialog.showMessageBox(getWindow(), { type: 'warning', title: 'armeniabot Activities', message: 'Could not check for updates.', detail: err.message });
      else if (ui) ui.close('update');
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

module.exports = { createUpdater, tagBuild, pick, patchName, looksRight, looksRightLinux, installArgs, SILENT };
