// Cursed mode: one level per effect, 0 = off .. 1 = full strength, written by the page.
// The ids are shared with play.js (CURSED_IDS); keep the two lists in the same order.
#pragma once
#include <cstdint>

enum CursedId : int {
    kCWobble, kCTilt, kCMirror, kCPeephole, kCDeepfry, kCBargain, kCVhs, kCShuffle, kCNegative, kCRedfog,
    kCTrails, kCStop, kCSwap, kCQuake, kCScramble, kCPlumbob,                 // picture (renderer)
    kCSlowed, kCHelium, kCBackmask, kCNoises, kCWhispers,                    // sound (mixer)
    kCTimesick, kCBighead, kCTiny, kCHungry, kCSim0, kCReaper,               // game
    kCTime,       // the page's clock for effects, seconds
    kCQuakeNow,   // 0..1 shake strength right now (the page times the bursts)
    kCNight,      // 1 while it is night in the game (negative night)
    kCursedCount = 40
};

#ifdef __EMSCRIPTEN__
extern "C" float xw_cursed[kCursedCount];
extern "C" uint32_t xw_cursed_seed;
inline float Cursed(int id) { return xw_cursed[id]; }
#else
inline float Cursed(int) { return 0.0f; }
#endif
