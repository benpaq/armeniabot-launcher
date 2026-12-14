'use strict';
// Smaller messages (netcode pack 7, 2026-11-14): the WebSocket's own compression ("permessage-deflate", RFC 7692)
// for this game's relay. Every browser offers it when it opens a WebSocket; the relay says yes, and from then on each
// message it sends is squeezed against the ones before it (a friend's next step looks a lot like their last one, so it
// shrinks to a few bytes). Nothing changes on the pages: the browser undoes it before the page sees a message.
//
// To be safe behind proxies (Discord's, Cloudflare), the relay only starts squeezing on a link once the other end has
// sent it a squeezed message itself: then it surely understands them. Until then, or with a browser or proxy that
// doesn't, everything goes as before. Messages from the page are unsqueezed here whether or not that has happened.
//
//   const header = wszip.offer(req)            // '' or the line for the 101 answer
//   link.zip = header ? new wszip.Zip(writeFrame) : null   // writeFrame(opcode, payload, rsv1)
//   link.zip.send(opcode, payload)             // in order; squeezed once the page has squeezed one
//   link.zip.unzip(payload)                    // a message that came with RSV1 set (null: bad or too big, close the link)
// (pack 8: the same file in every game relay's folder; keep the copies the same. Pack 9 adds ping times, below)
const zlib = require('zlib');

const BITS = 11;                 // the window we squeeze with: 2 KB, plenty for small messages (and little memory a link)
const MIN = 24;                  // tinier messages go as they are
const BIG = 1024;                // a game's big binary messages (pictures, saves) are watched: ones that don't shrink...
const NOGAIN = 0.92;             // ...by 8% over the first 8 go plain on that link from then on (no CPU spent for nothing)
const TAIL = Buffer.from([0x00, 0x00, 0xff, 0xff]);
const stats = { links: 0, live: 0, on: 0, raw: 0, sent: 0 };   // (links open / squeezing now / ever; bytes before and after: for net stats)

function offer(req) {
    const h = String((req && req.headers && req.headers['sec-websocket-extensions']) || '');
    // the browser's first offer of permessage-deflate (it may offer more than one, in order of liking)
    const first = h.split(',').map((s) => s.trim()).find((s) => /^permessage-deflate\b/i.test(s));
    if (!first) return '';
    // (an offer that asks us for a window or no context takeover: rare, and we don't need it; let it go plain)
    if (/server_max_window_bits|server_no_context_takeover/i.test(first)) return '';
    // the page's messages each stand alone (client_no_context_takeover), so a lost link never leaves us half a dictionary
    return `Sec-WebSocket-Extensions: permessage-deflate; client_no_context_takeover; server_max_window_bits=${BITS}\r\n`;
}

class Zip {
    constructor(write, maxIn) {
        this.write = write; this.maxIn = maxIn || 1024 * 1024;
        this.on = false; this.q = []; this.qBytes = 0; this.busy = false; this.d = null; this.out = []; this.dead = false;
        this.big = { n: 0, raw: 0, sent: 0, plain: false };
        stats.links += 1;
    }
    // bytes still waiting to be squeezed (counted with the socket's own backlog for "backed up")
    get waiting() { return this.qBytes; }
    send(opcode, payload) {
        if (this.dead) return;
        if (!this.on && !this.q.length) { this.write(opcode, payload, false); return; }
        this.q.push([opcode, payload]); this.qBytes += payload.length;
        this.next();
    }
    next() {
        while (!this.busy && this.q.length && !this.dead) {
            const job = this.q[0], [opcode, payload] = job;
            const big = opcode === 0x2 && payload.length >= BIG;
            if (!this.on || this.broken || payload.length < MIN || (big && this.big.plain)) { this.q.shift(); this.qBytes -= payload.length; this.write(opcode, payload, false); continue; }
            if (!this.d) {
                this.d = zlib.createDeflateRaw({ windowBits: BITS, memLevel: 6, level: 6 });
                this.d.on('data', (c) => this.out.push(c));
                // (never expected: plain from then on, starting with the message it choked on)
                this.d.on('error', () => { this.broken = true; this.d = null; this.busy = false; this.out = []; setImmediate(() => this.next()); });
            }
            this.busy = true;
            const d = this.d;
            d.write(payload);
            d.flush(zlib.constants.Z_SYNC_FLUSH, () => {
                if (this.dead || d !== this.d || this.q[0] !== job) return;
                let z = this.out.length === 1 ? this.out[0] : Buffer.concat(this.out); this.out = [];
                if (z.length >= 4 && z.subarray(z.length - 4).equals(TAIL)) z = z.subarray(0, z.length - 4);
                this.q.shift(); this.qBytes -= payload.length; this.busy = false;
                stats.raw += payload.length; stats.sent += z.length;
                if (big && this.big.n < 8) {
                    const b = this.big; b.n += 1; b.raw += payload.length; b.sent += z.length;
                    if (b.n === 8 && b.sent > b.raw * NOGAIN) b.plain = true;
                }
                this.write(opcode, z, true);
                this.next();
            });
        }
    }
    // a message from the page that came squeezed: it can take squeezed ones too, so from now on it gets them
    unzip(payload) {
        if (!this.on) { this.on = true; stats.on += 1; stats.live += 1; }
        const max = typeof this.maxIn === 'function' ? this.maxIn() : this.maxIn;
        try { return zlib.inflateRawSync(Buffer.concat([payload, TAIL]), { maxOutputLength: max, finishFlush: zlib.constants.Z_SYNC_FLUSH }); } catch { return null; }
    }
    close() {
        if (this.dead) return;
        this.dead = true; this.q = []; this.qBytes = 0;
        if (this.d) { try { this.d.close(); } catch { /* gone */ } this.d = null; }
        stats.links -= 1; if (this.on) stats.live -= 1;
    }
}

// ---- ping times (netcode pack 9) ----
// Each relay pings its links every 5 s with the time in the ping; the browser answers with the same bytes, so the
// answer says how long the round trip took. Net stats shows each game's ping times from these.
const pings = new Map();   // link -> { ms, at }
function stamp() { const b = Buffer.alloc(8); b.writeDoubleBE(Date.now(), 0); return b; }
function pong(link, payload) {
    if (!payload || payload.length !== 8) return;
    const ms = Date.now() - payload.readDoubleBE(0);
    if (ms >= 0 && ms < 60000) pings.set(link, { ms, at: Date.now() });
}
function gone(link) { pings.delete(link); }
// the latest ping time of each link heard from in the last 30 s, in ms
function pingTimes() { const now = Date.now(); const out = []; for (const p of pings.values()) if (now - p.at < 30000) out.push(Math.round(p.ms)); return out; }

// a link's latest ping time (a relink link: its connection's), or null if none in the last 30 s
function pingOf(link) {
    const p = link && (pings.get(link) || (link.raw && pings.get(link.raw)));
    return p && Date.now() - p.at < 30000 ? p.ms : null;
}
// (pack 10) the input delay of a frame-locked game, from its players' pings: enough frames for the slowest round
// trip plus 40 ms to spare, between lo and hi frames. Not every ping known yet: dflt, as before.
function autoDelay(links, frameMs, lo, hi, dflt) {
    const t = links.map(pingOf);
    if (!t.length || t.some((x) => x === null)) return dflt;
    return Math.max(lo, Math.min(hi, Math.ceil((Math.max(...t) + 40) / frameMs)));
}

module.exports = { offer, Zip, stats, BITS, stamp, pong, gone, pingTimes, pingOf, autoDelay };
