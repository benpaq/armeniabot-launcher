#ifdef __EMSCRIPTEN__
#include "web.h"
#include <emscripten.h>
#include <emscripten/stack.h>
#include <cstdlib>

extern "C" {
void gcn_coro_switch_js(WebCoro* from, WebCoro* to);
void gcn_frame_wait_js();
void gcn_sleep_js(double ms);
int gcn_max_width_js();
void gcn_stats_js(double speed, double fps, double busy, double game, double readbacks, double skipped, double switches, int sound_dry, int sound_cut);
int gcn_draw_every_js();
int gcn_disc_present_js();
double gcn_disc_size_js();
int gcn_disc_read_js(double offset, void* dst, uint32_t len);
void gcn_saves_dirty_js();
void gcn_coro_forget_js(WebCoro* c);
int gcn_service_start_js(const char* path, const char* body);
char* gcn_service_poll_js(int id, int* status);
void gcn_relay_open_js(const char* path, const char* hello);
char* gcn_relay_state_js(int* state, int* players, int* slot, int* delay);
void gcn_relay_send_js(const void* data, int size);
int gcn_relay_recv_js(void* data, int size);
void gcn_relay_close_js();
int gcn_relaunch_js(const char* env);
void gcn_halt_js();

// Entered from JS (gcn_web.js) on a fresh stack: a JSPI export, see CMakeLists.txt.
EMSCRIPTEN_KEEPALIVE void gcn_coro_entry(WebCoro* c) { c->fn(); }
}

size_t web_coro_shadow_bytes() { return 4u << 20; }

void web_coro_root(WebCoro* c) {
    c->started = 1;
    c->base = (uint32_t)emscripten_stack_get_base();
    c->limit = (uint32_t)emscripten_stack_get_end();
}

void web_coro_init(WebCoro* c, void* shadow, size_t bytes, void (*fn)()) {
    c->started = 0;
    c->limit = (uint32_t)(uintptr_t)shadow;
    c->base = (uint32_t)(((uintptr_t)shadow + bytes) & ~(uintptr_t)15);
    c->sp = c->base;
    c->fn = fn;
}

void web_coro_switch(WebCoro* from, WebCoro* to) { g_web_switches++; gcn_coro_switch_js(from, to); }
void web_coro_forget(WebCoro* c) { gcn_coro_forget_js(c); }
void web_frame_wait() { gcn_frame_wait_js(); }
void web_sleep_ms(double ms) { gcn_sleep_js(ms); }
int web_max_width() { return gcn_max_width_js(); }
void web_stats(double speed, double fps, double busy, double game, double readbacks, double skipped, double switches, int sound_dry, int sound_cut) { gcn_stats_js(speed, fps, busy, game, readbacks, skipped, switches, sound_dry, sound_cut); }
uint64_t g_web_switches = 0;
int web_draw_every() { return gcn_draw_every_js(); }
uint64_t g_web_pace_until = 0;
int64_t g_web_ahead_ns = 0;
double web_now_ms() { return emscripten_get_now(); }
bool web_disc_present() { return gcn_disc_present_js() != 0; }
uint64_t web_disc_size() { return (uint64_t)gcn_disc_size_js(); }
bool web_disc_read(uint64_t offset, void* dst, uint32_t len) { return gcn_disc_read_js((double)offset, dst, len) != 0; }
void web_saves_dirty() { gcn_saves_dirty_js(); }

int web_service_start(const std::string& path, const std::string& body) { return gcn_service_start_js(path.c_str(), body.c_str()); }
bool web_service_poll(int id, int& status, std::string& body) {
    int code = 0;
    char* text = gcn_service_poll_js(id, &code);
    if (!text) return false;
    body = text;
    free(text);
    status = code;
    return true;
}
std::string web_service_call(const std::string& path, const std::string& body, int& status) {
    const int id = web_service_start(path, body);
    std::string reply;
    while (!web_service_poll(id, status, reply)) web_sleep_ms(4);
    return reply;
}
void web_relay_open(const std::string& path, const std::string& hello) { gcn_relay_open_js(path.c_str(), hello.c_str()); }
int web_relay_state(unsigned& players, unsigned& slot, unsigned& delay, std::string& error) {
    int state = 0, p = 0, s = 0, d = 0;
    char* text = gcn_relay_state_js(&state, &p, &s, &d);
    if (text) { error = text; free(text); }
    players = (unsigned)p; slot = (unsigned)s; delay = (unsigned)d;
    return state;
}
void web_relay_send(const void* data, size_t size) { gcn_relay_send_js(data, (int)size); }
int web_relay_recv(void* data, size_t size) { return gcn_relay_recv_js(data, (int)size); }
void web_relay_close() { gcn_relay_close_js(); }
extern char** environ;
void web_relaunch() {
    std::string env;
    // a disc overlay (disc_overlay.cpp) is for one run only: the page gives it again if wanted
    for (char** e = environ; e && *e; ++e) { if (strncmp(*e, "GCN_DISC_OVERLAY=", 17)) { env += *e; env += '\n'; } }
    // The page either starts a new game in itself (this one stops here for good, so it
    // can be thrown away), or reloads.
    if (gcn_relaunch_js(env.c_str())) gcn_halt_js();
    for (;;) web_sleep_ms(1000);  // the page reloads
}
#endif  // __EMSCRIPTEN__
