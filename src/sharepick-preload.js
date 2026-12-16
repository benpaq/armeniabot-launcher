'use strict';
// The screen share picker's page (sharepick.html): the list to show, and what was picked. Nothing else.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('share', {
  on: fn => ipcRenderer.on('share:list', (e, list) => { try { fn(list); } catch { /* the page's own */ } }),
  pick: (id, audio) => ipcRenderer.send('share:answer', { id: String(id), audio: !!audio }),
  cancel: () => ipcRenderer.send('share:answer', null)
});
