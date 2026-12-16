'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ElectronBlocker } = require('@ghostery/adblocker-electron');
const { createAdblock, URLS } = require('../src/adblock');

const LISTS = [
  '||doubleclick.net^',
  '||youtube.com/pagead/',
  '||youtube.com/api/stats/ads',
  '||armeniabot.com^',                     // a list that names us must still never touch us
  '||imasdk.googleapis.com/js/sdkloader/ima3.js$script,redirect=google-ima.js',
].join('\n');
const det = (url, over = {}) => ({ id: 1, url, method: 'GET', resourceType: 'xhr', referrer: 'https://www.youtube.com/', webContentsId: 1, ...over });

test('adblock: blocks ads on video sites, never the library, the bot or a page itself', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-'));
  const ab = createAdblock({ dir, engine: ElectronBlocker.parse(LISTS, { loadNetworkFilters: true }) });
  assert.ok(ab.ready());
  assert.deepStrictEqual(ab.check(det('https://googleads.g.doubleclick.net/pagead/id')), { cancel: true });
  assert.deepStrictEqual(ab.check(det('https://www.youtube.com/pagead/viewthroughconversion/1')), { cancel: true });
  assert.deepStrictEqual(ab.check(det('https://www.youtube.com/api/stats/ads?ver=2')), { cancel: true });
  // the video itself plays
  assert.strictEqual(ab.check(det('https://www.youtube.com/embed/dQw4w9WgXcQ', { resourceType: 'subFrame' })), null);
  assert.strictEqual(ab.check(det('https://rr1---sn-abc.googlevideo.com/videoplayback?id=1')), null);
  // ours: not even looked at, whatever a list says
  assert.strictEqual(ab.check(det('https://play.armeniabot.com/games/home/home/home.js', { resourceType: 'script' })), null);
  assert.strictEqual(ab.check(det('https://discord.com/api/oauth2/authorize')), null);
  // a whole window is never blocked
  assert.strictEqual(ab.check(det('https://ad.doubleclick.net/x', { resourceType: 'mainFrame' })), null);
  // a redirect rule gives a harmless stand-in (so the player doesn't wait on the missing ad script)
  const r = ab.check(det('https://imasdk.googleapis.com/js/sdkloader/ima3.js', { resourceType: 'script' }));
  assert.ok(r && /^data:/.test(r.redirectURL), JSON.stringify(r));
  assert.ok(ab.count() >= 4);
  // turned off in SETTINGS: everything goes through
  ab.set(false);
  assert.strictEqual(ab.check(det('https://googleads.g.doubleclick.net/pagead/id')), null);
});

test('adblock: only video sites and ad networks are handed to the listener', () => {
  for (const u of URLS) assert.ok(/^\*:\/\/\*\.[a-z0-9.-]+\/\*$/.test(u), u);
  assert.ok(URLS.includes('*://*.youtube.com/*') && URLS.includes('*://*.twitch.tv/*'));
  assert.ok(!URLS.some(u => /armeniabot|discord/.test(u)));
});

test('adblock: lists kept on the PC, fetched again when old, older copy used offline', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-'));
  const file = path.join(dir, 'adblock-engine.bin');
  let fetched = 0;
  const lib = { ...require('@ghostery/adblocker-electron') };
  lib.ElectronBlocker = class extends ElectronBlocker {
    static async fromPrebuiltAdsAndTracking() { fetched++; if (lib.offline) throw new Error('offline'); return ElectronBlocker.parse(LISTS); }
  };
  const a1 = createAdblock({ dir, lib });
  await a1.start();
  assert.ok(a1.ready() && fs.existsSync(file) && fetched === 1);
  const a2 = createAdblock({ dir, lib });
  await a2.start();
  assert.ok(a2.ready() && fetched === 1, 'a fresh copy on the PC is used as it is');
  const old = (Date.now() - 4 * 24 * 3600 * 1000) / 1000;
  fs.utimesSync(file, old, old);
  lib.offline = true;
  const a3 = createAdblock({ dir, lib });
  await a3.start();
  assert.ok(a3.ready() && fetched === 2, 'old copy: fetched again, and the old one used when that fails');
  assert.deepStrictEqual(a3.check(det('https://googleads.g.doubleclick.net/pagead/id')), { cancel: true });
  const off = createAdblock({ dir, lib, enabled: false });
  await off.start();
  assert.ok(!off.ready(), 'off: nothing loaded');
});
