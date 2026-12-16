'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createSettings, DEFAULTS } = require('../src/settings');
const { installArgs, SILENT } = require('../src/updater');

test('settings: defaults, kept between runs, only known keys of the right type', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abset-'));
  const seen = [];
  const s = createSettings(dir, all => seen.push(all));
  assert.deepStrictEqual(s.all(), DEFAULTS);
  s.set('showUnported', false);
  s.set('desktopShortcut', 'no');          // wrong type: ignored
  s.set('somethingElse', true);            // unknown: ignored
  assert.deepStrictEqual(s.all(), { showUnported: false, desktopShortcut: true, richPresence: true, crystalBrowser: false, creatorBrowser: false, boundlessBrowser: false, waddleBrowser: false, belthasarBrowser: false, rogueBrowser: false, fusionBrowser: false, quest64Browser: false, nookBrowser: false, mk64Browser: false, sims2Browser: false, kartBrowser: false, trayOnClose: false, openAtLogin: false, startMinimized: false, autoLaunchLast: false, blockAds: true });
  assert.strictEqual(seen.length, 1);
  const again = createSettings(dir);
  assert.strictEqual(again.get('showUnported'), false);
  fs.writeFileSync(path.join(dir, 'settings.json'), '{broken');
  assert.deepStrictEqual(createSettings(dir).all(), DEFAULTS);
});

test('installer switches: no desktop shortcut only when asked, nothing else gets through', () => {
  assert.deepStrictEqual(installArgs([]), SILENT);
  assert.deepStrictEqual(installArgs(['/MERGETASKS=!desktopicon']), [...SILENT, '/MERGETASKS=!desktopicon']);
  assert.deepStrictEqual(installArgs(['/DIR=C:\\evil', '/MERGETASKS=!desktopicon & calc']), SILENT);
  assert.deepStrictEqual(installArgs(null), SILENT);
});
