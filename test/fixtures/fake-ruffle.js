'use strict';
// A stand-in for ruffle.exe in the tests (test/waddle.test.js): plays "Club Penguin" the way the real game talks:
// the movie over HTTP from the address it is given, then a sign-in packet on the first socket it may use
// (--socket-allow), and writes what came back to FAKE_RUFFLE_OUT.
const net = require('net');
const fs = require('fs');
(async () => {
  const args = process.argv.slice(2);
  const url = args.find(a => /^http:\/\//.test(a));
  const sockets = args.map((a, i) => (a === '--socket-allow' ? args[i + 1] : null)).filter(Boolean);
  const vars = args.filter(a => a.startsWith('-P')).map(a => a.slice(2));
  const out = { url, vars, sockets, args };
  const r = await fetch(url);
  out.movie = { status: r.status, text: await r.text() };
  const r2 = await fetch(new URL('/play/v2/client/shell.swf', url));
  out.shell = await r2.text();
  const [host, port] = sockets[0].split(':');
  out.reply = await new Promise((resolve, reject) => {
    const s = net.connect(Number(port), host, () => {
      // one packet cut in two, then another in the same write as the end of the first
      s.write("<msg t='sys'><body action='verChk'");
      setTimeout(() => s.write(" r='0'><ver v='153' /></body></msg>\0%xt%s%j#js%-1%\0"), 50);
    });
    let got = '';
    s.on('data', d => { got += d; if ((got.match(/\0/g) || []).length >= 2) { s.end(); resolve(got); } });
    s.on('error', reject);
    setTimeout(() => resolve(got), 5000);
  });
  fs.writeFileSync(process.env.FAKE_RUFFLE_OUT, JSON.stringify(out));
  process.exit(Number(process.env.FAKE_RUFFLE_CODE || 0));
})().catch(err => { fs.writeFileSync(process.env.FAKE_RUFFLE_OUT, JSON.stringify({ error: err.message })); process.exit(3); });
