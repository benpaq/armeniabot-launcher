'use strict';
// Custom Emerald's app side (src/native/creator.js): the page's creator-game.js in Node, and the starters' gate
const test = require('node:test');
const assert = require('node:assert');
const { bundleFiles, startMissing, startersReady, toLua, scaleNearest, cryEnvelope, emeraldRomIn } = require('../src/native/creator');
const { parsePackages } = require('../src/native/gamefiles');

const solid = (w, h, rgba) => ({ width: w, height: h, rgba: Buffer.alloc(w * h * 4).fill(Buffer.from(rgba)) });

test('the starters\' gate: three whole lines and Birch\'s chaser', () => {
  const m = (id, to) => ({ id, evos: to ? [{ to }] : [] });
  const b = { mons: [m(1, 2), m(2, 3), m(3), m(4, 5), m(5, 6), m(6), m(7, 8), m(8), m(9)], assign: { starters: [1, 4, 7], story: { birch: 9 } } };
  assert.deepStrictEqual(startMissing(b), { starters: 3, lines: 2, birch: true });
  assert.strictEqual(startersReady(b), false);
  b.mons.push(m(10)); b.mons[7].evos = [{ to: 10 }];
  assert.strictEqual(startersReady(b), true);
  assert.strictEqual(startersReady({}), false);
});

test('a bundle becomes the game\'s /tmp/creator files, as the page wrote them', () => {
  // a 4x4 picture: top half see-through, bottom half red; drawn at 64x64 with no smoothing
  const px = Buffer.alloc(4 * 4 * 4);
  for (let i = 8; i < 16; i++) px.set([255, 0, 0, 255], i * 4);
  const pic = { width: 4, height: 4, rgba: px };
  const bundle = { owner: 'me', wipe: 3, art: { title: 'T', cover: 'C', bad$: 'x' },
    mons: [{ id: 7, name: 'blorbo the great', category: 'blob', height: 0.5, weight: 2.5, files: { front: 'F', back: 'F', cry: 'data:audio/wav;base64,' + Buffer.from('RIFF').toString('base64') }, evos: [], anim: 3 }],
    assign: { starters: [7], story: { birch: 7 }, names: { 5: 'BOB' } } };
  const files = bundleFiles(bundle, url => (url === 'F' ? pic : url === 'T' ? solid(1, 1, [0, 0, 255, 255]) : null));
  assert.strictEqual(files['creator/wipe.txt'].toString(), '3');
  assert.strictEqual(files['creator/7/front.rgba'].length, 64 * 64 * 4);
  assert.strictEqual(files['creator/7/front.rgba'][(0 * 64 + 0) * 4 + 3], 0, 'top stays see-through');
  assert.strictEqual(files['creator/7/front.rgba'][(63 * 64 + 63) * 4], 255, 'bottom is red');
  assert.strictEqual(files['creator/7/icon.rgba'].length, 32 * 64 * 4);
  assert.strictEqual(files['creator/7/cry.wav'].toString(), 'RIFF');
  assert.strictEqual(files['creator/art/title.rgba'].length, 128 * 128 * 4);
  assert.ok(!files['creator/art/cover.rgba'] && !files['creator/art/bad$.rgba']);
  const pack = files['creator/pack.lua'].toString();
  assert.match(pack, /^return \{/);
  assert.match(pack, /\["name"\]="Blorbo The Great"/);
  assert.match(pack, /\["height"\]=5,\["weight"\]=25/);
  assert.match(pack, /\["frontY"\]=0/);
  assert.match(pack, /\["trainerNames"\]=\{\[5\]="BOB"\}/);
});

test('Lua tables, pictures and cries the way the page made them', () => {
  assert.strictEqual(toLua({ a: [1, 'x"y'], 2: true, n: null }), '{[2]=true,["a"]={1,"x\\"y"},["n"]=nil}');
  assert.deepStrictEqual([...scaleNearest(solid(1, 1, [1, 2, 3, 4]), 2, 1)], [1, 2, 3, 4, 1, 2, 3, 4]);
  // an 8-bit WAV at 60 Hz: one frame a sample, loud then quiet
  const wav = Buffer.alloc(44 + 4);
  wav.write('RIFF', 0); wav.write('WAVE', 8); wav.write('fmt ', 12); wav.writeUInt32LE(16, 16);
  wav.writeUInt32LE(60, 24); wav.writeUInt16LE(8, 34); wav.write('data', 36); wav.writeUInt32LE(4, 40);
  wav.set([255, 255, 128, 128], 44);
  const env = cryEnvelope(wav);
  assert.strictEqual(env.length, 4);
  assert.strictEqual(env[0], 255);
  assert.ok(env[3] < env[2] && env[2] < 255);
});

test('only a clean Emerald is taken', async () => {
  assert.strictEqual(await emeraldRomIn('x.gba', Buffer.from('not a rom')), null);
});

test('a plain love.js loader (Custom Emerald\'s game.js) is understood', () => {
  const js = 'var Module;\n loadPackage({"files": [{"filename": "/main.lua", "start": 0, "end": 5}, {"filename": "/src/a.lua", "start": 5, "end": 9}], "remote_package_size": 9, "package_uuid": "16D2A977-08b7-4479-bfb9-1c5898604d32"});\n\n})();\n';
  const [p] = parsePackages(js);
  assert.strictEqual(p.name, 'game.data');
  assert.strictEqual(p.uuid, '16d2a97708b74479bfb9');
  assert.strictEqual(p.size, 9);
  assert.ok(p.plain);
  assert.deepStrictEqual(p.files, [['/main.lua', 0, 5], ['/src/a.lua', 5, 9]]);
  assert.throws(() => parsePackages('loadPackage({"files": [{"filename": "/../x", "start": 0, "end": 1}], "remote_package_size": 1, "package_uuid": "16d2a977-08b7-4479-bfb9-1c5898604d32"});\n'));
});
