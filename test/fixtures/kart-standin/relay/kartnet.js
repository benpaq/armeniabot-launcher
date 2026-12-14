// Mario Kart online: the room service (POST /kart/room) and the race input relay
// (WebSocket /kart/net). No game data passes through here: rooms are names, seats and
// choices, and a race is two bytes of controller input per player per frame.
//
// How a race runs: every player's game sends its input for a frame (a few frames ahead,
// the "input delay") with a checksum of its game state. When the bot has every player's
// input for that frame it sends the whole set back to everyone, and every game plays the
// frame with the same inputs. If the checksums ever differ, the games have drifted apart
// and the race stops (the game itself does the same).
//
// .env: ARMENIAMON_KART_DELAY  frames of input delay, 1..12 (default 4, about 67 ms):
//       more hides more lag but makes the controls feel later. Leave it out to let the bot pick it from the
//       racers' pings (from the second race in a room on, netcode fixes 18)
const crypto = require('crypto');
const wszip = require('./wszip');   // (netcode pack 8: the WebSocket's own compression)
const relink = require('./relink');   // (netcode fixes 3, 2026-11-14: a link that survives a Wi-Fi blip)
const { Rooms, RoomError } = require('./kartrooms');

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const JOIN_WAIT_MS = 120000;     // everyone's game must reach the race within this
const STALL_END_MS = 60000;      // (netcode fixes 17) a race where one player's input stopped for this long goes back to the room
const rooms = new Rooms();
// custom tracks (kartcustom.js): the course each one is raced on
Rooms.customCourse = (id) => { try { const t = require('./kartcustom').find(id); return t ? t.course : null; } catch { return null; } };
const games = new Map();         // launch id -> game (see gameFor)
const userTokens = new Map();    // Discord user id -> their room session token

function inputDelay() {
    const n = parseInt(process.env.ARMENIAMON_KART_DELAY || '4', 10);
    return Number.isInteger(n) && n >= 1 && n <= 12 ? n : 4;
}
// (netcode fixes 18, 2026-11-14) Auto input delay: no ARMENIAMON_KART_DELAY in .env, and every racer's ping is
// known from an earlier race (the room's lobby has no live link to measure): enough frames for the slowest round
// trip plus 40 ms, 3 to 10. Otherwise 4, as before. Picked once per race and kept, so every player's game and the
// bot always agree on it (a different delay on two games would stop the race at its first tick).
const seatPing = new Map();      // room member token -> { ms, at } (their last race's ping)
const launchDelay = new WeakMap();   // room.launch -> the race's delay
function raceDelay(room) {
    const launch = room && room.launch;
    if (!launch) return inputDelay();
    if (launchDelay.has(launch)) return launchDelay.get(launch);
    let d = inputDelay();
    if (!process.env.ARMENIAMON_KART_DELAY) {
        const bySeat = new Map([...room.members.entries()].map(([t, m]) => [m.seat, t]));
        const t = launch.roster.map((r) => { const p = seatPing.get(bySeat.get(r.seat)); return p && Date.now() - p.at < 3600000 ? p.ms : null; });
        if (t.length && !t.some((x) => x === null)) d = Math.max(3, Math.min(10, Math.ceil((Math.max(...t) + 40) / (1000 / 60))));
        console.log(`[kart] room ${room.code}: input delay ${d} (${t.every((x) => x !== null) ? 'pings ' + t.join('/') + ' ms' : 'not every ping known yet'})`);
    }
    launchDelay.set(launch, d);
    return d;
}
// (Kart rollback, 2026-11-14) Races use rollback: each game plays its own presses at once and quietly
// corrects the frames when the others' arrive (the game's own prediction, in the browser build from the
// rollback kit on). A game from an older kit ignores it and races in lockstep as before.
// .env ARMENIAMON_KART_ROLLBACK=0 turns it off (lockstep for everyone).
function rollbackOn() { return process.env.ARMENIAMON_KART_ROLLBACK !== '0'; }
rooms.onConnection = (room, token, connection) => { connection.input_delay = raceDelay(room); if (rollbackOn()) connection.rollback = true; };
// achievements (kartach.js, library v3): race results and who started each race
try {
    const ach = require('./kartach');
    rooms.onResults = (room, launch, ranking) => ach.results(room, launch, ranking);
    rooms.onStarted = (room, who) => ach.started(room, who);
    ach.catchUp();
} catch (e) { console.error('[kart] achievements:', e.message); }
rooms.onEventEnd = (room) => { if (room.launch) endGame(room.launch.id, null); };
rooms.onRemove = (room) => { if (room.launch) endGame(room.launch.id, 'The host closed the room.'); };

// ---- POST /kart/room -------------------------------------------------------------------
// Names: the lobby shows each player's Discord name (ASCII only: the menu font has no other
// letters) with their profile picture; the tags over the karts in a race use the game's
// own up-to-7 letters, made from the same name.
const activityRooms = new Map();   // Discord Activity instance -> room code
function shownName(user) {
    const clean = (v) => String(v || '').replace(/[^\x20-\x7e]/g, '').replace(/\s+/g, ' ').trim().slice(0, 16).trim();
    return clean(user && user.name) || 'Player';
}
function tagFor(user) {
    return shownName(user).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 7) || 'P';
}
function stamp(result, user) {
    const code = rooms.tokens.get(result.token), room = code && rooms.rooms.get(code);
    const m = room && room.members.get(result.token);
    if (!m) return result;
    m.display = shownName(user); m.discord = user.id;
    room.revision += 1;
    return { ...result, room: Rooms.snapshot(room, result.token) };
}
// op "activity": everyone who opens Mario Kart lands in the same room's lobby (there is only
// ever one room: Discord's Activity instance is only logged, so friends who started the
// Activity separately still meet). The first one in makes it.
const ONE_ROOM = 'all';
// The page lobby (kart/web lobby.js) has its own one room: its players pick everything in
// the page and the game starts straight in the race.
const PAGE_ROOM = 'page';
// Who is on their way: the page says "arriving" as soon as its player opens Mario Kart in the
// library (and again each minute until the game is in the room), "gone" if they close it
// first, so the lobby can show "X IS JOINING..." / "X LEFT" before they are in the room.
const arriving = new Map();   // Discord id -> { name, discord, at }
function arrivingList(user, room) {
    const now = Date.now(), inRoom = new Set([...room.members.values()].map((m) => m.discord).filter(Boolean));
    const list = [];
    for (const [id, a] of arriving) {
        if (now - a.at > 180000) { arriving.delete(id); continue; }
        if ((user && id === user.id) || inRoom.has(id)) continue;
        list.push({ name: a.name, discord: a.discord });
    }
    return list.slice(0, 8);
}
function activityRoom(data, user, instance) {
    const compatibility = String(data.compatibility || '');
    const page = data.page === true, key = page ? PAGE_ROOM : ONE_ROOM;
    const code = activityRooms.get(key), room = code && rooms.rooms.get(code);
    const tag = tagFor(user), who = `${shownName(user)} (Activity ${instance || 'none'}, build ${compatibility.slice(0, 12) || '?'})`;
    if (room) {
        if (room.state !== 'forming') {
            // the page lobby shows who is racing and joins once the race is over
            if (page) return { waiting: true, room: Rooms.snapshot(room, null) };
            console.log(`[kart] ${who} waits: room ${code} is racing`); throw new RoomError('activity-racing');
        }
        if (room.compatibility !== compatibility) console.log(`[kart] ${who} has a different build from room ${code} (${String(room.compatibility).slice(0, 12)})`);
        const joined = rooms.request({ op: 'join', code, name: tag, initials: tag, compatibility });
        console.log(`[kart] ${who} joined room ${code}`);
        return joined;
    }
    const lobby = (shownName(user) + "'s room").slice(0, 24);
    const made = rooms.request({ op: 'create', name: tag, initials: tag, compatibility, lobby_name: lobby,
        mode: 'grand-prix', layout: 'mixed', flow: 'garage', page,
        rules: page ? { engine: '150cc', cup: 'mushroom', course: 36, single: true } : undefined });
    activityRooms.set(key, made.room.code);
    console.log(`[kart] ${who} made room ${made.room.code}`);
    return made;
}
// Someone who closes the Activity without pressing B never says goodbye: while the room is
// forming, a member whose game has not asked about the room for a minute is let go (the
// lobby asks twice a second; a page reload into or out of a race takes a few seconds).
const seen = new Map();   // token -> last time that game asked
function letGoQuiet() { letGoQuietIn(ONE_ROOM); letGoQuietIn(PAGE_ROOM); }
function letGoQuietIn(key) {
    const code = activityRooms.get(key), room = code && rooms.rooms.get(code);
    if (!room || room.state !== 'forming') return;
    const now = Date.now();
    for (const token of [...room.members.keys()]) {
        if (!seen.has(token)) { seen.set(token, now); continue; }
        if (now - seen.get(token) < 60000) continue;
        const m = room.members.get(token);
        console.log(`[kart] ${(m && m.display) || 'a player'} left room ${code} without saying (game closed?)`);
        seen.delete(token);
        try { rooms.request({ op: 'leave', token }); } catch { /* gone */ }
    }
}
rooms.onRemove = ((before) => (room) => {
    for (const t of room.members.keys()) seen.delete(t);
    for (const [k, v] of activityRooms) if (v === room.code) activityRooms.delete(k);
    before(room);
})(rooms.onRemove);

function handleRoom(req, res, user, instance) {
    const reply = (status, body) => {
        res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(body));
    };
    const chunks = []; let size = 0, over = false;
    req.on('data', (c) => { size += c.length; if (size > 4096) over = true; else chunks.push(c); });
    req.on('end', () => {
        let data;
        try {
            if (over || !size) return reply(400, { error: 'invalid-size' });
            data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            if (data && data.op === 'arriving') {
                if (user) arriving.set(user.id, { name: shownName(user), discord: String(user.id), at: Date.now() });
                return reply(200, { ok: true });
            }
            // closed Mario Kart again before getting to the room: no longer on the way
            if (data && data.op === 'gone') {
                if (user) arriving.delete(user.id);
                return reply(200, { ok: true });
            }
            if (data && typeof data.token === 'string') seen.set(data.token, Date.now());
            letGoQuiet();
            // the CUSTOM course list (SINGLE RACE)
            if (data && data.op === 'tracks') return reply(200, { tracks: require('./kartcustom').list() });
            if (data && data.op === 'browse') return reply(200, rooms.browse(String(data.compatibility || '')));
            // in a room made from Discord, your kart tag is your Discord name
            if (user && data && (data.op === 'create' || data.op === 'join')) { data.initials = tagFor(user); data.name = data.initials; }
            let result = data && data.op === 'activity' ? activityRoom(data, user, instance) : rooms.request(data);
            if (result.token && user && (data.op === 'create' || data.op === 'join' || data.op === 'activity')) result = stamp(result, user);
            // one room at a time for each person: joining or making a room leaves the last one
            if (result.token) seen.set(result.token, Date.now());
            if (result.token && user) {
                const old = userTokens.get(user.id);
                if (old && old !== result.token) { try { rooms.request({ op: 'leave', token: old }); } catch { /* gone */ } }
                userTokens.set(user.id, result.token);
            }
            if (result.token && user && data.op === 'activity') arriving.delete(user.id);
            // everyone in the shared room hears who is on their way
            for (const shared of [activityRooms.get(ONE_ROOM), activityRooms.get(PAGE_ROOM)])
                if (result.room && shared && result.room.code === shared && rooms.rooms.get(shared))
                    result = { ...result, arriving: arrivingList(user, rooms.rooms.get(shared)) };
            reply(200, result);
        } catch (e) {
            if (e instanceof RoomError) return reply(400, { error: e.message });
            if (e instanceof SyntaxError) return reply(400, { error: 'invalid-request' });
            console.error('[kart] room:', e);
            reply(500, { error: 'service-unavailable' });
        }
    });
}

// ---- WebSocket (binary frames; the page's link to the relay) -----------------------------
// (pack 8: rsv1 marks a message squeezed by the WebSocket's own compression, wszip.js)
function frame(socket, opcode, payload, rsv1) {
    const len = payload.length;
    let head;
    if (len < 126) { head = Buffer.alloc(2); head[1] = len; }
    else if (len < 65536) { head = Buffer.alloc(4); head[1] = 126; head.writeUInt16BE(len, 2); }
    else return;
    head[0] = 0x80 | (rsv1 ? 0x40 : 0) | opcode;
    try { socket.write(Buffer.concat([head, payload])); } catch { /* gone */ }
}
class Link {
    constructor(socket, zip) {
        this.socket = socket; this.open = true; this.buf = Buffer.alloc(0); this.onMessage = null; this.onClose = null;
        // (pack 8: the browser and the bot agreed on compression; it starts once the page has squeezed a message)
        this.zip = zip ? new wszip.Zip((op, p, r) => frame(socket, op, p, r), 4096) : null;
        socket.setNoDelay(true);
        socket.on('data', (d) => this.data(d));
        for (const ev of ['close', 'end', 'error']) socket.on(ev, () => this.closed());
        // (netcode fix 2026-11-14: a link that has sent nothing for 75 s, not even the pong a browser
        // answers each ping with, is gone: close it, so friends stop seeing a ghost)
        this.heardAt = Date.now();
        this.pinger = setInterval(() => {
            // (only once a pong has come back on this link: if something between us and the page ate pongs,
            // a quiet page in a menu would look silent, so then the link is left alone as before)
            if (this.pongs && Date.now() - this.heardAt > 75000) { console.log('[net] closing a link that went silent'); return this.close(); }
            frame(this.socket, 0x9, wszip.stamp());   // (pack 9: the time goes in the ping, the answer brings it back)
        }, 5000);   // (pack 9: every 5 s, for ping times; was 20 s)
        setTimeout(() => { if (this.open) frame(this.socket, 0x9, wszip.stamp()); }, 300);   // (and one right away)
    }
    sendText(obj) { if (this.open) this.out(0x1, Buffer.from(JSON.stringify(obj))); }
    out(op, payload) { if (this.zip) this.zip.send(op, payload); else frame(this.socket, op, payload); }
    sendBinary(buf) { if (this.open) this.out(0x2, buf); }
    close(reason) {
        if (!this.open) return;
        if (reason) frame(this.socket, 0x1, Buffer.from(JSON.stringify({ t: 'error', message: reason })));   // (plain, ahead of anything still being squeezed)
        const p = Buffer.alloc(2); p.writeUInt16BE(1000, 0); frame(this.socket, 0x8, p);
        try { this.socket.end(); } catch { /* gone */ }
        this.closed();
    }
    closed() {
        if (!this.open) return;
        this.open = false; clearInterval(this.pinger); wszip.gone(this);
        if (this.zip) this.zip.close();
        try { this.socket.destroy(); } catch { /* gone */ }
        if (this.onClose) this.onClose();
    }
    data(d) {
        this.heardAt = Date.now();
        this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
        for (;;) {
            const b = this.buf;
            if (b.length < 2) return;
            const opcode = b[0] & 0x0f, masked = (b[1] & 0x80) !== 0, rsv1 = (b[0] & 0x40) !== 0;
            let len = b[1] & 0x7f, off = 2;
            if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); off = 4; }
            else if (len === 127) return this.close();
            if (!masked || len > 4096 || !(b[0] & 0x80)) return this.close();   // small, whole, masked frames only
            if (b.length < off + 4 + len) return;
            const mask = b.subarray(off, off + 4);
            const payload = Buffer.from(b.subarray(off + 4, off + 4 + len));
            for (let i = 0; i < len; i++) payload[i] ^= mask[i & 3];
            this.buf = b.subarray(off + 4 + len);
            if (opcode === 0x8) return this.close();
            if (opcode === 0x9) { frame(this.socket, 0xA, payload); continue; }
            if (opcode === 0xA) { this.pongs = true; wszip.pong(this, payload); continue; }   // (a pong: pings get through, so silence can be trusted)
            let msg = payload;   // (pack 8: a squeezed message from the page)
            if (rsv1 && (opcode === 0x1 || opcode === 0x2)) { if (!this.zip) return this.close(); msg = this.zip.unzip(msg); if (!msg) return this.close(); }
            if ((opcode === 0x1 || opcode === 0x2) && this.onMessage) {
                try { this.onMessage(msg, opcode === 0x1); } catch (e) { console.error('[kart] relay:', e.message); this.close('Relay error.'); return; }
            }
        }
    }
}
function accept(req, socket, head) {
    const key = req.headers['sec-websocket-key'];
    if (String(req.headers.upgrade || '').toLowerCase() !== 'websocket' || !key) { socket.destroy(); return null; }
    const ok = crypto.createHash('sha1').update(key + GUID).digest('base64');
    const zip = wszip.offer(req);
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${ok}\r\n${zip}\r\n`);
    const link = new Link(socket, !!zip);
    if (head && head.length) link.data(head);
    return link;
}

// ---- the relay -----------------------------------------------------------------------------
// Client -> bot: text {"t":"join","id":<launch id>,"slot":n,"admission":<hex>,"rb":0|1}, then binary
//   inputs [1][tick u32][state checksum 8 bytes][2 input bytes] for ticks delay+1, delay+2, ...
// Bot -> client: text {"t":"start","players":n,"slot":n,"delay":n}; binary bundles
//   [2][tick u32][checksum 8][32 bytes: 2 per slot]; text {"t":"error","message":...}.
function findLaunch(id) {
    for (const room of rooms.rooms.values()) if (room.state === 'running' && room.launch && room.launch.id === id) return room;
    return null;
}
function endGame(id, reason) {
    console.log("[test] endGame", id.slice(0, 6), reason);
    const game = games.get(id);
    if (!game) return;
    games.delete(id);
    clearTimeout(game.timer);
    for (const link of game.links.values()) link.close(reason || undefined);
}
function join(link, msg) {
    const id = String(msg.id || ''), slot = msg.slot, admission = String(msg.admission || '');
    const room = /^[0-9a-f]{32}$/.test(id) ? findLaunch(id) : null;
    if (!room) return link.close('That race is over or was never started.');
    const roster = room.launch.roster;
    if (!Number.isInteger(slot) || slot < 0 || slot >= roster.length) return link.close('Invalid seat.');
    const seatToken = [...room.members.entries()].find(([, m]) => m.seat === roster[slot].seat);
    const expected = Buffer.from(seatToken ? room.admissions[seatToken[0]] || '' : '');
    const given = Buffer.from(/^[0-9a-f]{32}$/.test(admission) ? admission : '');
    if (expected.length !== 32 || given.length !== 32 || !crypto.timingSafeEqual(expected, given)) {
        return link.close('Room admission rejected.');
    }
    let game = games.get(id);
    if (!game) {
        game = { id, players: roster.length, delay: raceDelay(room), links: new Map(), started: false, next: [], pending: new Map(), timer: null };
        game.timer = setTimeout(() => {
            const late = findLaunch(id);
            endGame(id, 'Not everyone reached the race in time.');
            // the page lobby's room goes back to picking (the in-game room did this from the host's game)
            if (late && late.page && rooms.leaveRunning(late)) console.log(`[kart] room ${late.code}: not everyone reached the race, back to the lobby`);
        }, JOIN_WAIT_MS);
        games.set(id, game);
    }
    if (game.started || game.links.has(slot)) return link.close('That seat is already in the race.');
    // (Kart rollback) every game in a race must agree on rollback, or their inputs never line up
    const rb = msg.rb === 1;
    if (game.links.size === 0) game.rb = rb;
    else if (game.rb !== rb) {
        console.log(`[kart] race ${id.slice(0, 6)}: one game has rollback and another not (an old page): stopped`);
        link.close('Someone in this race has an old copy of Mario Kart open. Everyone: close Mario Kart and open it again.');
        return endGame(id, 'Someone in this race has an old copy of Mario Kart open. Everyone: close Mario Kart and open it again.');
    }
    game.links.set(slot, link);
    link.game = game; link.slot = slot; link.token = seatToken[0];
    if (game.links.size === game.players) {
        game.started = true; clearTimeout(game.timer);
        for (let s = 0; s < game.players; s++) game.next[s] = game.delay + 1;
        game.lastOut = Date.now();
        for (const [s, l] of game.links) l.sendText({ t: 'start', players: game.players, slot: s, delay: game.delay });
        console.log(`[kart] race ${id.slice(0, 6)}: ${game.players} players, input delay ${game.delay}, ${game.rb ? 'rollback' : 'lockstep'}`);
    }
}
function input(link, buf) {
    const game = link.game;
    if (!game || !game.started || games.get(game.id) !== game) return;
    if (buf.length !== 15 || buf[0] !== 1) return endGame(game.id, 'Invalid input packet.');
    const tick = buf.readUInt32BE(1), hash = buf.subarray(5, 13).toString('hex');
    if (tick !== game.next[link.slot]) return endGame(game.id, 'Out of order input.');
    game.next[link.slot] = tick + 1;
    let p = game.pending.get(tick);
    if (!p) { p = { count: 0, hash, inputs: Buffer.alloc(32) }; game.pending.set(tick, p); }
    if (p.hash !== hash) return endGame(game.id, 'The games drifted apart (state checksum mismatch).');
    p.inputs[link.slot * 2] = buf[13]; p.inputs[link.slot * 2 + 1] = buf[14];
    if (++p.count < game.players) return;
    game.pending.delete(tick);
    const out = Buffer.alloc(45);
    out[0] = 2; out.writeUInt32BE(tick, 1); Buffer.from(hash, 'hex').copy(out, 5); p.inputs.copy(out, 13);
    for (const l of game.links.values()) l.sendBinary(out);
    game.lastOut = Date.now();
    if (game.pending.size > 600) endGame(game.id, 'A player stopped sending input.');
}
// (netcode fixes 17, 2026-11-14) Kart DD's race needs every player's input for every tick, so a frozen tab
// (its socket still open) used to hold the race forever. It still waits for them (a short freeze picks up where
// it left off), but after a minute everyone goes back to the room instead of staring at a stopped race.
setInterval(() => {
    const now = Date.now();
    for (const game of [...games.values()]) {
        for (const l of game.links.values()) { const ms = wszip.pingOf(l); if (ms !== null && l.token) seatPing.set(l.token, { ms, at: now }); }
        if (!game.started || now - (game.lastOut || now) < STALL_END_MS) continue;
        const behind = game.next.indexOf(Math.min(...game.next));
        console.log(`[kart] race ${game.id.slice(0, 6)}: seat ${behind + 1} sent nothing for a minute, back to the room`);
        endGame(game.id, 'A player stopped sending input.');
        const room = findLaunch(game.id);
        if (room && rooms.leaveRunning(room)) console.log(`[kart] room ${room.code}: back to the room after a stalled race`);
    }
    if (seatPing.size > 500) for (const [k, v] of seatPing) if (now - v.at > 3600000) seatPing.delete(k);
}, 2000).unref();

function upgrade(req, socket, head) {
    const link = relink.wrap(accept(req, socket, head), req, 'kart');   // (netcode fixes 3: survives a Wi-Fi blip)
    if (!link) return;
    const hello = setTimeout(() => { if (!link.game) link.close('No join message.'); }, 15000);
    link.onMessage = (payload, text) => {
        if (text) {
            if (link.game) return;
            let msg = null;
            try { msg = JSON.parse(payload.toString('utf8')); } catch { /* bad */ }
            if (!msg || msg.t !== 'join') return link.close('Expected a join message.');
            clearTimeout(hello);
            join(link, msg);
        } else input(link, payload);
    };
    link.onClose = () => {
        clearTimeout(hello);
        const game = link.game;
        if (game && games.get(game.id) === game && game.links.get(link.slot) === link) {
            game.links.delete(link.slot);
            endGame(game.id, 'A player left the race.');
            const room = findLaunch(game.id);
            if (room && rooms.leaveRunning(room)) console.log(`[kart] a player left the race in room ${room.code}: back to the room`);
        }
    };
}

// The bot's own WebSocket handler (crystal.js) refuses any path but its own, so the relay
// takes /kart/net before the server hands the upgrade to any other listener.
function attach(server) {
    if (!server || server.kartRelay) return;
    server.kartRelay = true;
    // Node only hands out upgrades when someone listens for them; if nothing else does,
    // refuse the ones that are not the relay's.
    const refuse = (req, socket) => { if (server.listenerCount('upgrade') === 1) socket.destroy(); };
    server.on('upgrade', refuse);
    const emit = server.emit;
    server.emit = function (event, req, socket, head) {
        if (event === 'upgrade' && req && req.url) {
            let pathname = '';
            try { pathname = new URL(req.url, 'http://x').pathname.replace(/^\/\.proxy/, ''); } catch { /* bad url */ }
            if (pathname === '/kart/net') { upgrade(req, socket, head); return true; }
        }
        return emit.apply(this, arguments);
    };
}

module.exports = { handleRoom, attach, rooms, games };
