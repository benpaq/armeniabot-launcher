'use strict';
// stands in for LÖVE + the native layer for Pokémon Boundless in test/boundless.test.js: says hello, waits for go,
// then does what the game does: a Showdown request, a page button pressed, Poképile opened from the PC; and
// /tmp/cross_now = stepping into another game: it starts again by itself inside the same process (a new line)
const net = require('net');
const { frame, reader } = require('../../src/native/crystal');
let sock;
const box = {};
const heard = [];
const send = (op, name, data) => sock.write(frame(op, name, data));
function line() {
  sock = net.connect(Number(process.env.ARMENIABOT_BRIDGE_PORT), '127.0.0.1');
  sock.on('connect', () => send('H', '', process.env.ARMENIABOT_BRIDGE_KEY));
  sock.on('data', reader(onFrame));
  sock.on('error', () => process.exit(3));
}
function onFrame(op, name, data) {
  if (op === 'W' && name === 'cross_now' && box.cross_now !== data.toString('utf8')) {
    box.cross_now = data.toString('utf8');
    send('Q', '', 'restart');
    const old = sock;
    setTimeout(() => { old.removeAllListeners('error'); old.on('error', () => {}); old.destroy(); line(); }, 100);
    return;
  }
  if (op === 'W') box[name] = data.toString('utf8');
  if (op === 'F') { heard.push('F ' + name); send('L', '', 'window ' + name); }
  if (op === 'G') {
    send('L', '', 'seen ' + JSON.stringify({ world: box.coop_world, identity: process.env.ARMENIABOT_GAME_IDENTITY }));
    send('W', 'sd_req', '{"op":"turn","id":1}');
    send('U', '', 'native:btn?id=look-btn');
    send('U', '', 'native:btn?id=../../x');
    send('W', 'coop_pile', 'open 7');
  }
  if (op === 'X') { send('Q', '', 'app'); setTimeout(() => process.exit(0), 100); }
}
line();
