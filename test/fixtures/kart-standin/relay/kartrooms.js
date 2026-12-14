// Mario Kart online rooms: the game's own room service (services/rooms.py in Project
// Tandem), run by the bot for everyone instead of on the host's PC. Same operations,
// same replies, so the game's online menu works unchanged. Pure logic: kart.js gives it
// the requests (POST /kart/room) and kartnet.js carries the race inputs.
const crypto = require('crypto');

const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const MODES = new Set(['grand-prix', 'balloon', 'shine', 'bob-omb']);
const LAYOUTS = new Set(['solo', 'coop', 'mixed']);
const ARENAS = [52, 53, 54, 56, 58, 59];
const CUP_COURSES = {
    mushroom: [36, 34, 33, 50], flower: [40, 37, 35, 42],
    star: [51, 41, 38, 45], special: [43, 44, 47, 49],
};
CUP_COURSES['all-cup'] = [].concat(...Object.values(CUP_COURSES));
const DEFAULTS = [[0, 7, 8], [4, 5, 6], [1, 13, 14], [7, 15, 16], [2, 11, 12], [3, 4, 3], [5, 1, 2], [6, 9, 10]];
const KART_WEIGHT = [1, 2, 1, 0, 1, 0, 2, 2, 1, 0, 1, 0, 1, 0, 1, 0, 0, 0, 2, 2, 2];
const CHAR_WEIGHT = [0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 1, 1, 1, 2, 0, 2, 0, 0, 0, 2, 2];

class RoomError extends Error {}
const fail = (code) => { throw new RoomError(code); };
const isInt = (v) => Number.isInteger(v);
const isStr = (v) => typeof v === 'string';
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const randomCode = () => { let s = ''; for (let i = 0; i < 8; i++) s += ALPHABET[crypto.randomInt(ALPHABET.length)]; return s; };
const tokenUrlsafe = () => crypto.randomBytes(32).toString('base64url');
const tokenHex = (n) => crypto.randomBytes(n).toString('hex');
const clone = (v) => (v === null || v === undefined ? v : JSON.parse(JSON.stringify(v)));
const monotonic = () => Number(process.hrtime.bigint() / 1000000n) / 1000;

function member(token, name, seat, initials) {
    return { token, name, seat, ready: false, choice: null, initials: initials || '', characters: [], selected: false,
        stars: 0, uid: tokenHex(8), hover: 0 };
}

class Rooms {
    constructor(ttl = 1800, maxRooms = 256) {
        this.rooms = new Map();   // code -> room
        this.tokens = new Map();  // token -> code
        this.ttl = ttl;
        this.maxRooms = maxRooms;
    }

    static text(value, maximum) {
        if (!isStr(value) || !value.trim() || value.length > maximum) fail('invalid-text');
        for (const c of value) { const o = c.codePointAt(0); if (o < 32 || o === 127) fail('invalid-text'); }
        return value.trim();
    }
    static code(value) {
        if (!isStr(value)) fail('invalid-code');
        const r = value.replace(/-/g, '').replace(/ /g, '').toUpperCase();
        if (!((r.length === 4 && /^[0-9]{4}$/.test(r)) || (r.length === 8 && [...r].every((c) => ALPHABET.includes(c))))) fail('invalid-code');
        return r;
    }
    remove(room) {
        for (const token of room.members.keys()) this.tokens.delete(token);
        this.rooms.delete(room.code);
        if (this.onRemove) this.onRemove(room);
    }
    expire() {
        const now = monotonic();
        for (const room of [...this.rooms.values()]) if (now - room.touched > this.ttl) this.remove(room);
    }
    static rules(mode, values) {
        if (values === null || values === undefined) values = {};
        if (typeof values !== 'object' || Array.isArray(values)) fail('invalid-rules');
        let d;
        if (mode === 'grand-prix') {
            d = { engine: '150cc', cup: 'mushroom' };
            if (Object.keys(values).some((k) => !['engine', 'cup', 'course', 'single', 'custom'].includes(k))) fail('invalid-rules');
            Object.assign(d, values);
            // single: one course of the cup (a SINGLE RACE), then back to the room
            if (has(d, 'single') && typeof d.single !== 'boolean') fail('invalid-rules');
            if (d.single === false) delete d.single;
            if (d.single && d.cup === 'all-cup') fail('invalid-rules');
            if (!['50cc', '100cc', '150cc', 'mirror'].includes(d.engine) || !['mushroom', 'flower', 'star', 'special', 'all-cup'].includes(d.cup)) fail('invalid-rules');
            if (has(d, 'course') && (!isInt(d.course) || !CUP_COURSES[d.cup].includes(d.course))) fail('invalid-rules');
            // custom: a custom track (kartcustom.js) raced on its course's slot, single races only
            if (has(d, 'custom')) {
                if (!isStr(d.custom) || !/^[a-f0-9]{16}$/.test(d.custom) || !d.single || !has(d, 'course')) fail('invalid-rules');
                const course = Rooms.customCourse ? Rooms.customCourse(d.custom) : null;
                if (course === null) fail('unknown-track');
                if (course !== d.course) fail('invalid-rules');
            }
        } else {
            d = { arena: 0x34, rounds: 3 };
            if (Object.keys(values).some((k) => !has(d, k))) fail('invalid-rules');
            Object.assign(d, values);
            if (!isInt(d.arena) || !ARENAS.includes(d.arena) || !isInt(d.rounds) || ![1, 3, 5, 7, 9].includes(d.rounds)) fail('invalid-rules');
        }
        return d;
    }
    static initials(value) {
        if (!isStr(value) || value.length < 1 || value.length > 7 || !/^[A-Z0-9]+$/.test(value)) fail('invalid-initials');
        return value;
    }
    static pairs(room) {
        const out = [];
        if (room.layout === 'mixed') { for (let i = 0; i < 8; i++) out.push([i, i + 8]); return out; }
        for (let i = 0; i < 4; i++) out.push(room.flow === 'staged' ? [i, i + 4] : [2 * i, 2 * i + 1]);
        return out;
    }
    // Keep lobby seats stable; pack occupied karts for native race setup.
    static arrangement(room) {
        const seats = new Set([...room.members.values()].map((m) => m.seat));
        const result = {};
        if (room.layout === 'solo') {
            [...seats].sort((a, b) => a - b).forEach((seat, kart) => { result[seat] = { game_seat: kart, kart, role: 'solo' }; });
        } else {
            let kart = 0, pad = 0;
            for (const [driver, passenger] of Rooms.pairs(room)) {
                const occupied = [driver, passenger].filter((s) => seats.has(s)).sort((a, b) => a - b);
                if (!occupied.length) continue;
                for (const seat of occupied) {
                    const offset = occupied.length === 2 ? Number(seat === passenger) : 0;
                    result[seat] = { game_seat: room.layout === 'mixed' ? pad : 2 * kart + offset, kart,
                        role: occupied.length === 2 ? (offset === 0 ? 'driver' : 'passenger') : 'solo' };
                    pad += 1;
                }
                kart += 1;
            }
        }
        return result;
    }
    static bySeat(room) { return [...room.members.values()].sort((a, b) => a.seat - b.seat); }
    static garage(room) {
        const arrangement = Rooms.arrangement(room);
        const result = {};
        if (room.flow === 'staged' || room.flow === 'garage') {
            for (const m of Rooms.bySeat(room)) {
                const group = arrangement[m.seat], kart = group.kart;
                if (!has(result, kart)) { const [k, d, p] = DEFAULTS[kart]; result[kart] = { kart: k, driver: d, partner: p }; }
                const choice = result[kart];
                if (m.characters.length) {
                    if (group.role === 'passenger') choice.partner = m.characters[0];
                    else {
                        choice.driver = m.characters[0];
                        if (m.characters.length === 2) choice.partner = m.characters[1];
                    }
                }
                if (m.choice !== null && group.role !== 'passenger') choice.kart = m.choice.kart;
            }
            return result;
        }
        const chosen = new Set();
        for (const m of Rooms.bySeat(room)) {
            const kart = arrangement[m.seat].kart;
            if (!has(result, kart) || (m.choice !== null && !chosen.has(kart))) {
                const [k, d, p] = DEFAULTS[kart];
                result[kart] = { ...(m.choice || { kart: k, driver: d, partner: p }) };
                if (m.choice !== null) chosen.add(kart);
            }
        }
        return result;
    }
    static snapshot(room, token) {
        const arrangement = Rooms.arrangement(room);
        const garage = Rooms.garage(room);
        const humans = new Set(Object.values(arrangement).map((m) => m.kart)).size;
        const seating = room.layout === 'mixed' ? 'garage' : room.flow === 'staged' && room.layout === 'coop' ? 'drivers-first'
            : room.layout === 'solo' ? 'individual' : 'adjacent';
        return {
            code: room.code, revision: room.revision, state: room.state,
            lobby_name: room.lobby_name, visibility: room.visibility, locked: room.locked,
            flow: room.flow, page: !!room.page, seating, mode: room.mode, layout: room.layout, rules: { ...room.rules },
            capacity: room.layout === 'mixed' ? 16 : 8,
            minimum_players: 2, problem: room.page && room.state === 'forming' ? Rooms.pageProblem(room) : '', human_karts: humans, cpu_karts: room.mode === 'grand-prix' ? 8 - humans : 0,
            host: token === room.host, launch: clone(room.launch), preview: { ...room.preview },
            members: Rooms.bySeat(room).map((m) => ({
                id: m.uid, hover: m.hover, name: m.name, initials: m.initials || `P${m.seat + 1}`, stars: m.stars, seat: m.seat,
                // the Discord side (kartnet.js): name to show and whose profile picture
                display: m.display || '', discord: m.discord || '',
                ready: m.ready, characters: m.characters.slice(), selected: m.selected, kart_selected: m.choice !== null,
                kart_hover: isInt(m.kart_hover) ? m.kart_hover : -1,
                picked: m.selected, kart_pick: m.choice ? m.choice.kart : -1,
                you: m.token === token, host: m.token === room.host,
                kart: room.layout === 'mixed' ? m.seat % 8 : room.layout === 'solo' ? m.seat : room.flow === 'staged' ? m.seat % 4 : Math.floor(m.seat / 2),
                choice: { ...garage[arrangement[m.seat].kart] }, role: arrangement[m.seat].role,
            })),
        };
    }
    reply(room, token) {
        const result = { room: Rooms.snapshot(room, token) };
        if (room.state === 'running' && room.launch) {
            const own = room.launch.roster.find((m) => m.seat === room.members.get(token).seat);
            result.connection = { endpoint: room.endpoint, slot: own.slot, admission: room.admissions[token] };
            if (token === room.host) {
                const bySeat = new Map([...room.members.entries()].map(([t, m]) => [m.seat, t]));
                result.connection.admissions = room.launch.roster.map((m) => room.admissions[bySeat.get(m.seat)]);
            }
            if (this.onConnection) this.onConnection(room, token, result.connection);
        }
        return result;
    }
    // A player's game left a running race (closed, crashed, lost the connection): the race
    // cannot go on in lockstep, so the room goes back to forming for whoever is still there,
    // exactly as if the host had pressed abort. Returns true if the room changed.
    leaveRunning(room) {
        if (!room || room.state !== 'running' || !room.launch) return false;
        room.last_finished = room.launch.id; room.state = 'forming'; room.launch = null; room.admissions = {};
        for (const m of room.members.values()) m.ready = false;
        Rooms.resetSelection(room);
        room.revision += 1;
        return true;
    }
    static resetSelection(room) {
        if (room.flow !== 'staged' && room.flow !== 'garage') return;
        if (room.page) { Rooms.fitPicks(room); return; }
        room.preview = {};
        for (const m of room.members.values()) { m.characters = []; m.selected = false; m.choice = null; m.hover = 0; m.kart_hover = -1; }
    }
    // The page lobby (kart/web): picks stay from race to race. After a seat change a pick
    // that no longer fits the seat (a driver who now rides along) is trimmed to fit.
    static needed(room, m) { return Rooms.arrangement(room)[m.seat].role === 'solo' ? 2 : 1; }
    static fitPicks(room) {
        const arrangement = Rooms.arrangement(room);
        for (const m of room.members.values()) {
            const role = arrangement[m.seat].role, need = role === 'solo' ? 2 : 1;
            if (m.characters.length > need) m.characters = m.characters.slice(0, need);
            m.selected = m.characters.length === need && (role === 'passenger' || m.choice !== null);
            m.hover = 0; m.kart_hover = -1;
        }
        room.preview = {};
    }
    // Why the page lobby cannot start yet ('' = it can)
    static pageProblem(room) {
        const members = [...room.members.values()];
        if (members.length < 2) return 'need-two-players';
        Rooms.fitPicks(room);
        if (!members.every((m) => m.selected)) return 'picks-incomplete';
        const claimed = new Set();
        for (const m of members) for (const c of m.characters) { if (claimed.has(c)) return 'character-taken'; claimed.add(c); }
        for (const choice of Object.values(Rooms.garage(room))) {
            if (choice.driver === choice.partner) return 'character-taken';
            if (Math.max(CHAR_WEIGHT[choice.driver], CHAR_WEIGHT[choice.partner]) > KART_WEIGHT[choice.kart]) return 'kart-too-light';
        }
        const karts = new Set(Object.values(Rooms.arrangement(room)).map((m) => m.kart)).size;
        if (room.mode !== 'grand-prix' && karts < 2) return 'battle-needs-opponents';
        if (room.mode === 'grand-prix' && room.rules.single && !has(room.rules, 'course')) return 'choose-course';
        return '';
    }
    static validateDrivers(room) {
        const seats = new Set([...room.members.values()].map((m) => m.seat));
        if (room.layout === 'mixed' && [...seats].some((s) => s >= 8 && !seats.has(s - 8))) fail('driver-required');
        if (room.layout === 'coop' && room.flow === 'staged' && [...seats].some((s) => s >= 4 && !seats.has(s - 4))) fail('driver-required');
    }
    static completeSelection(room) {
        if (![...room.members.values()].every((m) => m.selected)) return false;
        const arrangement = Rooms.arrangement(room);
        const claimed = new Set();
        for (const m of room.members.values()) {
            if (m.characters.length !== (arrangement[m.seat].role === 'solo' ? 2 : 1)) return false;
            if (m.characters.some((c) => claimed.has(c))) return false;
            for (const c of m.characters) claimed.add(c);
        }
        for (const choice of Object.values(Rooms.garage(room))) {
            const k = choice.kart, d = choice.driver, p = choice.partner;
            if (d === p || Math.max(CHAR_WEIGHT[d], CHAR_WEIGHT[p]) > KART_WEIGHT[k]) return false;
        }
        return true;
    }
    static launchEvent(room, endpoint) {
        const arrangement = Rooms.arrangement(room);
        const humans = new Set(Object.values(arrangement).map((m) => m.kart)).size;
        const ordered = [room.members.get(room.host)].concat(
            [...room.members.entries()].filter(([t]) => t !== room.host).map(([, m]) => m).sort((a, b) => a.seat - b.seat));
        const roster = ordered.map((m, i) => ({ slot: i, name: m.name, initials: m.initials || `P${m.seat + 1}`, seat: m.seat, ...arrangement[m.seat],
            // Discord name and picture over each kart in the race (kartnet.js stamps them)
            display: m.display || '', discord: m.discord || '' }));
        const karts = DEFAULTS.map(([k, d, p]) => ({ kart: k, driver: d, partner: p }));
        const garage = Rooms.garage(room);
        for (const [kart, choice] of Object.entries(garage)) karts[Number(kart)] = { ...choice };
        Rooms.uniqueCpus(karts, new Set(Object.keys(garage).map(Number)));
        room.state = 'running'; room.endpoint = endpoint;
        room.admissions = {};
        for (const m of ordered) room.admissions[m.token] = tokenHex(16);
        room.launch = { seed: crypto.randomBytes(4).readUInt32BE(0), epoch: Math.floor(Date.now() / 1000), id: tokenHex(16),
            compatibility: room.compatibility, mode: room.mode, layout: room.layout, rules: { ...room.rules }, roster,
            human_karts: humans, cpu_karts: room.mode === 'grand-prix' ? 8 - humans : 0, karts };
        if (room.flow === 'staged' || room.flow === 'garage') room.launch.seating = room.layout === 'mixed' ? 'garage' : room.layout === 'coop' ? 'drivers-first' : 'individual';
    }
    // CPU karts never ride with a character a player picked: each face on the minimap then
    // belongs to one kart (the game draws the players' Discord pictures over their faces).
    static uniqueCpus(karts, humanKarts) {
        const taken = new Set();
        for (const k of humanKarts) if (karts[k]) { taken.add(karts[k].driver); taken.add(karts[k].partner); }
        const spare = DEFAULTS.concat([[3, 17, 18], [7, 19, 20]]).filter(([, d, p]) => !taken.has(d) && !taken.has(p));
        for (let i = 0; i < karts.length; i++) {
            if (humanKarts.has(i)) continue;
            const c = karts[i];
            if (!taken.has(c.driver) && !taken.has(c.partner)) { taken.add(c.driver); taken.add(c.partner); continue; }
            let next = spare.find(([, d, p]) => !taken.has(d) && !taken.has(p));
            if (!next) {   // no whole pair left: any two characters nobody rides with
                const free = [];
                for (let ch = 1; ch <= 20; ch++) if (!taken.has(ch)) free.push(ch);
                if (free.length < 2) continue;
                const need = Math.max(CHAR_WEIGHT[free[0]], CHAR_WEIGHT[free[1]]);
                next = [DEFAULTS.map(([k]) => k).find((k) => KART_WEIGHT[k] >= need), free[0], free[1]];
            }
            // keep this CPU's own kart when the new pair is light enough for it
            const fits = KART_WEIGHT[c.kart] >= Math.max(CHAR_WEIGHT[next[1]], CHAR_WEIGHT[next[2]]);
            karts[i] = { kart: fits ? c.kart : next[0], driver: next[1], partner: next[2] };
            taken.add(next[1]); taken.add(next[2]);
        }
        return karts;
    }
    static localEndpoint(value) {
        if (!isStr(value) || value.split(':').length !== 2) fail('invalid-endpoint');
        const [host, port] = value.split(':');
        const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
        if (!m || m.slice(1).some((x) => Number(x) > 255 || (x.length > 1 && x[0] === '0')) || Number(m[1]) !== 127 ||
            !/^[0-9]+$/.test(port) || Number(port) < 1 || Number(port) > 65535) fail('invalid-local-endpoint');
        return `${host}:${Number(port)}`;
    }
    lobbyNameUsed(name, except) {
        const n = name.toLowerCase();
        for (const other of this.rooms.values()) if (other !== except && other.lobby_name.toLowerCase() === n) return true;
        return false;
    }
    // A listing of the public rooms for the game's room browser.
    browse(compatibility) {
        this.expire();
        const lobbies = [];
        for (const room of this.rooms.values()) {
            if (room.visibility !== 'public') continue;
            lobbies.push({ id: room.publicId, name: room.lobby_name, code: room.code, build: room.compatibility,
                network: 'internet', state: room.state, capacity: room.layout === 'mixed' ? 16 : 8,
                players: room.members.size, locked: room.locked });
            if (lobbies.length >= 200) break;
        }
        return { lobbies, notice: '' };
    }

    // The page lobby's own operations: each sets something outright (no revision needed),
    // and anyone may do them; 'go' starts the race for everyone.
    pageOp(room, me, op, data) {
        // anyone in the race can bring everyone back to the lobby (the race is lockstep:
        // it cannot go on without them anyway)
        if (op === 'stop') {
            if (room.state === 'running' && room.launch) {
                if (this.onEventEnd) this.onEventEnd(room);
                this.leaveRunning(room);
                console.log(`[kart] room ${room.code}: ${me.display || me.name} stopped the race`);
            }
            return this.reply(room, me.token);
        }
        if (room.state !== 'forming') fail('event-started');
        const members = [...room.members.values()];
        if (op === 'seat') {
            const seat = data.seat;
            if (!isInt(seat) || seat < 0 || seat >= 16) fail('invalid-seat');
            if (members.some((m) => m.seat === seat && m !== me)) fail('seat-occupied');
            if (seat >= 8 && !members.some((m) => m.seat === seat - 8 && m !== me)) fail('driver-required');
            // the one who rode along in your old kart takes the wheel
            if (me.seat < 8 && seat !== me.seat) for (const m of members) if (m.seat === me.seat + 8) m.seat = me.seat;
            me.seat = seat;
            Rooms.fitPicks(room);
        } else if (op === 'pick') {
            const chars = data.characters, need = Rooms.needed(room, me);
            if (!Array.isArray(chars) || chars.length > need || chars.some((v) => !isInt(v) || v < 1 || v > 20) || new Set(chars).size !== chars.length) fail('invalid-character');
            for (const other of members) if (other !== me && chars.some((c) => other.characters.includes(c))) fail('character-taken');
            me.characters = chars.slice();
            if (has(data, 'kart') && data.kart !== null) {
                if (!isInt(data.kart) || data.kart < 0 || data.kart > 20) fail('invalid-kart');
                me.choice = { kart: data.kart };
            }
            Rooms.fitPicks(room);
        } else if (op === 'options') {
            const mode = data.mode;
            if (!MODES.has(mode)) fail('invalid-rules');
            room.rules = Rooms.rules(mode, data.rules); room.mode = mode;
        } else {
            const problem = Rooms.pageProblem(room);
            if (problem) fail(problem);
            Rooms.launchEvent(room, '127.0.0.1:28121');
            console.log(`[kart] room ${room.code}: race started from the lobby by ${me.display || me.name}`);
            if (this.onStarted) { try { this.onStarted(room, me); } catch (e) { console.error('[kart] started:', e.message); } }
        }
        room.revision += 1;
        return this.reply(room, me.token);
    }

    request(data) {
        if (!data || typeof data !== 'object' || Array.isArray(data)) fail('invalid-request');
        this.expire();
        const op = data.op;
        if (op === 'create') {
            if (this.rooms.size >= this.maxRooms) fail('service-full');
            const name = Rooms.text(data.name, 16);
            const compatibility = Rooms.text(data.compatibility, 128);
            const mode = has(data, 'mode') ? data.mode : 'grand-prix', layout = has(data, 'layout') ? data.layout : 'solo';
            if (!MODES.has(mode) || !LAYOUTS.has(layout)) fail('invalid-rules');
            const rules = Rooms.rules(mode, data.rules);
            const flow = has(data, 'flow') ? data.flow : 'legacy';
            if (!['legacy', 'staged', 'garage'].includes(flow) || (layout === 'mixed') !== (flow === 'garage')) fail('invalid-rules');
            let code = randomCode();
            while (this.rooms.has(code)) code = randomCode();
            const token = tokenUrlsafe();
            const room = { code, compatibility, host: token, mode, layout, rules, members: new Map(), revision: 1, state: 'forming',
                launch: null, admissions: {}, endpoint: '', touched: monotonic(), flow: 'legacy', last_finished: '', preview: {},
                lobby_name: '', visibility: 'private', locked: false, publicId: tokenHex(16) };
            room.lobby_name = Rooms.text(has(data, 'lobby_name') ? data.lobby_name : name, 24);
            if ([...room.lobby_name].some((c) => c.codePointAt(0) > 126)) fail('invalid-lobby-name');
            room.visibility = has(data, 'visibility') ? data.visibility : 'private';
            if (!['private', 'public'].includes(room.visibility)) fail('invalid-visibility');
            if (typeof (has(data, 'locked') ? data.locked : false) !== 'boolean') fail('invalid-lock');
            room.locked = has(data, 'locked') ? data.locked : false;
            const base = room.lobby_name; let suffix = 0;
            while (this.lobbyNameUsed(room.lobby_name)) {
                suffix += 1; const ending = ` (${suffix})`;
                room.lobby_name = base.slice(0, 24 - ending.length) + ending;
            }
            room.flow = flow;
            // the page lobby: anyone sets the race and starts it, from the Activity page
            room.page = flow === 'garage' && data.page === true;
            room.members.set(token, member(token, name, 0, Rooms.initials(has(data, 'initials') ? data.initials : 'P1')));
            this.rooms.set(code, room);
            this.tokens.set(token, code);
            return { token, room: Rooms.snapshot(room, token) };
        }
        if (op === 'join') {
            const code = Rooms.code(data.code);
            const room = this.rooms.get(code);
            if (!room) fail('room-not-found');
            if (room.locked) fail('room-locked');
            if (has(data, 'public_join') && data.public_join !== false && data.public_join !== true) fail('invalid-request');
            if (data.public_join && room.visibility !== 'public') fail('room-private');
            if (data.compatibility !== room.compatibility) fail('incompatible-build');
            if (room.state !== 'forming') fail('event-started');
            if (room.members.size >= (room.layout === 'mixed' ? 16 : 8)) fail('room-full');
            const name = Rooms.text(data.name, 16);
            const occupied = new Set([...room.members.values()].map((m) => m.seat));
            const count = room.layout === 'mixed' ? 16 : 8;
            let seat = -1;
            for (let i = 0; i < count; i++) if (!occupied.has(i) && (i < 8 || occupied.has(i - 8))) { seat = i; break; }
            const token = tokenUrlsafe();
            room.members.set(token, member(token, name, seat, Rooms.initials(has(data, 'initials') ? data.initials : `P${seat + 1}`)));
            for (const m of room.members.values()) m.ready = false;
            Rooms.resetSelection(room);
            this.tokens.set(token, code);
            room.revision += 1;
            room.touched = monotonic();
            return { token, room: Rooms.snapshot(room, token) };
        }
        const token = data.token;
        if (!isStr(token) || !this.tokens.has(token)) fail('invalid-session');
        const room = this.rooms.get(this.tokens.get(token));
        const me = room.members.get(token);
        room.touched = monotonic();
        if (op === 'state') return this.reply(room, token);
        if (op === 'leave') {
            if (token === room.host && !(room.page && room.members.size > 1)) { this.remove(room); return { closed: true }; }
            if (token === room.host) room.host = Rooms.bySeat(room).find((m) => m.token !== token).token;
            room.members.delete(token);
            this.tokens.delete(token);
            if (room.layout === 'mixed' && me.seat < 8) for (const m of room.members.values()) if (m.seat === me.seat + 8) m.seat = me.seat;
            if (room.state === 'running' && this.onEventEnd) this.onEventEnd(room);
            room.state = 'forming'; room.launch = null; room.admissions = {};
            for (const m of room.members.values()) m.ready = false;
            Rooms.resetSelection(room);
            room.revision += 1;
            return { left: true };
        }
        if (room.page && ['pick', 'options', 'go', 'seat', 'stop'].includes(op)) return this.pageOp(room, me, op, data);
        if (op !== 'preview' && data.revision !== room.revision) fail('stale-room');
        const members = () => [...room.members.values()];
        const host = token === room.host;
        const endEvent = () => { if (this.onEventEnd) this.onEventEnd(room); };
        if (op === 'lobby-settings') {
            if (!host) fail('host-only');
            const visibility = has(data, 'visibility') ? data.visibility : room.visibility;
            if (!['private', 'public'].includes(visibility)) fail('invalid-visibility');
            const locked = has(data, 'locked') ? data.locked : room.locked;
            if (typeof locked !== 'boolean') fail('invalid-lock');
            let lobbyName = Rooms.text(has(data, 'lobby_name') ? data.lobby_name : room.lobby_name, 24);
            if ([...lobbyName].some((c) => c.codePointAt(0) > 126)) fail('invalid-lobby-name');
            const base = lobbyName; let suffix = 0;
            while (this.lobbyNameUsed(lobbyName, room)) {
                if (data.exact_name === true) fail('lobby-name-unavailable');
                suffix += 1; const ending = ` (${suffix})`; lobbyName = base.slice(0, 24 - ending.length) + ending;
            }
            if (data.propose === true) return { lobby_name: lobbyName };
            room.visibility = visibility; room.locked = locked; room.lobby_name = lobbyName;
        } else if (op === 'refresh-code') {
            if (!host) fail('host-only');
            if (room.state !== 'forming') fail('event-started');
            let code = has(data, 'code') ? data.code : null;
            if (code === null) { code = randomCode(); while (this.rooms.has(code)) code = randomCode(); }
            else if (!isStr(code) || code.length !== 8 || [...code].some((c) => !ALPHABET.includes(c))) fail('invalid-code');
            if (this.rooms.has(code)) fail('room-code-in-use');
            if (data.propose === true) return { code };
            this.rooms.delete(room.code); room.code = code; this.rooms.set(code, room);
            for (const session of room.members.keys()) this.tokens.set(session, code);
        } else if (op === 'preview' && room.flow === 'garage') {
            if (has(data, 'character')) {
                const hover = data.character;
                if (!isInt(hover) || hover < 0 || hover > 20) fail('invalid-character');
                if (room.state === 'characters') me.hover = hover;
                // the kart a driver has highlighted, so their ride-along sees it (display only)
                if (has(data, 'kart')) {
                    const kart = data.kart;
                    if (!isInt(kart) || kart < -1 || kart > 20) fail('invalid-kart');
                    if (room.state === 'characters') me.kart_hover = kart;
                }
            } else {
                if (!host) fail('host-only');
                const scene = data.scene, index = data.index;
                if (!isInt(scene) || !isInt(index) || ![3, 4].includes(scene) || !(index >= 0 && index < (scene === 3 ? 5 : 6))) fail('invalid-preview');
                if (room.state === 'course') room.preview = { scene, index };
            }
            return this.reply(room, token);
        } else if (op === 'abort') {
            if (!host) fail('host-only');
            if (room.state !== 'running' || data.event !== room.launch.id) fail('no-event');
            endEvent();
            room.last_finished = room.launch.id; room.state = 'forming'; room.launch = null; room.admissions = {};
            for (const m of members()) m.ready = false;
            Rooms.resetSelection(room);
        } else if (op === 'finish') {
            if (!host) fail('host-only');
            if ((room.flow === 'staged' || room.flow === 'garage') && room.state === 'forming' && data.event === room.last_finished && room.last_finished) return this.reply(room, token);
            if (room.state !== 'running') fail('no-event');
            if (has(data, 'results')) {
                const ranking = data.results, count = room.launch.human_karts + room.launch.cpu_karts;
                if (data.event !== room.launch.id || !Array.isArray(ranking) || ranking.length !== count || ranking.some((k) => !isInt(k)) ||
                    new Set(ranking).size !== count || ranking.some((k) => k < 0 || k >= count)) fail('invalid-results');
                const awards = {};
                ranking.slice(0, 3).forEach((kart, rank) => { awards[kart] = 3 - rank; });
                const bySeat = new Map(members().map((m) => [m.seat, m]));
                for (const rider of room.launch.roster) bySeat.get(rider.seat).stars += awards[rider.kart] || 0;
                // achievements (kartach.js): who finished where
                if (this.onResults) { try { this.onResults(room, room.launch, ranking); } catch (e) { console.error('[kart] results:', e.message); } }
            }
            endEvent();
            room.last_finished = room.launch.id; room.state = 'forming'; room.launch = null; room.admissions = {};
            for (const m of members()) m.ready = false;
            Rooms.resetSelection(room);
        } else if (op === 'kick' && ['forming', 'mode', 'characters', 'course'].includes(room.state)) {
            if (!host) fail('host-only');
            const seat = data.seat;
            const victim = members().find((m) => m.seat === seat);
            if (!isInt(seat) || !victim) fail('invalid-seat');
            if (data.member !== victim.uid) fail('player-changed');
            if (victim.token === room.host) fail('cannot-kick-host');
            room.members.delete(victim.token); this.tokens.delete(victim.token);
            if (room.layout === 'mixed' && seat < 8) for (const m of members()) if (m.seat === seat + 8) m.seat = seat;
            room.state = 'forming'; Rooms.resetSelection(room);
            for (const m of members()) m.ready = false;
        } else if (op === 'back' && (room.flow === 'staged' || room.flow === 'garage') && ['mode', 'characters', 'course'].includes(room.state)) {
            if (!host) fail('host-only');
            if (room.state === 'course') { room.state = 'characters'; for (const m of members()) m.selected = false; }
            else { room.state = 'forming'; Rooms.resetSelection(room); for (const m of members()) m.ready = false; }
        } else if (['character', 'selection-done', 'selection-edit', 'selection-kart'].includes(op) && (room.flow === 'staged' || room.flow === 'garage') && room.state === 'characters') {
            const arrangement = Rooms.arrangement(room), own = arrangement[me.seat];
            if (op === 'character') {
                const chars = data.characters, needed = own.role === 'solo' ? 2 : 1;
                if (!Array.isArray(chars) || chars.length > needed || chars.some((v) => !isInt(v) || v < 1 || v > 20) || new Set(chars).size !== chars.length) fail('invalid-character');
                for (const other of members()) if (other.token !== token && chars.some((c) => other.characters.includes(c))) fail('character-taken');
                if (JSON.stringify(me.characters) !== JSON.stringify(chars)) {
                    me.characters = chars.slice(); me.selected = false;
                    for (const other of members()) if (arrangement[other.seat].kart === own.kart) other.selected = false;
                }
            } else if (op === 'selection-kart') {
                const kart = data.kart;
                if (own.role === 'passenger') fail('driver-only');
                if (!isInt(kart) || kart < 0 || kart > 20) fail('invalid-kart');
                me.choice = { kart }; me.selected = false;
            } else if (op === 'selection-edit') me.selected = false;
            else {
                if (me.characters.length !== (own.role === 'solo' ? 2 : 1)) fail('characters-incomplete');
                if (own.role !== 'passenger') {
                    if (me.choice === null) fail('kart-not-selected');
                    const choice = Rooms.garage(room)[own.kart];
                    if (choice.driver === choice.partner || Math.max(CHAR_WEIGHT[choice.driver], CHAR_WEIGHT[choice.partner]) > KART_WEIGHT[choice.kart]) fail('invalid-kart');
                }
                me.selected = true;
            }
            if (Rooms.completeSelection(room)) room.state = 'course';
        } else if (op === 'rules' && (room.flow === 'staged' || room.flow === 'garage') && room.state === 'course') {
            if (!host) fail('host-only');
            const mode = has(data, 'mode') ? data.mode : room.mode;
            if (!MODES.has(mode) || (mode === 'grand-prix') !== (room.mode === 'grand-prix')) fail('invalid-rules');
            room.rules = Rooms.rules(mode, data.rules); room.mode = mode;
        } else if (op === 'start' && (room.flow === 'staged' || room.flow === 'garage') && room.state === 'course') {
            if (!host) fail('host-only');
            if (!Rooms.completeSelection(room)) fail('characters-incomplete');
            if (room.mode === 'grand-prix' && room.rules.single && !has(room.rules, 'course')) fail('choose-course');
            Rooms.launchEvent(room, room.endpoint);
            if (this.onStarted) { try { this.onStarted(room, me); } catch (e) { console.error('[kart] started:', e.message); } }
        } else if (room.flow === 'garage' && room.state === 'mode' && (op === 'rules' || op === 'start')) {
            if (!host) fail('host-only');
            const opponents = () => new Set(Object.values(Rooms.arrangement(room)).map((m) => m.kart)).size;
            if (op === 'rules') {
                const mode = data.mode;
                if (!MODES.has(mode)) fail('invalid-rules');
                const rules = Rooms.rules(mode, data.rules);
                if (mode !== 'grand-prix' && opponents() < 2) fail('battle-needs-opponents');
                room.mode = mode; room.rules = rules;
            } else {
                if (room.mode !== 'grand-prix' && opponents() < 2) fail('battle-needs-opponents');
                room.state = 'characters'; Rooms.resetSelection(room);
            }
        } else if (room.state !== 'forming') {
            fail('event-started');
        } else if (op === 'rules') {
            if (!host) fail('host-only');
            const mode = data.mode, layout = data.layout;
            if (!MODES.has(mode) || !LAYOUTS.has(layout) || (layout === 'mixed') !== (room.flow === 'garage')) fail('invalid-rules');
            const rules = Rooms.rules(mode, data.rules);
            room.mode = mode; room.layout = layout; room.rules = rules;
            for (const m of members()) m.ready = false;
            Rooms.resetSelection(room);
        } else if (op === 'seat') {
            const seat = data.seat;
            if (!isInt(seat) || seat < 0 || seat >= (room.layout === 'mixed' ? 16 : 8)) fail('invalid-seat');
            if (members().some((m) => m.seat === seat && m.token !== token)) fail('seat-occupied');
            if (room.layout === 'mixed') {
                if (seat >= 8 && !members().some((m) => m.seat === seat - 8 && m.token !== token)) fail('driver-required');
                if (me.seat < 8 && seat !== me.seat) for (const m of members()) if (m.seat === me.seat + 8) m.seat = me.seat;
            }
            me.seat = seat;
            Rooms.resetSelection(room);
            for (const m of members()) m.ready = false;
        } else if (op === 'ready') {
            if (typeof data.ready !== 'boolean') fail('invalid-ready');
            me.ready = data.ready;
        } else if (op === 'profile') {
            me.initials = Rooms.initials(data.initials); me.ready = false;
            if (room.flow === 'garage') me.name = me.initials;
        } else if (op === 'kart') {
            const choice = data.choice;
            if (!choice || typeof choice !== 'object' || Array.isArray(choice) ||
                Object.keys(choice).sort().join() !== 'driver,kart,partner' || Object.values(choice).some((v) => !isInt(v))) fail('invalid-kart');
            const k = choice.kart, d = choice.driver, p = choice.partner;
            if (!(k >= 0 && k < 21 && d >= 1 && d <= 20 && p >= 1 && p <= 20 && d !== p) || Math.max(CHAR_WEIGHT[d], CHAR_WEIGHT[p]) > KART_WEIGHT[k]) fail('invalid-kart');
            const arrangement = Rooms.arrangement(room);
            const group = arrangement[me.seat].kart;
            for (const m of members()) {
                if (arrangement[m.seat].kart === group) m.choice = { ...choice };
                m.ready = false;
            }
        } else if (op === 'start') {
            if (!host) fail('host-only');
            if (room.members.size < 2 || !members().every((m) => m.ready)) fail('players-not-ready');
            const humans = new Set(Object.values(Rooms.arrangement(room)).map((m) => m.kart)).size;
            if (room.flow !== 'garage' && room.mode !== 'grand-prix' && humans < 2) fail('battle-needs-opponents');
            const endpoint = Rooms.localEndpoint(has(data, 'endpoint') ? data.endpoint : '127.0.0.1:28121');
            if (room.flow === 'staged' || room.flow === 'garage') {
                Rooms.validateDrivers(room); Rooms.resetSelection(room);
                room.state = room.flow === 'garage' ? 'mode' : 'characters'; room.endpoint = endpoint;
            } else {
                Rooms.launchEvent(room, endpoint);
                if (this.onStarted) { try { this.onStarted(room, me); } catch (e) { console.error('[kart] started:', e.message); } }
            }
        } else {
            fail('unknown-operation');
        }
        room.revision += 1;
        return this.reply(room, token);
    }
}

module.exports = { Rooms, RoomError, MODES, ARENAS, CUP_COURSES };
