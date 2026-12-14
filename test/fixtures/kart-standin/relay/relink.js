// Relink (netcode fixes 3, 2026-11-14): a game link that survives a Wi-Fi blip.
//
// A page that opens its WebSocket with ?relink=1 (relink-ws.js in the page) gets a link that, when its connection
// drops, is held here for HOLD_MS instead of closing. The game code on both sides never sees the drop: what the bot
// sends meanwhile waits, and when the page is back on a new connection (it asks with its token and how many messages
// it has had) everything it missed is sent again, in order, once. The page does the same the other way. Past
// HOLD_MS, or when either side closes on purpose, the link closes as before and the game does what it always did.
//
// Wire (text frames, never passed to the game; every other message is counted):
//   bot -> page  {"t":"~rt","k":token}        the token, once, first thing on a new link
//   page -> bot  {"t":"~rs","k":token,"n":N}  first thing on a new connection: resume, I have had N of your messages
//   bot -> page  {"t":"~rr","n":M}            resumed: I have had M of yours (send the rest again)
//   bot -> page  {"t":"~rx"}                  can't resume (too late): the link is closed, start over as before
//   both ways    {"t":"~ra","n":N}            I have had N of yours (once a second while messages come in)
//   both ways    {"t":"~rq"}                  closing on purpose (the page is going away, or the bot closed it): no holding
//   bot -> page  {"t":"~rp","ms":N}           (netcode pack 13) your ping, every 5 s, for the page's ping badge
// Pages without ?relink=1 get the plain link, exactly as before.
const crypto = require('crypto');
const wszip = require('./wszip');   // (pack 13: the link's ping, for the page's ping badge)

const HOLD_MS = 12000;               // a dropped link waits this long for its page to come back
const RING_MAX = 8 * 1024 * 1024;    // messages the page hasn't said it has, at most (past it, a drop can't resume)
const ACK_MS = 1000;
const held = new Map();              // token -> Relink
const stats = { links: 0, drops: 0, resumed: 0, expired: 0, refused: 0, replayed: 0 };

const AWAY_SOCKET = { writableLength: 1e9 };
// (while away, code that skips slow links skips this one)
const rawText = (raw, obj) => (raw.sendText ? raw.sendText(obj) : raw.send(obj));   // (PokéRogue's plain links call it send)

class Relink {
    constructor(raw, tag) {
        this.tag = tag; this.raw = null; this.open = true; this.onMessage = null; this.onClose = null;
        this.token = crypto.randomBytes(12).toString('base64url');
        this.sent = 0; this.ring = []; this.ringBytes = 0; this.lost = 0;   // to the page (lost: numbers no longer in the ring)
        this.got = 0; this.acked = 0;                                        // from the page
        this.fresh = true; this.dead = false; this.awayTimer = null; this.maxv = undefined;
        held.set(this.token, this);
        stats.links++;
        this.attach(raw);
        rawText(raw, { t: '~rt', k: this.token });
        this.acker = setInterval(() => this.ack(), ACK_MS);
    }
    get socket() { return this.raw ? this.raw.socket : AWAY_SOCKET; }
    get max() { return this.maxv; }
    set max(v) { this.maxv = v; if (this.raw) this.raw.max = v; }
    get away() { return !this.raw; }
    attach(raw) {
        this.raw = raw;
        if (this.maxv !== undefined) raw.max = this.maxv;
        raw.onMessage = (p, text) => this.fromPage(raw, p, text);
        raw.onClose = () => this.dropped(raw);
    }
    // ---- to the page ----
    keep(op, data, size) {
        this.sent++;
        this.ring.push({ n: this.sent, op, data, size });
        this.ringBytes += size;
        while (this.ringBytes > RING_MAX && this.ring.length) { const e = this.ring.shift(); this.ringBytes -= e.size; this.lost = e.n; }
    }
    sendText(obj) {
        if (!this.open) return;
        const s = JSON.stringify(obj);
        this.keep(1, obj, s.length);
        if (this.raw) rawText(this.raw, obj);
    }
    send(obj) { this.sendText(obj); }   // (PokéRogue's links call it send)
    sendBinary(buf) {
        if (!this.open) return;
        this.keep(2, buf, buf.length);
        if (this.raw) this.raw.sendBinary(buf);
    }
    ack() {
        if (this.raw && this.got !== this.acked) { this.acked = this.got; rawText(this.raw, { t: '~ra', n: this.got }); }
        // (pack 13) every 5 s, the page's own ping (a page from before ignores it: every ~r message it doesn't know)
        if (this.raw && (this.ticks = (this.ticks || 0) + 1) % 5 === 0) { const ms = wszip.pingOf(this.raw); if (ms !== null) rawText(this.raw, { t: '~rp', ms: Math.round(ms) }); }
    }
    // ---- from the page ----
    fromPage(raw, p, text) {
        if (raw !== this.raw) return;
        if (text !== false && p.length < 200 && p[0] === 0x7b && p.toString('latin1', 0, 8) === '{"t":"~r') {
            let m = null; try { m = JSON.parse(p.toString('utf8')); } catch { /* bad */ }
            if (!m) return;
            if (m.t === '~ra') this.trim(Number(m.n) || 0);
            else if (m.t === '~rq') this.close();
            else if (m.t === '~rs' && this.fresh) this.resumeInto(m);
            return;
        }
        this.fresh = false;
        this.got++;
        if (this.onMessage) this.onMessage(p, text);
    }
    trim(n) {
        while (this.ring.length && this.ring[0].n <= n) { const e = this.ring.shift(); this.ringBytes -= e.size; }
    }
    // a new connection that says it is an older link coming back: hand the connection to that link
    resumeInto(m) {
        const old = held.get(String(m.k || ''));
        const raw = this.raw;
        // this link was only ever a way in: it goes away without a word to the game
        this.dead = true; this.open = false; held.delete(this.token); clearInterval(this.acker); this.raw = null;
        const n = Number(m.n);
        if (!old || old === this || !old.open || !Number.isInteger(n) || n < old.lost || n > old.sent) {
            stats.refused++;
            raw.onClose = null; rawText(raw, { t: '~rx' }); raw.close();
            return;
        }
        if (old.raw) { const was = old.raw; was.onClose = null; was.onMessage = null; was.close(); }   // (the old connection hadn't noticed it was gone)
        clearTimeout(old.awayTimer); old.awayTimer = null;
        old.attach(raw);
        old.trim(n);
        rawText(raw, { t: '~rr', n: old.got });
        for (const e of old.ring) { if (e.op === 1) rawText(raw, e.data); else raw.sendBinary(e.data); stats.replayed++; }
        stats.resumed++;
        console.log(`[${old.tag}] a link came back after a drop (${old.ring.length} messages sent again)`);
    }
    dropped(raw) {
        if (raw !== this.raw || !this.open) return;
        this.raw = null;
        stats.drops++;
        this.awayTimer = setTimeout(() => { stats.expired++; this.finish(); }, HOLD_MS);
    }
    // ---- closing ----
    close(reason) {
        if (!this.open || this.dead) return;
        const raw = this.raw;
        this.raw = null;
        if (raw) { raw.onClose = null; rawText(raw, { t: '~rq' }); raw.close(reason); }   // (~rq first: the page won't try to come back)
        this.finish();
    }
    finish() {
        if (!this.open) return;
        this.open = false;
        clearTimeout(this.awayTimer); clearInterval(this.acker);
        held.delete(this.token);
        this.ring = []; this.ringBytes = 0;
        if (this.onClose) this.onClose();
    }
}

// the relay calls this on every new link: pages that asked for it get a Relink, others the plain link
function wrap(raw, req, tag) {
    if (!raw) return raw;
    let want = false;
    try { want = new URL(req.url, 'http://x').searchParams.get('relink') === '1'; } catch { /* bad url */ }
    return want ? new Relink(raw, tag) : raw;
}

module.exports = { wrap, stats, HOLD_MS, _held: held, _Relink: Relink };
