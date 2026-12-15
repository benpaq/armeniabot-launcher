'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { startupPlan, loginItem, STARTUP_ARG } = require('../src/startup');

test('startup: a normal start shows the window, and opens the last game only when asked', () => {
  const recent = [{ id: 'kh' }, { id: 'crystal' }];
  assert.deepStrictEqual(startupPlan({ argv: ['app.exe'], settings: {}, recent }), { show: 'normal', play: null });
  assert.deepStrictEqual(startupPlan({ argv: ['app.exe'], settings: { autoLaunchLast: true }, recent }), { show: 'normal', play: 'kh' });
  assert.deepStrictEqual(startupPlan({ argv: ['app.exe'], settings: { autoLaunchLast: true }, recent: [] }), { show: 'normal', play: null });
  // started by hand while "start minimized" is on: still a normal window (it's only for starts with Windows)
  assert.deepStrictEqual(startupPlan({ argv: ['app.exe'], settings: { startMinimized: true }, recent }).show, 'normal');
});

test('startup: with Windows and "start minimized": minimized, or only in the tray, and no game opens', () => {
  const argv = ['app.exe', STARTUP_ARG];
  assert.deepStrictEqual(startupPlan({ argv, settings: { startMinimized: true, autoLaunchLast: true }, recent: [{ id: 'kh' }] }), { show: 'minimized', play: null });
  assert.deepStrictEqual(startupPlan({ argv, settings: { startMinimized: true, trayOnClose: true }, recent: [] }), { show: 'tray', play: null });
  // with Windows but not minimized: a normal start (the last game too, if asked)
  assert.deepStrictEqual(startupPlan({ argv, settings: { autoLaunchLast: true }, recent: [{ id: 'kh' }] }), { show: 'normal', play: 'kh' });
});

test('startup: the login item follows the setting and always carries --startup', () => {
  assert.deepStrictEqual(loginItem({ openAtLogin: true }), { openAtLogin: true, args: [STARTUP_ARG] });
  assert.deepStrictEqual(loginItem({}), { openAtLogin: false, args: [STARTUP_ARG] });
});
