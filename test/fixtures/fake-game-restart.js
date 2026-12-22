'use strict';
// a second stand-in for LÖVE (test/robust.test.js): it saves, then starts itself again as the game's own "start again"
// does (a new line to the app), and says what save it was given each time. FAKE_LINGER: it stays until told to close.
const net = require('net');
const { frame, reader } = require('../../src/native/crystal');
let round = 0;
function play() {
  round++;
  const n = round;
  const sock = net.connect(Number(process.env.ARMENIABOT_BRIDGE_PORT), '127.0.0.1');
  const box = {};
  const send = (op, name, data) => sock.write(frame(op, name, data));
  sock.on('connect', () => send('H', '', process.env.ARMENIABOT_BRIDGE_KEY));
  sock.on('data', reader((op, name, data) => {
    if (op === 'W') box[name] = data.toString('utf8');
    if (op === 'G') {
      send('L', '', `round ${n} got "${box.coop_cloud}"`);
      if (process.env.FAKE_LINGER) return;
      if (n === 1) { send('W', 'coop_cloudsave', 'SAVED IN ROUND 1'); setTimeout(() => { sock.destroy(); play(); }, 200); }
      else setTimeout(() => { send('Q', '', ''); setTimeout(() => process.exit(0), 100); }, 300);
    }
    if (op === 'X') process.exit(0);
  }));
  sock.on('error', () => process.exit(3));
}
play();
