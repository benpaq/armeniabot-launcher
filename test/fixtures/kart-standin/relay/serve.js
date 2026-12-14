// The bot's real race relay (kartnet.js from the netcode bundle) with one made-up running race,
// plus the stand-in page under /kart/.
const http = require('http'), fs = require('fs'), path = require('path');
const kartnet = require('./kartnet');
const root = process.env.WWW || path.join(__dirname, '../www');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm' };
const id = 'ab'.repeat(16), adm = ['11'.repeat(16), '22'.repeat(16)];
const room = { code: 'TEST', state: 'running', revision: 1, launch: { id, roster: [{ seat: 0 }, { seat: 1 }] },
  members: new Map([['t0', { seat: 0 }], ['t1', { seat: 1 }]]), admissions: { t0: adm[0], t1: adm[1] } };
kartnet.rooms.rooms.set('TEST', room);
const srv = http.createServer((q, r) => {
  const f = path.join(root, decodeURIComponent(q.url.split('?')[0]).replace(/^\/kart\//, '').replace(/^\/+/, '') || 'index.html');
  fs.readFile(f, (e, b) => { if (e) { r.writeHead(404); r.end(); return; } r.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' }); r.end(b); });
});
kartnet.attach(srv);
srv.listen(+process.env.PORT || 8790, () => console.log('relay up', srv.address().port, id));
module.exports = { id, adm };
