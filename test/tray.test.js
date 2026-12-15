'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createRecent, MAX } = require('../src/recent');
const { createTray, menuTemplate, cleanFriends } = require('../src/tray');

test('recent games: newest first, at most five, kept between runs, titles and pictures kept', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abrec-'));
  let t = 1000, changes = 0;
  const r = createRecent(dir, () => changes++, () => t++);
  assert.deepStrictEqual(r.all(), []);
  assert.strictEqual(r.played('crystal', 'Procedural Crystal', 'https://x/covers/c.png'), true);
  r.played('daily', 'Armeniamon Daily', 'https://x/bot-avatar.png');
  // the same game still open (the library sends its line again and again): no redraw
  assert.strictEqual(r.played('daily', 'Armeniamon Daily', 'https://x/bot-avatar.png'), false);
  // a native port's start says only its id: the title and picture stay
  r.played('crystal');
  assert.deepStrictEqual(r.all().map(x => [x.id, x.title, x.image]), [['crystal', 'Procedural Crystal', 'https://x/covers/c.png'], ['daily', 'Armeniamon Daily', 'https://x/bot-avatar.png']]);
  for (const id of ['a', 'b', 'c', 'd', 'e']) r.played(id, id.toUpperCase());
  assert.strictEqual(r.all().length, MAX);
  assert.deepStrictEqual(r.all().map(x => x.id), ['e', 'd', 'c', 'b', 'a']);
  // bad ids and links never get in
  assert.strictEqual(r.played('../../x'), false);
  r.played('f', 'F', 'javascript:alert(1)');
  assert.strictEqual(r.all()[0].image, '');
  assert.deepStrictEqual(createRecent(dir).all().map(x => x.id), ['f', 'e', 'd', 'c', 'b']);
  assert.ok(changes >= 7);
  fs.writeFileSync(path.join(dir, 'recent.json'), 'nope');
  assert.deepStrictEqual(createRecent(dir).all(), []);
});

test('tray menu: recent games first (with "&" kept), then Library, ROMs folder, Settings, updates, Exit', () => {
  const acts = [];
  const t = menuTemplate({ recent: [{ id: 'kh', title: 'Kingdom Hearts & co' }, { id: 'crystal', title: 'Procedural Crystal' }],
    running: id => id === 'crystal', act: (a, id) => acts.push([a, id]) });
  assert.deepStrictEqual(t.map(i => i.type === 'separator' ? '-' : i.label),
    ['Kingdom Hearts && co', 'Procedural Crystal', '-', 'Library', 'Downloads', 'ROMs folder', '-', 'Settings', 'Check for updates', '-', 'Exit armeniabot Activities']);
  assert.strictEqual(t[1].sublabel, 'Playing');
  for (const i of t) if (i.click) i.click();
  assert.deepStrictEqual(acts, [['play', 'kh'], ['play', 'crystal'], ['library', undefined], ['downloads', undefined], ['roms', undefined], ['settings', undefined], ['update', undefined], ['quit', undefined]]);
  // nothing played yet: no games and no line above Library
  assert.strictEqual(menuTemplate({ recent: [], act: () => {} })[0].label, 'Library');
});

test('tray menu: friends online (2026-12-15) in a submenu above Library, at most 8 named, a click opens the friends panel', () => {
  const acts = [];
  const friends = cleanFriends([{ name: 'David', game: 'crystal', gameTitle: 'Procedural Crystal' }, { name: 'Ani & co', game: '' }, { name: '' }, null, 'x',
    ...Array.from({ length: 9 }, (_, i) => ({ name: `F${i}` }))]);
  assert.strictEqual(friends.length, 11);
  const t = menuTemplate({ recent: [], friends, act: a => acts.push(a) });
  assert.strictEqual(t[0].label, 'Friends online (11)');
  assert.deepStrictEqual(t[0].submenu.slice(0, 2).map(i => i.label), ['David: playing Procedural Crystal', 'Ani && co: in the library']);
  assert.strictEqual(t[0].submenu.length, 9);
  assert.strictEqual(t[0].submenu[8].label, 'and 3 more');
  t[0].submenu[0].click();
  assert.deepStrictEqual(acts, ['friends']);
  assert.strictEqual(t[1].type, 'separator');
  assert.strictEqual(t[2].label, 'Library');
});

test('tray: only while the setting is on; a click opens the library; the menu follows the recent games', () => {
  const made = [];
  function Tray(img) { const ev = {}; const o = { img, tip: '', menu: null, gone: false, ev,
    setToolTip(t) { o.tip = t; }, on(n, f) { ev[n] = f; }, setContextMenu(m) { o.menu = m; }, isDestroyed: () => o.gone, destroy() { o.gone = true; },
    displayBalloon(b) { o.balloon = b; } }; made.push(o); return o; }
  const Menu = { buildFromTemplate: t => t };
  const img = { resize: () => img, isEmpty: () => false };
  const nativeImage = { createFromPath: () => img };
  let list = [{ id: 'daily', title: 'Armeniamon Daily' }];
  const acts = [];
  const tray = createTray({ Tray, Menu, nativeImage, net: {}, BrowserWindow: function () {}, iconPath: 'x', dir: os.tmpdir(),
    recent: { all: () => list }, running: () => false, act: (a, id) => acts.push([a, id]), platform: 'win32' });
  assert.strictEqual(tray.on(), false);
  tray.set(true);
  assert.strictEqual(made.length, 1);
  assert.strictEqual(made[0].tip, 'armeniabot Activities');
  assert.strictEqual(made[0].menu[0].label, 'Armeniamon Daily');
  made[0].ev.click();
  assert.deepStrictEqual(acts, [['library', undefined]]);
  list = [{ id: 'kh', title: 'KH' }, ...list];
  tray.draw();
  assert.deepStrictEqual(made[0].menu.slice(0, 2).map(i => i.label), ['KH', 'Armeniamon Daily']);
  tray.friends([{ name: 'David', game: 'kh', gameTitle: 'KH' }]);
  assert.strictEqual(made[0].tip, 'armeniabot Activities: 1 friend online');
  assert.strictEqual(made[0].menu.find(i => i.submenu).label, 'Friends online (1)');
  tray.tell('Still running', 'In the tray');
  assert.strictEqual(made[0].balloon.title, 'Still running');
  tray.set(true);                      // (on already: still one icon)
  assert.strictEqual(made.length, 1);
  tray.set(false);
  assert.strictEqual(made[0].gone, true);
  assert.strictEqual(tray.on(), false);
});
