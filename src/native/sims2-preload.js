'use strict';
// The Sims 2 window's page (sims2.html, src/native/sims2.js): what to show, and the buttons pressed. Nothing else.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('sims2', {
  on: fn => ipcRenderer.on('sims2:view', (e, view) => { try { fn(view); } catch { /* the page's own */ } }),
  ask: what => ipcRenderer.send('sims2:ask', String(what))
});
