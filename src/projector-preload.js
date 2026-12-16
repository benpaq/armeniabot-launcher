'use strict';
// The projector window's page (projector.js): what to play, kept in step by the page that lent the app (projector.js)
const { contextBridge, ipcRenderer } = require('electron');
let fn = null;
ipcRenderer.on('projector:sync', (e, s) => { if (fn) try { fn({ want: s && s.want != null ? Number(s.want) : null, paused: !!(s && s.paused) }); } catch { /* the page's own */ } });
contextBridge.exposeInMainWorld('armeniaProjector', {
  onSync: f => { if (typeof f === 'function') fn = f; },
  state: (st, msg) => ipcRenderer.send('projector:state', String(st || ''), String(msg || ''))
});
