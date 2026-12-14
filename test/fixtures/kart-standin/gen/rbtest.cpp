// Stand-in coordinator for the browser rollback test (the game's own one is
// src/native_prediction.inc; this one follows it with made-up late input).
// RB_MODE=ref: every frame gets its real input. RB_MODE=rb: a frame's input arrives 1..7
// frames late, so frames run on a guess (the last known input) and are played again from
// a checkpoint when the guess was wrong. Both print one checksum per frame; they must match.
#include "runtime.h"
#include "replay_audit.h"
#include "device_checkpoint.h"
#include "diagnostic_log.h"
#include "gx/render.h"
#include "../../../src/src/native_checkpoint.h"   // (scripts/kart-standin.js points this at the source it builds)
#include "net/peer_link.h"
#include "web/web.h"
#include "platform.h"
#include <map>
#include <memory>
#include <deque>
#include <string>
#include <cstdlib>
#include <cstring>
#include <ctime>

void threads_on_coordinator(void (*callback)(void*), void* argument);
void clock_set_catchup(bool enabled);

static uint32_t mix(uint32_t x) { x ^= x >> 16; x *= 0x7feb352du; x ^= x >> 15; x *= 0x846ca68bu; x ^= x >> 16; return x; }
// the real input of frame f: held for a while, then changes (like a pad)
static uint32_t actual_input(uint64_t f) { return mix((uint32_t)(f / 9) * 2654435761u + 7u) & 0xFFu; }
// how late frame f's input arrives
static unsigned lateness(uint64_t f) { return 1u + mix((uint32_t)f * 40503u + 99u) % 7u; }

static uint64_t hash_state() {
    uint64_t h = 1469598103934665603ull;
    auto take = [&](uint32_t a, uint32_t n) { const uint8_t* p = g_mem + (a & 0x3FFFFFFFu); for (uint32_t i = 0; i < n; ++i) { h ^= p[i]; h *= 1099511628211ull; } };
    take(0x80101000u, 256); take(0x80200000u, 0x10000); take(0x80280000u, 0x10000); take(0x80290000u, 0x10000);
    take(0x802A0000u, 0x400); take(0x80300000u, 0x100000);
    return h;
}

struct Frame { uint64_t tick, hash; uint32_t used; mkdd::NativeCheckpoint before; };
static struct {
    int mode = -1;
    uint64_t frames = 600, waiting = 0, waits = 0, frontier = 0, known = 0, rollbacks = 0, replayed = 0, further = 0, depth_sum = 0, depth_max = 0;
    bool replaying = false, done = false;
    uint32_t input = 0;
    std::deque<Frame> q;
    uint64_t digest = 1469598103934665603ull;
    double capture_ms = 0, restore_ms = 0;
    ReplayGuard guard;
} T;

extern "C" uint32_t rb_input(void) { return T.input; }

static void confirm(uint64_t tick, uint64_t hash) {
    T.digest = (T.digest ^ hash) * 1099511628211ull;
    static const bool all = getenv("RB_ALL") != nullptr;
    if (all || tick % 60 == 0 || tick <= 3) diagnostic_log("[rbtest] frame %llu hash %016llx\n", (unsigned long long)tick, (unsigned long long)hash);
    // RB_PARTS=1 (to find where two builds part): the scheduler words and each region's own checksum, as the
    // state is now (exact for a confirmed frame in lockstep / netref, where nothing has run past it yet)
    static const bool parts = getenv("RB_PARTS") != nullptr;
    if (parts && (all || tick % 60 == 0 || tick <= 3)) {
        auto region = [](uint32_t a, uint32_t n) { uint64_t h = 1469598103934665603ull; const uint8_t* p = g_mem + (a & 0x3FFFFFFFu); for (uint32_t i = 0; i < n; ++i) { h ^= p[i]; h *= 1099511628211ull; } return (unsigned long long)(h & 0xFFFFFFFFu); };
        diagnostic_log("[rbtest] parts %llu cur=%u ready=%u dec=%u frame=%u posted=%u done=%u audio=%u | S %08llx 20 %08llx 28 %08llx 29 %08llx 2A %08llx 30 %08llx | edges %llu\n",
            (unsigned long long)tick, mem_r32(0x80101000u), mem_r32(0x80101004u), mem_r32(0x80101008u), mem_r32(0x8010100Cu), mem_r32(0x80101010u), mem_r32(0x80101014u), mem_r32(0x80101018u),
            region(0x80101000u, 256), region(0x80200000u, 0x10000), region(0x80280000u, 0x10000), region(0x80290000u, 0x10000), region(0x802A0000u, 0x400), region(0x80300000u, 0x100000),
            (unsigned long long)g_vcount);
    }
    if (tick == T.frames) {
        diagnostic_log("[rbtest] DONE mode=%s frames=%llu digest=%016llx rollbacks=%llu replayed=%llu late_goback=%llu further=%llu depth_avg=%.1f depth_max=%llu capture_ms=%.3f restore_ms=%.3f\n",
            getenv("RB_MODE") ? getenv("RB_MODE") : "ref", (unsigned long long)tick, (unsigned long long)T.digest, (unsigned long long)T.rollbacks,
            (unsigned long long)T.replayed, (unsigned long long)T.waits, (unsigned long long)T.further, T.rollbacks ? double(T.depth_sum) / T.rollbacks : 0.0,
            (unsigned long long)T.depth_max, T.capture_ms / (T.frames ? T.frames : 1), T.rollbacks ? T.restore_ms / T.rollbacks : 0.0);
        T.done = true;
    }
}

static void choose(Frame& f) {
    f.used = f.tick <= T.known ? actual_input(f.tick) : actual_input(T.known);   // hold the last known
    T.input = f.used;
    auto& g = T.guard;
    g.runtime_devices = true; g.runtime_graphics = true; g.render_graphics = true;
    g.record_outputs = false; g.publish_outputs = !T.replaying; g.maximum_edges = g_vcount + 10000000;
    gx::pipeline_suppress_present(T.replaying); g_replay_guard = &g;
}

static void capture(mkdd::NativeCheckpoint& c) { const auto t = host_ns(); c.refresh(true); T.capture_ms += (host_ns() - t) / 1e6; }


// ---- RB_MODE=net: two pages through the bot's real race relay (kartnet.js) ----------------
// Each page's own input for tick t is local_input(slot, t); the frame's input is both. The
// first 120 ticks are lockstep (as the game's), then the startup drain, then rollback with
// the relay's bundles as they arrive (late by the page's made-up network lag).
// RB_MODE=netref plays the same inputs with no network: the digests must be equal.
static uint32_t local_input(unsigned slot, uint64_t t) { return mix((uint32_t)(t / 7) * 2246822519u + slot * 977u + 3u) & 0xFFu; }
static const uint64_t kStart = 120;
static struct {
    std::unique_ptr<net::PeerLink> link;
    unsigned slot = 0, delay = 4;
    uint64_t sent = 0, received = 0;
    uint32_t last = 0;                        // the newest confirmed input
    std::map<uint64_t, uint32_t> actual;     // confirmed inputs not yet retired
    std::map<uint64_t, uint64_t> final_hash;  // boundary checksums of confirmed frames
    uint64_t stalls = 0; double stall_ms = 0;
} N;
static uint32_t combined(const net::Inputs& in) { return in[0] | (uint32_t)in[2] << 8; }
static uint32_t netref_input(uint64_t t) { return t <= N.delay ? 0u : local_input(0, t) | local_input(1, t) << 8; }
static void net_fail(const char* what) { fatal("rbtest net: %s: %s", what, N.link ? N.link->error().c_str() : "no link"); }
static void net_receive() {
    for (;;) {
        uint64_t tick = 0; net::Inputs in{};
        const auto r = N.link->poll_prediction(tick, in, nullptr);
        if (r == net::PeerLink::Poll::Failed) net_fail("receive");
        if (r == net::PeerLink::Poll::Pending) return;
        if (tick != N.received + 1) fatal("rbtest net: bundle %llu after %llu", (unsigned long long)tick, (unsigned long long)N.received);
        N.received = tick; N.actual[tick] = N.last = combined(in);
    }
}
static void net_choose(Frame& f) {
    auto a = N.actual.find(f.tick);
    if (a != N.actual.end()) f.used = a->second;
    else {   // a guess: my own input is known; the other's is held from the last one known
        const uint32_t last = N.last;
        f.used = (N.slot ? (last & 0xFFu) : (last & 0xFF00u)) | local_input(N.slot, f.tick) << (8 * N.slot);
    }
    T.input = f.used;
    auto& g = T.guard;
    g.runtime_devices = true; g.runtime_graphics = true; g.render_graphics = true;
    g.record_outputs = false; g.publish_outputs = !T.replaying; g.maximum_edges = g_vcount + 10000000;
    gx::pipeline_suppress_present(T.replaying); g_replay_guard = &g;
}
static void net_coordinator(uint64_t next, uint64_t hash) {
    if (!N.link) {
        N.slot = (unsigned)atoi(getenv("RB_SLOT") ? getenv("RB_SLOT") : "0");
        N.delay = (unsigned)atoi(getenv("RB_DELAY") ? getenv("RB_DELAY") : "4");
        net::Admission adm{};
        const char* hexs = getenv("RB_ADMISSION");
        for (unsigned i = 0; i < 16 && hexs && hexs[i * 2]; ++i) { unsigned v = 0; sscanf(hexs + i * 2, "%2x", &v); adm[i] = (uint8_t)v; }
        N.link = std::make_unique<net::PeerLink>();
        if (!N.link->input_delay(N.delay) || !N.link->prediction_window(24)) net_fail("setup");
        net::Admission all[2] = {adm, adm};
        const bool ok = N.slot == 0 ? N.link->host("", 2, 0, all) : N.link->join("", 0, N.slot, &adm);
        if (!ok) net_fail("connect");
        diagnostic_log("[rbtest] net: slot %u of %u, delay %u\n", N.link->slot(), N.link->players(), N.delay);
    }
    if (next <= kStart) {   // lockstep
        confirm(next - 1, hash); N.final_hash[next] = hash;
        const uint8_t local[2] = {(uint8_t)local_input(N.slot, next + N.delay), 0};
        net::Inputs out{};
        const auto t = host_ns();
        if (!N.link->exchange(next, hash, local, out)) net_fail("lockstep");
        N.stall_ms += (host_ns() - t) / 1e6;
        T.input = combined(out);
        if (next > N.delay && T.input != netref_input(next)) fatal("rbtest net: lockstep input %llu differs", (unsigned long long)next);
        return;
    }
    if (next <= kStart + N.delay) {   // the ticks lockstep already sent
        confirm(next - 1, hash); N.final_hash[next] = hash;
        net::Inputs out{};
        if (!N.link->drain_startup(next, out)) net_fail("drain");
        T.input = N.last = combined(out);
        N.sent = N.received = next;
        if (next == kStart + N.delay) { T.known = next; T.frontier = next + 1; diagnostic_log("[rbtest] net: rollback from tick %llu\n", (unsigned long long)(next + 1)); }
        return;
    }
    if (T.replaying && next < T.frontier) {
        net_receive();
        for (auto& f : T.q) if (f.tick == next) { if (!N.actual.count(next)) capture(f.before); else f.before = mkdd::NativeCheckpoint{}; f.hash = hash; net_choose(f); ++T.replayed; return; }
        fatal("rbtest: no frame %llu to play again", (unsigned long long)next);
    }
    if (next != T.frontier) fatal("rbtest: frontier %llu, frame %llu", (unsigned long long)T.frontier, (unsigned long long)next);
    T.replaying = false;
    net_receive();
    size_t at = T.q.size();
    for (size_t i = 0; i < T.q.size(); ++i) { auto a = N.actual.find(T.q[i].tick); if (a != N.actual.end() && a->second != T.q[i].used) { at = i; break; } }
    if (at < T.q.size()) {
        size_t from = at; std::string why; bool can = false;
        for (;;) {
            if (T.q[from].before.threads && T.q[from].before.threads->restorable(&why)) { can = true; break; }
            if (!T.q[from].before.threads) why = "no checkpoint";
            if (!from) break;
            --from;
        }
        if (can) {
            if (from != at) ++T.further;
            if (T.waiting) { diagnostic_log("[rbtest] frame %llu: could go back after %llu frames\n", (unsigned long long)T.q[at].tick, (unsigned long long)T.waiting); T.waiting = 0; }
            Frame& target = T.q[from];
            const uint64_t depth = T.frontier - target.tick;
            T.depth_sum += depth; if (depth > T.depth_max) T.depth_max = depth;
            T.replaying = true; ++T.rollbacks;
            const auto t = host_ns(); target.before.restore(); T.restore_ms += (host_ns() - t) / 1e6;
            net_choose(target); ++T.replayed; return;
        }
        if (!T.waiting++) { ++T.waits; if (T.waits <= 12) diagnostic_log("[rbtest] frame %llu: cannot go back yet (%s)\n", (unsigned long long)T.q[at].tick, why.c_str()); }
        if (T.waiting > 36) fatal("rbtest: could not go back to frame %llu for %llu frames", (unsigned long long)T.q[at].tick, (unsigned long long)T.waiting);
    }
    while (!T.q.empty() && T.q.size() > 0) {
        Frame& f = T.q.front();
        auto a = N.actual.find(f.tick);
        if (a == N.actual.end() || a->second != f.used) break;
        confirm(f.tick - 1, f.hash); N.final_hash[f.tick] = f.hash;
        N.actual.erase(a); T.q.pop_front();
    }
    while (N.final_hash.size() > 256) N.final_hash.erase(N.final_hash.begin());
    // send my input ahead, as far as the delay, keeping the checksum 64 frames back
    while (N.sent < next + N.delay - 1) {
        net_receive();
        const uint64_t tick = N.sent + 1;
        auto h = N.final_hash.find(tick - 64);
        if (N.sent - N.received >= 24 || h == N.final_hash.end()) {
            if (h == N.final_hash.end() && T.waiting == 0 && T.q.size() > 60) fatal("rbtest net: no confirmed checksum for %llu", (unsigned long long)(tick - 64));
            ++N.stalls; const auto t = host_ns(); web_sleep_ms(1); N.stall_ms += (host_ns() - t) / 1e6;
            if (N.stalls % 5000 == 0) diagnostic_log("[rbtest] net: waiting to send %llu (received %llu)\n", (unsigned long long)tick, (unsigned long long)N.received);
            continue;
        }
        const uint8_t local[2] = {(uint8_t)local_input(N.slot, tick), 0};
        if (!N.link->submit_prediction(tick, h->second, local, N.delay, (unsigned)(tick - next))) net_fail("send");
        N.sent = tick;
    }
    Frame f; f.tick = next; f.hash = hash;
    if (!T.waiting && !N.actual.count(next)) capture(f.before);
    T.q.push_back(std::move(f));
    ++T.frontier;
    net_choose(T.q.back());
}

static void coordinator(void*) {
    checkpoint_graphics_quiesce();
    gx::pipeline_control([] {});
    g_replay_guard = nullptr;
    const uint64_t next = mem_r32(0x8010100Cu);   // MAIN's frame counter
    const uint64_t hash = hash_state();
    if (T.done) {   // stop a few seconds after (the other page may still need this one's input)
        static uint64_t at = 0; if (!at) at = host_ns();
        T.input = 0; g_replay_guard = nullptr; gx::pipeline_suppress_present(false);
        if (host_ns() - at > 3000000000ull) plat_exit_now(0);
        return;
    }
    if (T.mode == 0) { confirm(next - 1, hash); T.input = actual_input(next); return; }
    if (T.mode == 5) { net_coordinator(next, hash); return; }
    if (T.mode == 6) { confirm(next - 1, hash); T.input = netref_input(next); return; }
    if (T.mode >= 2) {   // real input; 2: a checkpoint every frame too, 3: the guard only, 4: both
        static mkdd::NativeCheckpoint ring[2]; static unsigned at = 0;
        confirm(next - 1, hash);
        if (T.mode != 3) capture(ring[at++ & 1]);
        Frame f; f.tick = next; T.known = next;
        if (T.mode != 2) choose(f); else T.input = actual_input(next);
        return;
    }
    if (!T.frontier) T.frontier = next;
    if (T.replaying && next < T.frontier) {
        for (auto& f : T.q) if (f.tick == next) { capture(f.before); f.hash = hash; choose(f); ++T.replayed; return; }
        fatal("rbtest: no frame %llu to play again", (unsigned long long)next);
    }
    if (next != T.frontier) fatal("rbtest: frontier %llu, frame %llu", (unsigned long long)T.frontier, (unsigned long long)next);
    T.replaying = false;
    // input arrives: everything up to next - lateness(next)
    if (next > lateness(next) && next - lateness(next) > T.known) T.known = next - lateness(next);
    // the first frame that ran on a wrong guess
    size_t at = T.q.size();
    for (size_t i = 0; i < T.q.size(); ++i) if (T.q[i].tick <= T.known && T.q[i].used != actual_input(T.q[i].tick)) { at = i; break; }
    if (at < T.q.size()) {
        // go back to it, or to an earlier frame if some thread's stack is elsewhere now
        size_t from = at; std::string why; bool can = false;
        for (;;) {
            if (T.q[from].before.threads && T.q[from].before.threads->restorable(&why)) { can = true; break; }
            if (!T.q[from].before.threads) why = "no checkpoint";
            if (!from) break;
            --from;
        }
        if (can) {
            if (from != at) {
                ++T.further;
                if (T.further <= 12) diagnostic_log("[rbtest] frame %llu: went back to %llu instead\n", (unsigned long long)T.q[at].tick, (unsigned long long)T.q[from].tick);
            }
            if (T.waiting) { diagnostic_log("[rbtest] frame %llu: could go back after %llu frames\n", (unsigned long long)T.q[at].tick, (unsigned long long)T.waiting); T.waiting = 0; }
            Frame& target = T.q[from];
            const uint64_t depth = T.frontier - target.tick;
            T.depth_sum += depth; if (depth > T.depth_max) T.depth_max = depth;
            T.replaying = true; ++T.rollbacks;
            const auto t = host_ns(); target.before.restore(); T.restore_ms += (host_ns() - t) / 1e6;
            choose(target); ++T.replayed; return;
        }
        // Not now: carry on (on the wrong state, as it would be shown) and try again next frame.
        if (!T.waiting++) { ++T.waits; if (T.waits <= 12) diagnostic_log("[rbtest] frame %llu: cannot go back yet (%s)\n", (unsigned long long)T.q[at].tick, why.c_str()); }
        if (T.waiting > 600) fatal("rbtest: could not go back to frame %llu for %llu frames", (unsigned long long)T.q[at].tick, (unsigned long long)T.waiting);
    }
    // frames whose input is all known are final; their checksum (taken at their boundary)
    // counts. The checksum of frame f is the state frame f-1 left: confirm f-1's.
    for (size_t popped = 0; popped < at && T.q.size() > 1 && T.q.front().tick <= T.known; ++popped) {
        confirm(T.q.front().tick - 1, T.q.front().hash);
        T.q.pop_front();
    }
    Frame f; f.tick = next; f.hash = hash;
    if (!T.waiting) capture(f.before);   // a frame on a wrong state is never gone back to
    T.q.push_back(std::move(f));
    ++T.frontier;
    choose(T.q.back());
}

extern "C" void rb_boundary(CPU* c) {
    (void)c;
    if (T.mode < 0) {
        const char* m = getenv("RB_MODE");
        T.mode = !m ? 0 : !strcmp(m, "rb") ? 1 : !strcmp(m, "refcap") ? 2 : !strcmp(m, "refguard") ? 3 : !strcmp(m, "refboth") ? 4 : !strcmp(m, "net") ? 5 : !strcmp(m, "netref") ? 6 : 0;
        if (const char* n = getenv("RB_FRAMES")) T.frames = strtoull(n, nullptr, 10);
        // (again here: rb_boot_ below runs at static start-up, and the runtime's own g_catchup initializer, in
        // another file, may run after it and turn the host-dependent jumps back on: the PC build's link order did)
        clock_set_catchup(false);
        mem_w32(0x8010103Cu, getenv("RB_WORK") ? (uint32_t)atoi(getenv("RB_WORK")) : 100u);   // WORKER's job size, percent
        diagnostic_log("[rbtest] mode=%s frames=%llu memory=%s\n", T.mode ? "rb" : "ref", (unsigned long long)T.frames, checkpoint_memory_enabled() ? "dirty pages" : "full copy");
    }
    threads_on_coordinator(coordinator, nullptr);
}
// what an online race sets before boot (online_sync.cpp): no memory card, a fixed UTC clock
void rtc_set_base(time_t utc);
void rtc_set_local_time(bool enabled);
void clock_set_catchup(bool enabled);
static const int rb_boot_ = (exi_set_card_enabled(false), rtc_set_base(946684800), rtc_set_local_time(false), clock_set_catchup(false), 0);
