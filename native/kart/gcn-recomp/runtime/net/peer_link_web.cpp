// PeerLink in the browser: the same ordered-input exchange as peer_link.cpp, with the page's
// relay (web_relay_*, a WebSocket to the room service) in place of the host's TCP star. The
// relay does the host's part: it collects each player's input for a tick, checks that every
// game reported the same state checksum, and sends everyone the whole set.
//
// Wire format (big-endian), one message each:
//   to the relay    [1][tick u32][state checksum u64][input 2 bytes]       15 bytes
//   from the relay  [2][tick u32][state checksum u64][inputs 2 per slot]   45 bytes
// The race is named by MKDD_NET_ROOM_ID; the seat's admission ticket proves the seat.
#if defined(__EMSCRIPTEN__) || defined(GCN_PAGE_HOST)
#include "peer_link.h"
#include "../web/web.h"
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <map>

namespace net {
namespace {
void put(uint8_t* p, uint64_t value, unsigned n) {
    for (unsigned i = 0; i < n; ++i) { p[n - 1 - i] = (uint8_t)value; value >>= 8; }
}
uint64_t get(const uint8_t* p, unsigned n) {
    uint64_t value = 0;
    for (unsigned i = 0; i < n; ++i) value = (value << 8) | p[i];
    return value;
}
std::string hex(const uint8_t* data, size_t size) {
    static const char* digits = "0123456789abcdef";
    std::string s;
    for (size_t i = 0; i < size; ++i) { s += digits[data[i] >> 4]; s += digits[data[i] & 15]; }
    return s;
}
}

struct PeerLink::Impl {
    unsigned slot = 0, count = 0, delay = 0;
    uint64_t next = 1;
    // Rollback (the game's native prediction, src/native_prediction.inc): after the startup
    // ticks, inputs go out without waiting, and the relay's bundles are taken in order as
    // they come. Same messages as lockstep; the checksum sent with a tick is then that of a
    // confirmed tick 64 earlier (prediction_checksum_lag), so it is the same on every game.
    unsigned prediction = 0, drain_remaining = 0;
    uint64_t main_next = 1, receive_next = 1;
    bool predicting = false, draining = false;
    bool failed = false;
    std::string error;
    std::map<uint64_t, Inputs> bundles;
    std::map<uint64_t, std::array<uint8_t, 2>> sent;
    std::map<uint64_t, uint64_t> hashes;
    bool fail(const std::string& message) { error = message; failed = true; web_relay_close(); return false; }
    // Wait (suspending this stack) for every player to reach the race.
    bool connect(unsigned requested, const Admission& admission, unsigned expected_players) {
        const char* room = getenv("MKDD_NET_ROOM_ID");
        if (!room || strlen(room) != 32) return fail("Online races in the browser need a room");
        // "rb": this game races with rollback; the relay checks every player's game agrees
        char hello[176];
        snprintf(hello, sizeof(hello), "{\"t\":\"join\",\"id\":\"%s\",\"slot\":%u,\"admission\":\"%s\",\"rb\":%u}",
                 room, requested, hex(admission.data(), admission.size()).c_str(), prediction ? 1u : 0u);
        web_relay_open("net", hello);
        const auto until = std::chrono::steady_clock::now() + std::chrono::seconds(150);
        for (;;) {
            unsigned players = 0, got_slot = 0, got_delay = 0;
            std::string why;
            const int state = web_relay_state(players, got_slot, got_delay, why);
            if (state < 0) return fail(why.empty() ? "Could not join the race" : why);
            if (state > 0) {
                if (got_slot != requested) return fail("The race changed the reserved room slot");
                if (got_delay != delay) return fail("The race changed the negotiated input delay");
                if (players < 2 || players > kMaxPeers || (expected_players && players != expected_players))
                    return fail("Invalid player count");
                slot = got_slot; count = players;
                fprintf(stderr, "[net] browser relay: slot %u of %u, input delay %u\n", slot, count, delay);
                return true;
            }
            if (std::chrono::steady_clock::now() > until) return fail("Timed out waiting for the other players");
            web_sleep_ms(20);
        }
    }
    // Move whatever the relay has sent into `bundles`.
    bool pump() {
        uint8_t m[64];
        for (;;) {
            const int n = web_relay_recv(m, sizeof(m));
            if (n == 0) return true;
            if (n < 0) {
                unsigned a, b, c; std::string why;
                web_relay_state(a, b, c, why);
                return fail(why.empty() ? "Host disconnected or input timed out" : why);
            }
            if (n != 45 || m[0] != 2) return fail("Invalid input bundle");
            const uint64_t tick = get(m + 1, 4), hash = get(m + 5, 8);
            const auto mine = sent.find(tick);
            const auto own_hash = hashes.find(tick);
            if (mine == sent.end() || own_hash == hashes.end()) return fail("Host sent an input bundle out of order");
            if (hash != own_hash->second) return fail("Host tick or state checksum mismatch");
            Inputs inputs{};
            memcpy(inputs.data(), m + 13, inputs.size());
            if (inputs[slot * 2] != mine->second[0] || inputs[slot * 2 + 1] != mine->second[1])
                return fail("Host changed the local input contribution");
            sent.erase(mine);
            hashes.erase(own_hash);
            bundles[tick] = inputs;
        }
    }
};

PeerLink::PeerLink() : p(new Impl) {}
PeerLink::~PeerLink() { web_relay_close(); }
unsigned PeerLink::slot() const { return p->slot; }
unsigned PeerLink::players() const { return p->count; }
const std::string& PeerLink::error() const { return p->error; }
bool PeerLink::input_delay(unsigned ticks) {
    if (p->count || ticks > 12) return p->fail("Input delay must be 0..12 before connecting");
    p->delay = ticks;
    return true;
}
bool PeerLink::prediction_window(unsigned ticks) {
    if (p->count || !ticks || ticks > 30) return p->fail("Prediction window must be 1..30 before connecting");
    p->prediction = ticks;
    return true;
}
bool PeerLink::local_mesh(bool enabled) { return enabled ? p->fail("The local mesh adapter is not available in the browser") : true; }
// The ticks the lockstep part already sent ahead (its input delay) arrive as bundles first.
bool PeerLink::drain_startup(uint64_t tick, Inputs& out) {
    if (p->failed || !p->prediction || !p->delay || p->predicting) return false;
    if (!p->draining) { p->draining = true; p->drain_remaining = p->delay; p->main_next = p->next; }
    if (!p->drain_remaining || tick != p->main_next) return p->fail("Non-sequential startup drain");
    const auto until = std::chrono::steady_clock::now() + std::chrono::seconds(30);
    for (;;) {
        if (!p->pump()) return false;
        auto found = p->bundles.find(tick);
        if (found != p->bundles.end()) {
            out = found->second;
            p->bundles.erase(found);
            ++p->main_next; --p->drain_remaining;
            return true;
        }
        if (std::chrono::steady_clock::now() > until) return p->fail("Startup drain timed out");
        web_sleep_ms(0);
    }
}
bool PeerLink::submit_prediction(uint64_t tick, uint64_t hash, const uint8_t local[2], unsigned delay, unsigned lead) {
    if (p->failed || !p->prediction || !p->count || delay > 16 || lead > 16) return false;
    if (!p->predicting) {
        if (p->delay && (!p->draining || p->drain_remaining)) return p->fail("Buffered startup inputs must be drained before prediction");
        if (!p->draining) p->main_next = p->next;
        p->receive_next = p->main_next;
        p->predicting = true;
    }
    if (tick != p->main_next || p->main_next - p->receive_next >= p->prediction)
        return p->fail("Non-sequential or over-window predicted input");
    uint8_t m[15];
    m[0] = 1;
    put(m + 1, tick, 4);
    put(m + 5, hash, 8);
    m[13] = local[0]; m[14] = local[1];
    p->sent[tick] = {local[0], local[1]};
    p->hashes[tick] = hash;
    web_relay_send(m, sizeof(m));
    ++p->main_next;
    return true;
}
PeerLink::Poll PeerLink::poll_prediction(uint64_t& tick, Inputs& out, Pacing* pacing) {
    if (p->failed || !p->prediction) return Poll::Failed;
    if (!p->pump()) return Poll::Failed;
    if (!p->predicting) return Poll::Pending;   // nothing sent ahead yet (as peer_link.cpp)
    auto found = p->bundles.find(p->receive_next);
    if (found == p->bundles.end()) return Poll::Pending;
    tick = found->first; out = found->second;
    if (pacing) *pacing = Pacing{};
    p->bundles.erase(found);
    ++p->receive_next;
    return Poll::Ready;
}
void PeerLink::start_worker() {}
bool PeerLink::host(const std::string&, unsigned players, uint64_t, const Admission* admissions) {
    if (p->failed || p->count) return p->fail("Session already initialized or failed");
    if (!admissions) return p->fail("Online races in the browser need a room");
    if (players < 2 || players > kMaxPeers) return p->fail("Expected a supported peer count");
    return p->connect(0, admissions[0], players);
}
bool PeerLink::join(const std::string&, uint64_t, unsigned requested_slot, const Admission* admission) {
    if (p->failed || p->count) return p->fail("Session already initialized or failed");
    if (!admission || requested_slot == 0 || requested_slot >= kMaxPeers) return p->fail("Invalid room admission configuration");
    return p->connect(requested_slot, *admission, 0);
}
bool PeerLink::exchange(uint64_t tick, uint64_t hash, const uint8_t local[2], Inputs& out) {
    if (p->failed) return false;
    if (!p->count || tick != p->next) return p->fail("Non-sequential input tick");
    ++p->next;
    // This tick's input is played `delay` ticks from now, so the relay has that long to
    // gather everyone's before anyone has to wait for it.
    const uint64_t target = tick + p->delay;
    uint8_t m[15];
    m[0] = 1;
    put(m + 1, target, 4);
    put(m + 5, hash, 8);
    m[13] = local[0]; m[14] = local[1];
    p->sent[target] = {local[0], local[1]};
    p->hashes[target] = hash;
    web_relay_send(m, sizeof(m));
    if (tick <= p->delay) { out = {}; return p->pump(); }
    const auto until = std::chrono::steady_clock::now() + std::chrono::seconds(30);
    for (;;) {
        if (!p->pump()) return false;
        auto found = p->bundles.find(tick);
        if (found != p->bundles.end()) {
            out = found->second;
            p->bundles.erase(found);
            return true;
        }
        if (std::chrono::steady_clock::now() > until) return p->fail("Buffered peer input timed out");
        web_sleep_ms(0);
    }
}
bool PeerLink::exchange_sync(uint64_t tick, uint64_t hash, const uint8_t local[2], Inputs& out) {
    return exchange(tick, hash, local, out);
}
}
#endif  // __EMSCRIPTEN__
