'use strict';
// Stands in for Gold Guy Drop on LÖVE in drop.test.js: what parts/ggd.lua does over the app's line, run by node.
// argv[2] is the game.love the app passes; FAKE_DROP_SAVES is LÖVE's folder of save folders.
const net = require('net');
const fs = require('fs');
const path = require('path');
const frame = (op, name, data) => { const b = Buffer.from(data, 'utf8'); return Buffer.concat([Buffer.from(`${op} ${b.length} ${name || '-'}\n`), b]); };
const save = path.join(process.env.FAKE_DROP_SAVES, process.env.ARMENIABOT_GAME_IDENTITY);
const out = { love: fs.existsSync(process.argv[2]) && fs.readFileSync(process.argv[2], 'utf8'), files: fs.readdirSync(save).sort(),
  restored: fs.existsSync(path.join(save, 'conf', 'data')) && fs.readFileSync(path.join(save, 'conf', 'data'), 'utf8'),
  sounds: fs.existsSync(path.join(save, 'ggd_sounds')) ? fs.readdirSync(path.join(save, 'ggd_sounds')).sort() : [],
  music: fs.existsSync(path.join(save, 'ggd_music.json')) && JSON.parse(fs.readFileSync(path.join(save, 'ggd_music.json'), 'utf8')) };
fs.writeFileSync(path.join(save, 'fake-saw.json'), JSON.stringify(out));
const s = net.connect(Number(process.env.ARMENIABOT_BRIDGE_PORT), '127.0.0.1', () => {
  s.write(frame('H', 'drop', process.env.ARMENIABOT_BRIDGE_KEY));
  s.write(frame('L', '', 'GGD:' + JSON.stringify({ type: 'hello', save })));
  // a game is played: the save changes, the score goes up
  fs.mkdirSync(path.join(save, 'conf'), { recursive: true });
  fs.writeFileSync(path.join(save, 'conf', 'data'), 'played on the PC');
  s.write(frame('L', '', 'GGD:' + JSON.stringify({ type: 'track', id: 'Song A.mp3' })));
  // versus: look for an opponent, send a piece of this game's stream
  s.write(frame('L', '', 'GGD:' + JSON.stringify({ type: 'vs', op: 'join', conf: '{"das":10}', k: 'k1' })));
  s.write(frame('L', '', 'GGD:' + JSON.stringify({ type: 'vs', op: 'out', i: 1, d: 'AQI=' })));
  s.write(frame('L', '', 'GGD:' + JSON.stringify({ type: 'score', mode: 'sprint_10l', title: 'Sprint 10L', score: [20.5, 30], dir: [-1, -1], disp: '20.500"', rank: 3 })));
  setTimeout(() => {
    const cmd = path.join(save, 'ggd_cmd.json');
    fs.writeFileSync(path.join(save, 'fake-cmd.json'), fs.existsSync(cmd) ? fs.readFileSync(cmd) : '{}');
    const track = path.join(save, 'ggd_track.json');
    const t = fs.existsSync(track) ? JSON.parse(fs.readFileSync(track, 'utf8')) : {};
    fs.writeFileSync(path.join(save, 'fake-track.json'), JSON.stringify({ t, bytes: t.file ? fs.readFileSync(path.join(save, t.file), 'utf8') : null }));
    const vs = path.join(save, 'ggd_vs.json');
    fs.writeFileSync(path.join(save, 'fake-vs.json'), fs.existsSync(vs) ? fs.readFileSync(vs) : '{}');
    s.write(frame('L', '', 'GGD:' + JSON.stringify({ type: 'back' })));
    setTimeout(() => process.exit(0), 200);
  }, 1500);
});
