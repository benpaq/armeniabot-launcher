'use strict';
// stands in for LÖVE + the native layer for Pokémon Boundless in test/boundless.test.js: says hello, waits for go,
// then does what the game does: a Showdown request, a page button pressed, Poképile opened from the PC
const net = require('net');
const { frame, reader } = require('../../src/native/crystal');
const sock = net.connect(Number(process.env.ARMENIABOT_BRIDGE_PORT), '127.0.0.1');
const box = {};
const heard = [];
const send = (op, name, data) => sock.write(frame(op, name, data));
sock.on('connect', () => send('H', '', process.env.ARMENIABOT_BRIDGE_KEY));
sock.on('data', reader((op, name, data) => {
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
}));
sock.on('error', () => process.exit(3));
