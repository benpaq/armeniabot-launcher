'use strict';
// Gold Guy Drop's native port (src/native/drop.js) against a stand-in bot, with a node script in place of LÖVE
// (fixtures/fake-drop.js): game.love from the bot's love.js package, the cloud save down and up, the custom sounds,
// a score -> the bot, the leaderboard file, the #1 command, back to the library.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { createDrop, walkSave, writeCloud } = require('../src/native/drop');
const { loveSaveRoot, oldLoveSaveRoot } = require('../src/native/lovesaves');

test('walkSave skips the app\'s own files; writeCloud removes what the cloud lacks', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drop-walk-'));
  fs.mkdirSync(path.join(dir, 'conf')); fs.mkdirSync(path.join(dir, 'ggd_sounds'));
  fs.writeFileSync(path.join(dir, 'conf', 'data'), 'x');
  fs.writeFileSync(path.join(dir, 'old.txt'), 'old');
  fs.writeFileSync(path.join(dir, 'ggd_board.json'), '{}');
  fs.writeFileSync(path.join(dir, 'ggd_sounds', 'neegy.ogg'), 'ogg');
  assert.deepStrictEqual(walkSave(dir).map(f => f.rel).sort(), ['conf/data', 'old.txt']);
  writeCloud(dir, { at: 1, files: { 'conf/data': Buffer.from('cloud').toString('base64'), '../evil': 'AA==', 'ggd_cmd.json': 'AA==' } });
  assert.strictEqual(fs.readFileSync(path.join(dir, 'conf', 'data'), 'utf8'), 'cloud');
  assert.ok(!fs.existsSync(path.join(dir, 'old.txt')));
  assert.ok(!fs.existsSync(path.join(dir, 'ggd_cmd.json')));
  assert.ok(fs.existsSync(path.join(dir, 'ggd_sounds', 'neegy.ogg')));
  assert.ok(!fs.existsSync(path.join(path.dirname(dir), 'evil')));
});

test('native Gold Guy Drop: files, cloud save, sounds, score, #1, leaderboard, back', async () => {
  const love = Buffer.from('this is game.love');
  const gamejs = `Module.expectedDataFileDownloads++;\n(function(){ loadPackage({"package_uuid":"0fd49e0b-6fa9-4456-b16d-28ecf45005fd","remote_package_size":${love.length},"files":[{"filename":"/game.love","crunched":0,"start":0,"end":${love.length},"audio":false}]});\n})();\n`;
  const posted = { saves: [], scores: [], vs: [] };
  const cloud = { at: 5000, files: { 'conf/data': Buffer.from('from the bot').toString('base64') } };
  const json = (res, o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
  const body = req => new Promise(r => { let s = ''; req.on('data', c => (s += c)); req.on('end', () => r(s)); });
  const srv = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    const p = u.pathname.replace(/^\/drop\//, '');
    if (p.startsWith('api/') && u.searchParams.get('t') !== '100000000000000001.x.y') { res.writeHead(403); return res.end(); }
    if (p === 'game.js') return res.end(gamejs);
    if (p === 'game.data') return res.end(love);
    if (p === 'api/save' && req.method === 'GET') return json(res, cloud);
    if (p === 'api/save') { posted.saves.push(JSON.parse(await body(req))); return json(res, { at: 9000 }); }
    if (p === 'api/sounds') return json(res, { sounds: [{ name: 'neegy', file: 'sounds/neegy.ogg', v: '1' }, { name: 'x', file: 'sounds/../../evil.ogg', v: '1' }] });
    if (p === 'sounds/neegy.ogg') return res.end('OggS');
    if (p === 'api/music') return json(res, { tracks: [{ id: 'Song A.mp3', title: 'Song A', file: 'music/Song%20A.mp3', v: '1' }, { id: 'evil', title: 'x', file: 'music/../../evil.mp3', v: '1' }] });
    if (p === 'music/Song%20A.mp3') return res.end('ID3 song a');
    if (p === 'api/score') { posted.scores.push(JSON.parse(await body(req))); return json(res, { better: true, place: 1, of: 2, first: true }); }
    if (p === 'api/vs') {
      const d = JSON.parse(await body(req));
      posted.vs.push(d);
      if (d.op === 'leave') return json(res, { state: 'gone' });
      const got = Math.max(0, ...(d.out || []).map(c => c.i));
      return json(res, { state: 'match', m: { id: 'm1', seed: 7, players: [{ uid: '100000000000000001', name: 'benpaq', config: '{}', me: true }, { uid: '2', name: 'David', config: '{}' }] }, chunks: [{ i: 1, d: 'BQY=' }].filter(c => c.i > (d.since || 0)), got });
    }
    if (p === 'api/board') return json(res, { modes: [{ id: 'sprint_10l', rows: [{ place: 1, name: 'benpaq', me: true }] }], overall: [] });
    res.writeHead(404); res.end();
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'drop-native-'));
  const saves = path.join(root, 'LOVE');
  process.env.FAKE_DROP_SAVES = saves;
  const saveDir = path.join(saves, 'armeniabot-drop-100000000000000001');
  fs.mkdirSync(saveDir, { recursive: true });
  fs.writeFileSync(path.join(saveDir, 'ggd_cmd.json'), '{"n":"old","do":"first"}');     // (left over: goes before the start)
  const events = [];
  let done;
  const ended = new Promise(r => { done = r; });
  const D = createDrop({
    server: `http://127.0.0.1:${srv.address().port}`, fetch: (u, o) => fetch(u, o),
    dataDir: path.join(root, 'app'),
    runtime: () => ({ exe: process.execPath, args: [path.join(__dirname, 'fixtures', 'fake-drop.js')] }),
    saveRoot: () => saves,
    emit: ev => { events.push(ev); if (ev.type === 'ended') done(ev); },
    log: { info() {}, warn() {}, error() {} }
  });
  await assert.rejects(D.launch({ ticket: 'nope' }));
  const r = await D.launch({ ticket: '100000000000000001.x.y' });
  assert.deepStrictEqual(r, { ok: true });
  const end = await Promise.race([ended, new Promise((_, no) => setTimeout(() => no(new Error('no end')), 20000))]);
  srv.close();
  assert.strictEqual(end.code, 0);
  const saw = JSON.parse(fs.readFileSync(path.join(saveDir, 'fake-saw.json'), 'utf8'));
  assert.strictEqual(saw.love, 'this is game.love');
  assert.strictEqual(saw.restored, 'from the bot');
  assert.deepStrictEqual(saw.sounds, ['neegy.ogg']);
  assert.ok(saw.files.includes('ggd_board.json'));
  assert.ok(!saw.files.includes('ggd_cmd.json'));
  assert.ok(saw.files.includes('ggd_music.json'));
  assert.strictEqual(posted.scores.length, 1);
  assert.strictEqual(posted.scores[0].mode, 'sprint_10l');
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(saveDir, 'fake-cmd.json'), 'utf8')).do, 'first');
  // music: the list before the start (the bad entry left out), then the track the game asked for
  assert.deepStrictEqual(saw.music, { tracks: [{ id: 'Song A.mp3', title: 'Song A' }] });
  const track = JSON.parse(fs.readFileSync(path.join(saveDir, 'fake-track.json'), 'utf8'));
  assert.deepStrictEqual(track, { t: { id: 'Song A.mp3', file: 'ggd_music/1.mp3' }, bytes: 'ID3 song a' });
  const board = JSON.parse(fs.readFileSync(path.join(saveDir, 'ggd_board.json'), 'utf8'));
  assert.strictEqual(board.modes[0].rows[0].name, 'benpaq');
  const last = posted.saves[posted.saves.length - 1];
  assert.ok(last, 'the save went up');
  assert.strictEqual(Buffer.from(last.files['conf/data'], 'base64').toString(), 'played on the PC');
  assert.ok(!Object.keys(last.files).some(k => k.startsWith('ggd_')));
  // versus: the join with the game's settings, its stream chunk to the bot, the opponent's chunk into ggd_vs.json
  assert.strictEqual(posted.vs[0].op, 'join');
  assert.ok(posted.vs.every(v => v.k === 'k1'), 'every call says which search it is about');
  assert.strictEqual(posted.vs[0].conf, '{"das":10}');
  assert.ok(posted.vs.some(v => (v.out || []).some(c => c.i === 1 && c.d === 'AQI=')));
  const vs = JSON.parse(fs.readFileSync(path.join(saveDir, 'fake-vs.json'), 'utf8'));
  assert.strictEqual(vs.k, 'k1');
  assert.strictEqual(vs.state, 'match');
  assert.strictEqual(vs.m.id, 'm1');
  assert.deepStrictEqual(vs.chunks, [{ i: 1, d: 'BQY=' }]);
  assert.ok(posted.vs.some(v => v.op === 'leave'), 'leaves the match when the game ends');
  assert.ok(events.some(e => e.type === 'library'));
  assert.ok(events.some(e => e.type === 'state' && e.state === 'running'));
  assert.ok(!fs.existsSync(path.join(root, 'evil.ogg')));
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(root, 'app', 'cloud-at-100000000000000001.json'), 'utf8')).at, 9000);
});

test('a score the bot can\'t take waits in a file and goes up at the next start, once', async () => {
  const love = Buffer.from('this is game.love');
  const gamejs = `(function(){ loadPackage({"package_uuid":"0fd49e0b-6fa9-4456-b16d-28ecf45005fd","remote_package_size":${love.length},"files":[{"filename":"/game.love","crunched":0,"start":0,"end":${love.length},"audio":false}]});\n})();\n`;
  let down = true;
  const scores = [];
  const srv = http.createServer((req, res) => {
    const p = new URL(req.url, 'http://x').pathname.replace(/^\/drop\//, '');
    let s = '';
    req.on('data', c => (s += c));
    req.on('end', () => {
      if (p === 'game.js') return res.end(gamejs);
      if (p === 'game.data') return res.end(love);
      if (p === 'api/score') {
        if (down) { res.writeHead(502); return res.end('<html>'); }
        scores.push(JSON.parse(s));
        return res.end('{"better":true,"place":1,"of":1}');
      }
      if (p === 'api/save' && req.method === 'GET') { res.writeHead(204); return res.end(); }
      if (p.startsWith('api/')) return res.end('{}');
      res.writeHead(404); res.end();
    });
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'drop-scores-'));
  process.env.FAKE_DROP_SAVES = path.join(root, 'LOVE');
  const run = async () => {
    let done;
    const ended = new Promise(r => { done = r; });
    const D = createDrop({ server: `http://127.0.0.1:${srv.address().port}`, fetch: (u, o) => fetch(u, o), dataDir: path.join(root, 'app'),
      runtime: () => ({ exe: process.execPath, args: [path.join(__dirname, 'fixtures', 'fake-drop.js')] }), saveRoot: () => path.join(root, 'LOVE'),
      emit: ev => { if (ev.type === 'ended') done(ev); }, log: { info() {}, warn() {}, error() {} } });
    await D.launch({ ticket: '100000000000000001.x.y' });
    await ended;
  };
  const waiting = () => JSON.parse(fs.readFileSync(path.join(root, 'app', 'scores-100000000000000001.json'), 'utf8'));
  await run();
  const kept = waiting();
  assert.strictEqual(kept.length, 1);
  down = false;
  await run();
  srv.close();
  assert.strictEqual(scores.length, 2);
  assert.strictEqual(scores[0].g, kept[0].g);
  assert.notStrictEqual(scores[0].g, scores[1].g);
  assert.deepStrictEqual(waiting(), []);
});

// Steam Deck, Linux: LÖVE's folder is not Electron's appData, and the first start after build 58 has a note that the
// bot's save is here when the game never saw it
test('LÖVE\'s save folder on each system', () => {
  const at = o => loveSaveRoot(o).replace(/\\/g, '/');
  assert.strictEqual(at({ platform: 'win32', env: {}, appData: 'C:/a', home: 'C:/h' }), 'C:/a/LOVE');
  assert.strictEqual(at({ platform: 'darwin', env: {}, appData: '/a', home: '/h' }), '/a/LOVE');
  assert.strictEqual(at({ platform: 'linux', env: {}, appData: '/h/.config', home: '/h' }), '/h/.local/share/love');
  assert.strictEqual(at({ platform: 'linux', env: { XDG_DATA_HOME: '/d' }, appData: '/h/.config', home: '/h' }), '/d/love');
  assert.strictEqual(oldLoveSaveRoot({ platform: 'win32', appData: 'C:/a' }), null);
  assert.strictEqual(oldLoveSaveRoot({ platform: 'linux', appData: '/h/.config' }).replace(/\\/g, '/'), '/h/.config/love');
});
test('the old save folder on Linux: the bot\'s save is taken once, what was played here is kept aside', async () => {
  const love = Buffer.from('this is game.love');
  const gamejs = `(function(){ loadPackage({"package_uuid":"0fd49e0b-6fa9-4456-b16d-28ecf45005fd","remote_package_size":${love.length},"files":[{"filename":"/game.love","crunched":0,"start":0,"end":${love.length},"audio":false}]});\n})();\n`;
  let down = true;
  const srv = http.createServer((req, res) => {
    const p = new URL(req.url, 'http://x').pathname.replace(/^\/drop\//, '');
    req.resume();
    req.on('end', () => {
      if (p === 'game.js') return res.end(gamejs);
      if (p === 'game.data') return res.end(love);
      if (p === 'api/save' && req.method === 'GET') {
        if (down) { res.writeHead(502); return res.end('<html>'); }
        return res.end(JSON.stringify({ at: 5, files: { 'conf/data': Buffer.from('from the bot').toString('base64') } }));
      }
      if (p === 'api/save') return res.end('{"at":9}');
      if (p.startsWith('api/')) return res.end('{}');
      res.writeHead(404); res.end();
    });
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'drop-deck-'));
  const uid = '100000000000000001', id = `armeniabot-drop-${uid}`;
  const app = path.join(root, 'app'), saves = path.join(root, 'share', 'love'), old = path.join(root, 'config', 'love');
  process.env.FAKE_DROP_SAVES = saves;
  for (const [f, t] of [[path.join(saves, id, 'conf', 'data'), 'played on the Deck'], [path.join(old, id, 'conf', 'data'), 'from the bot'], [path.join(app, `cloud-at-${uid}.json`), '{"at":5}']]) {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, t);
  }
  const run = async () => {
    let done;
    const ended = new Promise(r => { done = r; });
    const D = createDrop({ server: `http://127.0.0.1:${srv.address().port}`, fetch: (u, o) => fetch(u, o), dataDir: app,
      runtime: () => ({ exe: process.execPath, args: [path.join(__dirname, 'fixtures', 'fake-drop.js')] }), saveRoot: () => saves, oldSaveRoot: () => old,
      emit: ev => { if (ev.type === 'ended') done(ev); }, log: { info() {}, warn() {}, error() {} } });
    await D.launch({ ticket: `${uid}.x.y` });
    await ended;
    return JSON.parse(fs.readFileSync(path.join(saves, id, 'fake-saw.json'), 'utf8')).restored;
  };
  const kept = () => fs.readdirSync(app).filter(f => f.startsWith('kept-'));
  // the bot is away: nothing is moved, nothing is lost
  fs.writeFileSync(path.join(saves, id, 'conf', 'data'), 'played on the Deck');
  assert.strictEqual(await run(), 'played on the Deck');
  assert.ok(fs.existsSync(path.join(old, id)));
  assert.deepStrictEqual(kept(), []);
  // it's back
  down = false;
  fs.writeFileSync(path.join(saves, id, 'conf', 'data'), 'played on the Deck');
  assert.strictEqual(await run(), 'from the bot');
  assert.strictEqual(kept().length, 1);
  assert.strictEqual(fs.readFileSync(path.join(app, kept()[0], 'conf', 'data'), 'utf8'), 'played on the Deck');
  assert.ok(!fs.existsSync(path.join(old, id)));
  // and only once: from here this device's save is as good as any
  assert.strictEqual(await run(), 'played on the PC');
  assert.strictEqual(kept().length, 1);
  srv.close();
});
