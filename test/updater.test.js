const test = require('node:test');
const assert = require('node:assert');
const { tagBuild, pick, looksRight } = require('../src/updater');

const FILE = 'armeniabot-Activities-Setup.exe';
const release = (tag, extra = {}) => ({
  tag_name: tag, body: 'New things', draft: false, prerelease: false,
  assets: [{ name: FILE, size: 1234, browser_download_url: 'https://github.com/x/y/releases/download/' + tag + '/' + FILE }], ...extra
});

test('reads build numbers from tags', () => {
  assert.strictEqual(tagBuild('build-42'), 42);
  assert.strictEqual(tagBuild('v1.0'), 0);
  assert.strictEqual(tagBuild(null), 0);
});

test('offers only a newer build that has the installer', () => {
  assert.strictEqual(pick(release('build-5'), 5, FILE), null, 'same build');
  assert.strictEqual(pick(release('build-4'), 5, FILE), null, 'older build');
  assert.deepStrictEqual(pick(release('build-6'), 5, FILE), { build: 6, notes: 'New things', url: release('build-6').assets[0].browser_download_url, size: 1234 });
  assert.strictEqual(pick(release('build-6', { assets: [] }), 5, FILE), null, 'no installer');
  assert.strictEqual(pick(release('build-6', { draft: true }), 5, FILE), null, 'draft');
  assert.strictEqual(pick(release('build-6', { prerelease: true }), 5, FILE), null, 'pre-release');
  assert.strictEqual(pick(null, 5, FILE), null, 'no release yet');
});

test('a download must be whole and a Windows program', () => {
  const good = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(8)]);
  assert.ok(looksRight(good, 10));
  assert.ok(!looksRight(good, 11), 'cut short');
  assert.ok(!looksRight(Buffer.from('<html>....'), 10), 'an error page');
});

test('asks before installing, and says when it is up to date', async () => {
  const { createUpdater } = require('../src/updater');
  const asked = [];
  const make = (rel, answer) => createUpdater({
    app: { quit() { throw new Error('should not quit'); } },
    dialog: { showMessageBox: async (w, o) => { asked.push(o.message); return { response: answer }; } },
    net: { fetch: async () => ({ ok: true, status: 200, json: async () => rel }) },
    getWindow: () => null, ownBuild: 5, repo: 'x/y', file: FILE, log: { error() {} }
  });
  assert.strictEqual((await make(release('build-7'), 1).check(true)).state, 'later');
  assert.match(asked.pop(), /build 7 is out/);
  assert.strictEqual((await make(release('build-5'), 0).check(true)).state, 'current');
  assert.match(asked.pop(), /newest version/);
});

test('the app\'s own update window: asked instead of the message box, notes without attribution lines', async () => {
  const { createUpdater } = require('../src/updater');
  const { noteLines } = require('../src/updatewin');
  assert.deepStrictEqual(noteLines('Full screen button\n\n- Settings\nCo-Authored-By: Claude <x@y>\nClaude-Session: https://claude.ai/code/x\nhttps://example.com/a'), ['Full screen button', 'Settings']);
  const seen = [];
  const ui = { ask: async (o, own) => { seen.push(['ask', o.build, own]); return false; }, info: async (k, t) => { seen.push(['info', k, t]); }, progress() {}, close() {} };
  const make = rel => createUpdater({ app: { quit() {} }, dialog: { showMessageBox: async () => { throw new Error('no message boxes'); } },
    net: { fetch: async () => ({ ok: true, status: 200, json: async () => rel }) }, getWindow: () => null, ownBuild: 5, repo: 'x/y', file: FILE, ui, log: { error() {} } });
  assert.strictEqual((await make(release('build-7')).check(true)).state, 'later');
  assert.strictEqual((await make(release('build-5')).check(true)).state, 'current');
  assert.deepStrictEqual(seen, [['ask', 7, 5], ['info', 'info', 'You have the newest version']]);
});

test('(2026-12-11) a release with a small update for this app\'s runtime key offers that; any other key gets the installer', () => {
  const { pick, patchName } = require('../src/updater');
  const key = '0123456789abcdef';
  const rel = {
    tag_name: 'build-9', body: 'x', assets: [
      { name: 'armeniabot-Activities-Setup.exe', browser_download_url: 'https://e/setup.exe', size: 3000000 },
      { name: patchName(key), browser_download_url: 'https://e/update.exe', size: 4000000 }
    ]
  };
  assert.deepStrictEqual(pick(rel, 8, 'armeniabot-Activities-Setup.exe', key), { build: 9, notes: 'x', url: 'https://e/update.exe', size: 4000000, small: true });
  assert.strictEqual(pick(rel, 8, 'armeniabot-Activities-Setup.exe', 'fedcba9876543210').url, 'https://e/setup.exe');
  assert.strictEqual(pick(rel, 8, 'armeniabot-Activities-Setup.exe', '').url, 'https://e/setup.exe');
  assert.strictEqual(patchName('../x'), '');
});
