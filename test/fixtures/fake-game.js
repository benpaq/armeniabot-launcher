'use strict';
// stands in for LÖVE + the native layer (native/crystal/native/bridge.lua) in test/native.test.js: says hello,
// takes the start files, saves, earns two achievements, then START > QUIT, and quits when the app says so
const net = require('net');
const fs = require('fs');
const path = require('path');
const { frame, reader } = require('../../src/native/crystal');
const dir = process.argv[2];
const sock = net.connect(Number(process.env.ARMENIABOT_BRIDGE_PORT), '127.0.0.1');
const box = {};
const send = (op, name, data) => sock.write(frame(op, name, data));
sock.on('connect', () => send('H', '', process.env.ARMENIABOT_BRIDGE_KEY));
sock.on('data', reader((op, name, data) => {
  if (op === 'W') box[name] = data.toString('utf8');
  if (op === 'G') {
    // what the game got before its start, for the test to check
    const seen = { world: box.coop_world, cloud: box.coop_cloud, config: box.coop_config, chat: box.native_chat,
      identity: process.env.ARMENIABOT_CRYSTAL_IDENTITY, conf: fs.existsSync(path.join(dir, 'conf_web.lua')), shim: fs.readFileSync(path.join(dir, 'conf.lua'), 'utf8') };
    send('L', '', 'seen ' + JSON.stringify(seen));
    send('W', 'coop_cloudsave', 'SAVE ONE');
    send('W', 'coop_ach', 'n=1 ids=CR1 CR2 XX9');
    send('W', 'coop_status', 'where=NEW BARK\nbadges=0');
    setTimeout(() => send('U', '', 'pcgweb:close'), 300);
  }
  if (op === 'X') { send('Q', '', ''); setTimeout(() => process.exit(0), 100); }
}));
sock.on('error', () => process.exit(3));
