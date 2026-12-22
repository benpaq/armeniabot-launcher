'use strict';
// The Sims 2's achievements on the PC port (2026-12-22). The browser version reads the game once a second in its page
// (the bot's sims2/web/play.js, achWatch) and tells the library. The PC port has no page, so the game itself writes
// what it reads to a small file once a second (SIMS2_WATCH, native/sims2-src/game/src/game/hooks.cpp Watch()):
//
//   "<seq> <hour> <minute> <second> <money>"
//
// the lot's clock (0x34A360 hour, 0x34A33C minute, 0x34A348 second, in the game's own image) and the family's money
// (0x833C085C, what the game's own display reads). sims2.js reads that file and feeds it here; this gives the same
// achievements as the page, by the same rules:
//   S2-1 Moving Day       the lot's clock moves
//   S2-2 / S2-3           money at 50,000 / 500,000
//   S2-4 Broke            the family had money on this lot and is at 0 for 3 s of play
//   S2-5 First Week       counted: the clock goes from the afternoon or evening past midnight while playing on (7)
//   S2-14 Safe and Sound  the game wrote its save while a lot is up (sims2.js sees the save folder change)
//   S2-15 Night Owl       on a lot in the 3 o'clock hour, or the clock went through it since the last look
//   S2-17 Long Lease      counted: a minute of the game running (600)
// The title screen holds the clock at 12:34:56 with the money at 0. The money is only trusted after that has been
// seen (the game always passes its title screen): if this build kept it somewhere else, the title screen shows
// something other than 0 there and no money achievement can come from a wrong number.
const TITLE = 12 * 3600 + 34 * 60 + 56;

function createSims2Ach({ give, count }) {
  let last = null, tickedAt = 0, hadMoney = false, zeroes = 0, money = 'unknown', seq = -1;
  const onLot = now => !!tickedAt && now - tickedAt < 600000;   // (its clock moved in the last 10 minutes)
  return {
    // one line from the game's watch file; now = Date.now()
    line(text, now = Date.now()) {
      const v = String(text || '').trim().split(/\s+/).map(Number);
      if (v.length !== 5 || !v.every(Number.isInteger)) return false;
      if (v[0] === seq) return false;   // (nothing new since the last look)
      seq = v[0];
      this.feed(v[1], v[2], v[3], v[4], now);
      return true;
    },
    feed(h, m, sec, cash, now = Date.now()) {
      if (!(h >= 0 && h < 24 && m >= 0 && m < 60 && sec >= 0 && sec < 60)) { last = null; hadMoney = false; return; }
      const c = h * 3600 + m * 60 + sec;
      if (c === TITLE) {   // (the title screen)
        if (money === 'unknown') money = cash === 0 ? 'ok' : 'off';
        last = null; hadMoney = false; return;
      }
      const prev = last;
      last = { c, h, at: now };
      if (!prev || prev.c === c) return;
      const ticking = now - tickedAt < 5000;
      tickedAt = now;
      give('S2-1');
      if (ticking && now - prev.at < 30000 && prev.h >= 12 && h < 12 && c < prev.c) count('S2-5', 7);
      const ahead = (c - prev.c + 86400) % 86400, into3 = (10800 - prev.c + 86400) % 86400;
      if (h === 3 || (ticking && now - prev.at < 30000 && ahead < 43200 && into3 > 0 && into3 <= ahead)) give('S2-15');
      if (money !== 'ok' || !(cash > -1e9 && cash < 1e9)) return;
      if (cash >= 50000) give('S2-2');
      if (cash >= 500000) give('S2-3');
      if (cash > 0) { hadMoney = true; zeroes = 0; } else if (cash === 0 && hadMoney && ticking && ++zeroes >= 3) give('S2-4');
    },
    saved(now = Date.now()) { if (onLot(now)) give('S2-14'); },
    minute() { count('S2-17', 600); },
    get money() { return money; },
    onLot
  };
}

module.exports = { createSims2Ach, TITLE };
