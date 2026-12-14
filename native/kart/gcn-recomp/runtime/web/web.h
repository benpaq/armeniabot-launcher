// Browser (Emscripten) support: execution stacks switched with JSPI, the main loop's
// hand-offs with the guest, and the disc image read from the page.
#pragma once
#include <cstddef>
#include <cstdint>

// Laid out for gcn_web.js: keep the fields and their order.
struct WebCoro {
    int32_t started = 0;   // 0 until its first activation
    uint32_t sp = 0;       // shadow stack pointer while suspended
    uint32_t base = 0;     // top of its shadow stack (stacks grow down)
    uint32_t limit = 0;    // bottom of its shadow stack
    void (*fn)() = nullptr;
};

void web_coro_root(WebCoro* c);                                     // the stack main() runs on
void web_coro_init(WebCoro* c, void* shadow, size_t bytes, void (*fn)());
void web_coro_switch(WebCoro* from, WebCoro* to);                    // returns when switched back to
size_t web_coro_shadow_bytes();
void web_coro_forget(WebCoro* c);                                   // a stack that will never run again

// The guest runs on its own stacks; the page's main loop runs on main()'s. The guest hands
// control back whenever it would have waited on another host thread or on the wall clock:
// the main loop then renders, lets the browser draw, and resumes it.
void threads_web_yield();   // guest side (defined in threads.cpp)
bool threads_web_run();     // main loop: run the guest until it yields; false before boot
bool threads_web_on_guest();
// Wait, on the guest, until `ready()` holds, yielding to the main loop between checks.
template <class F> inline void web_guest_wait_until(F ready) { while (!ready()) threads_web_yield(); }

void web_frame_wait();                  // main loop: until the browser's next animation frame
void web_sleep_ms(double ms);
int web_max_width();                    // the page's cap on the drawing size (0: none)           // main loop: give the browser `ms` (0: just one turn)
// Set by the guest (clock_pace) when it is ahead of the wall clock: host_ns() to resume at.
extern uint64_t g_web_pace_until;
extern int64_t g_web_ahead_ns;     // how far the game is ahead of the wall clock (cpu.cpp pacing)
// Once a second: how fast the game runs (1 = full speed), frames shown, the share of the
// second spent working (busy), of which running the game's own code (game; the rest is
// drawing and events), and GPU read-backs (each one stalls). Shown by the page.
void web_stats(double speed, double fps, double busy, double game, double readbacks, double skipped, double switches, int sound_dry, int sound_cut);
extern uint64_t g_web_switches;         // stack switches so far (guest threads and hand-offs)
int web_draw_every();                   // the page's drawing rate: 1 every frame, 2 every other
double web_now_ms();
// Disc image chosen in the page (Module.gcnDisc, a Blob). Reads suspend the calling stack.
bool web_disc_present();
uint64_t web_disc_size();
bool web_disc_read(uint64_t offset, void* dst, uint32_t len);
// Saves: written to the in-memory file system, persisted to the browser in the background.
void web_saves_dirty();

// ---- Online play (the page provides the service; see gcn_web.js) ----
#include <string>
// A request to the page's online service (Module.gcnService: a URL relative to the page,
// sent with Module.gcnServiceHeaders). Start it, then poll; a poll that returns true has
// filled in the HTTP status (0: no answer at all) and the body.
int web_service_start(const std::string& path, const std::string& body);
bool web_service_poll(int id, int& status, std::string& body);
// The same, waited for. Suspends the calling stack (guest or main loop), never the page.
std::string web_service_call(const std::string& path, const std::string& body, int& status);
// One live link to the page's relay (Module.gcnRelay: a WebSocket URL relative to the page).
// `hello` is the first (text) message. State: 0 waiting, 1 started (players, slot, delay
// filled in), -1 failed (error filled in). Binary messages queue until received.
void web_relay_open(const std::string& path, const std::string& hello);
int web_relay_state(unsigned& players, unsigned& slot, unsigned& delay, std::string& error);
void web_relay_send(const void* data, size_t size);
int web_relay_recv(void* data, size_t size);   // bytes, 0 when none queued, -1 failed
void web_relay_close();
// Start the game again with this environment (all of it, as KEY=VALUE lines): what a
// native build does by launching itself again. Never returns.
[[noreturn]] void web_relaunch();

// ---- The armeniabot PC app's build (GCN_PAGE_HOST, page_host.cpp) ----
// A Windows build whose online side is the bot's own page, in a window of the app's: the
// online functions above go over a local line to the app (MKDD_BRIDGE=<port>:<key>), which
// hands them to the page and its answers back. These two are its only additions.
#if defined(GCN_PAGE_HOST) && !defined(__EMSCRIPTEN__)
// What the browser build calls Module.<name>(arg): kartStage, kartLibrary, kartTrack, kartAvatar.
void page_host_hook(const char* name, const char* arg);
// The folder the page writes files for the game into (MKDD_PAGE_FILES/<name>/, e.g. the
// players' pictures), with a slash at the end.
std::string page_host_dir(const char* name);
#ifdef _WIN32
// (the browser build's setenv/unsetenv, which Windows calls _putenv_s)
#include <stdlib.h>
static inline int gcn_setenv(const char* key, const char* value, int overwrite) {
    if (!overwrite && getenv(key)) return 0;
    return _putenv_s(key, value);
}
static inline int gcn_unsetenv(const char* key) { return _putenv_s(key, ""); }
#define setenv gcn_setenv
#define unsetenv gcn_unsetenv
#endif
#endif
