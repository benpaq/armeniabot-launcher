'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const { createProjector } = require('../src/projector');

// a stand-in for Electron's BrowserWindow / ipcMain: what the projector asks of them
function fakes() {
  const made = [];
  class BrowserWindow extends EventEmitter {
    constructor(o) {
      super(); this.o = o; this.destroyed = false; this.sent = []; this.muted = false; made.push(this);
      const wc = new EventEmitter();
      Object.assign(wc, { mainFrame: { processId: 7, routingId: made.length }, setAudioMuted: m => { this.muted = m; }, setWindowOpenHandler() {}, send: (ch, v) => this.sent.push([ch, v]) });
      this.webContents = wc;
    }
    setMenu() {} isDestroyed() { return this.destroyed; }
    loadURL(u) { this.url = u; return Promise.resolve(); }
    destroy() { this.destroyed = true; this.emit('closed'); }
  }
  const ipcMain = new EventEmitter();
  return { BrowserWindow, ipcMain, made };
}
const isServer = u => /^https:\/\/play\.armeniabot\.com\//.test(u);
const URL1 = 'https://play.armeniabot.com/home/projector.html#token=t&id=a&kind=yt&url=x';

test('projector: only the library\'s own page, a hidden muted window, kept in step, replaced, stopped', () => {
  const { BrowserWindow, ipcMain, made } = fakes();
  const p = createProjector({ BrowserWindow, ipcMain, isServer });
  assert.ok(p.start('https://evil.example/home/projector.html').error);
  assert.strictEqual(made.length, 0);
  assert.ok(p.start(URL1).ok);
  const w = made[0];
  assert.strictEqual(w.o.show, false);
  assert.strictEqual(w.o.webPreferences.contextIsolation, true);
  assert.ok(w.muted, 'the player hears their own copy, not the projector');
  assert.strictEqual(w.url, URL1);
  p.start(URL1);
  assert.strictEqual(made.length, 1, 'the same video again: the same window');
  p.sync({ want: 12.5, paused: false });
  p.sync({ want: null, paused: true });
  assert.deepStrictEqual(w.sent, [['projector:sync', { want: 12.5, paused: false }], ['projector:sync', { want: null, paused: true }]]);
  // only its own window's frame records itself
  assert.ok(p.owns({ top: { processId: 7, routingId: 1 } }));
  assert.ok(!p.owns({ top: { processId: 7, routingId: 2 } }));
  assert.ok(!p.owns(null));
  // a word from some other window is ignored; its own page saying it ended closes it
  ipcMain.emit('projector:state', { sender: {} }, 'ended');
  assert.ok(!w.destroyed);
  p.start(URL1.replace('id=a', 'id=b'));
  assert.ok(w.destroyed && made.length === 2, 'a new video replaces the window');
  ipcMain.emit('projector:state', { sender: made[1].webContents }, 'error', 'no');
  assert.ok(made[1].destroyed && !p.running());
});
