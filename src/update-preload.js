'use strict';
// The update window's page (update.html): what to show, and the button that was pressed. Nothing else.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('upd', {
  on: fn => ipcRenderer.on('upd:show', (e, view) => { try { fn(view); } catch { /* the page's own */ } }),
  answer: a => ipcRenderer.send('upd:answer', String(a)),
  fit: h => ipcRenderer.send('upd:fit', Number(h) || 0)
});
