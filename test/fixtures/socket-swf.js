'use strict';
// A tiny Flash movie (AS2 / AVM1 bytecode, written here by hand) for the real-Ruffle test (test/waddle-ruffle.test.js):
// it opens an XMLSocket to 127.0.0.1:<flashvar port>, says <hello-from-ruffle/> once connected, and answers whatever
// comes back with "echo:" + it. That is how Club Penguin talks to its server, so it checks ruffle.exe, the app's
// stand-in server (the movie comes from it) and its sockets end to end.
const str = s => Buffer.concat([Buffer.from(s, 'utf8'), Buffer.from([0])]);
const u16 = n => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const act = (code, body) => (body ? Buffer.concat([Buffer.from([code]), u16(body.length), body]) : Buffer.from([code]));
const push = (...vals) => act(0x96, Buffer.concat(vals.map(v => (typeof v === 'string' ? Buffer.concat([Buffer.from([0]), str(v)]) : Buffer.concat([Buffer.from([7]), u32(v)])))));
const A = { GetVariable: 0x1c, SetVariable: 0x1d, SetMember: 0x4f, NewObject: 0x40, CallMethod: 0x52, Pop: 0x17, Add2: 0x47, ToNumber: 0x4a, Stop: 0x07 };
const op = name => act(A[name]);
const fn = (params, body) => Buffer.concat([act(0x9b, Buffer.concat([str(''), u16(params.length), ...params.map(str), u16(body.length)])), body]);
// s.send(<what>), what = code that leaves one value on the stack
const send = what => Buffer.concat([what, push(1, 's'), op('GetVariable'), push('send'), op('CallMethod'), op('Pop')]);

function socketSwf() {
  const code = Buffer.concat([
    push('s', 0, 'XMLSocket'), op('NewObject'), op('SetVariable'),
    push('s'), op('GetVariable'), push('onConnect'),
    fn(['ok'], send(push('<hello-from-ruffle/>'))), op('SetMember'),
    push('s'), op('GetVariable'), push('onData'),
    fn(['d'], send(Buffer.concat([push('echo:', 'd'), op('GetVariable'), op('Add2')]))), op('SetMember'),
    push('port'), op('GetVariable'), op('ToNumber'), push('127.0.0.1', 2, 's'), op('GetVariable'), push('connect'), op('CallMethod'), op('Pop'),
    op('Stop'), Buffer.from([0])
  ]);
  const tag = (type, body) => (body.length < 0x3f
    ? Buffer.concat([u16((type << 6) | body.length), body])
    : Buffer.concat([u16((type << 6) | 0x3f), u32(body.length), body]));
  // stage 400 x 300 twips*20 (RECT: nbits 15)
  const rect = Buffer.from([0x78, 0x00, 0x03, 0xe8, 0x00, 0x00, 0x0b, 0xb8, 0x00]);
  const body = Buffer.concat([rect, Buffer.from([0, 24]), u16(1),
    tag(69, u32(1)),                                  // FileAttributes: network
    tag(9, Buffer.from([0x1f, 0x6f, 0xb8])),          // the island's blue
    tag(12, code), tag(1, Buffer.alloc(0)), tag(0, Buffer.alloc(0))]);
  return Buffer.concat([Buffer.from('FWS'), Buffer.from([8]), u32(8 + body.length), body]);
}
module.exports = { socketSwf };
