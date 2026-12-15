'use strict';
// How the app starts (benpaq 2026-12-15, library idea 12: "auto-launch the last game, open minimized, tray with friends
// online"). Three settings (settings.js): openAtLogin starts the app when you sign in to Windows (with --startup, so it
// knows), startMinimized makes such a start quiet (minimized, or only the tray icon when trayOnClose is on), and
// autoLaunchLast opens the game you played last as soon as the library is ready (not on a quiet start: a game
// shouldn't open where you can't see it).
const STARTUP_ARG = '--startup';

// { show: 'normal' | 'minimized' | 'tray', play: <game id> | null }
function startupPlan({ argv = [], settings = {}, recent = [] }) {
  const atLogin = argv.includes(STARTUP_ARG);
  if (atLogin && settings.startMinimized) return { show: settings.trayOnClose ? 'tray' : 'minimized', play: null };
  const last = recent.find(r => r && r.id);
  return { show: 'normal', play: settings.autoLaunchLast && last ? last.id : null };
}

// what app.setLoginItemSettings gets
function loginItem(settings = {}) {
  return { openAtLogin: !!settings.openAtLogin, args: [STARTUP_ARG] };
}

module.exports = { startupPlan, loginItem, STARTUP_ARG };
