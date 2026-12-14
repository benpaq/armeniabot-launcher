// The armeniabot PC app's build (GCN_PAGE_HOST, 2026-12-14): the browser build's online side
// (web.h: the page's room service, its race relay, starting over, the page's hooks) on a PC
// build. The bot's own Mario Kart page runs in a window of the app's and does for this game
// what it does for mkdd.wasm in a browser; this file carries the game's half to it over a
// local TCP line. Everything else (threads, drawing, sound, the disc, saves) is the PC build's.
//
// MKDD_BRIDGE=<port>:<key>  the app's line on 127.0.0.1 (the game says the key first)
// MKDD_PAGE_FILES=<folder>  where the page writes files for the game (avatars/<id>.rgba ...)
//
// Messages, both ways: [u32 length][u8 type][payload], little-endian, length counts type+payload.
//   game -> app  'h' key | 'S' u32 call, path \0 body | 'O' path \0 hello | 'W' bytes | 'X'
//                'G' name \0 arg | 'L' KEY=VALUE lines (the game then exits)
//   app -> game  's' u32 call, i32 status, body | 'r' i32 state, u32 players, slot, delay, error
//                'm' bytes (a relay message) | 'q' (quit now)
#if defined(GCN_PAGE_HOST) && !defined(__EMSCRIPTEN__)
#include "web.h"
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <map>
#include <mutex>
#include <string>
#include <thread>
#include <vector>
#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <winsock2.h>
#include <ws2tcpip.h>
typedef SOCKET sock_t;
static const sock_t kNoSock = INVALID_SOCKET;
static void sock_close(sock_t s) { closesocket(s); }
#else
#include <arpa/inet.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <sys/socket.h>
#include <unistd.h>
typedef int sock_t;
static const sock_t kNoSock = -1;
static void sock_close(sock_t s) { close(s); }
#endif

extern char** environ;

namespace {
struct Call { bool done = false; int status = 0; std::string body; };
struct Relay {
    int state = -1;   // none yet
    unsigned players = 0, slot = 0, delay = 0;
    std::string error;
    std::deque<std::vector<uint8_t>> queue;
};

std::mutex m;                 // everything below
std::condition_variable cv;   // anything arrived
std::mutex send_lock;
sock_t sock = kNoSock;
bool tried = false, lost = false;
std::map<int, Call> calls;
int next_call = 1;
Relay relay;
unsigned relay_gen = 0;       // relay links opened so far (an answer for an older one is dropped)

void put32(std::string& s, uint32_t v) { for (int i = 0; i < 4; ++i) s += char((v >> (8 * i)) & 255); }
uint32_t get32(const uint8_t* p) { return uint32_t(p[0]) | uint32_t(p[1]) << 8 | uint32_t(p[2]) << 16 | uint32_t(p[3]) << 24; }

bool send_all(const char* data, size_t n) {
    while (n) {
        const int k = send(sock, data, int(n > 65536 ? 65536 : n), 0);
        if (k <= 0) return false;
        data += k; n -= size_t(k);
    }
    return true;
}
void say(char type, const std::string& payload) {
    std::string msg;
    put32(msg, uint32_t(payload.size() + 1));
    msg += type;
    msg += payload;
    std::lock_guard<std::mutex> g(send_lock);
    if (sock == kNoSock) return;
    if (!send_all(msg.data(), msg.size())) fprintf(stderr, "[page-host] the app's line is gone\n");
}

void lose(const char* why) {
    std::lock_guard<std::mutex> g(m);
    if (lost) return;
    lost = true;
    fprintf(stderr, "[page-host] %s\n", why);
    for (auto& [id, c] : calls) if (!c.done) { c.done = true; c.status = 0; c.body = "{\"error\":\"service-unavailable\"}"; }
    if (relay.state >= 0) { relay.state = -1; if (relay.error.empty()) relay.error = "The connection to the race closed."; }
    cv.notify_all();
}

void on_message(char type, const uint8_t* p, size_t n) {
    if (type == 'q') {
        fprintf(stderr, "[page-host] the app asked the game to close\n");
        fflush(stderr); fflush(stdout);
        _Exit(0);
    }
    std::lock_guard<std::mutex> g(m);
    if (type == 's' && n >= 8) {
        auto it = calls.find(int(get32(p)));
        if (it != calls.end()) { it->second.status = int(get32(p + 4)); it->second.body.assign((const char*)p + 8, n - 8); it->second.done = true; }
    } else if (type == 'r' && n >= 20) {
        if (get32(p) != relay_gen) return;   // (for a link that's been closed since)
        const int state = int(get32(p + 4));
        relay.players = get32(p + 8); relay.slot = get32(p + 12); relay.delay = get32(p + 16);
        if (state < 0 && relay.error.empty()) relay.error.assign((const char*)p + 20, n - 20);
        if (relay.state >= 0 || state < 0) relay.state = state;
    } else if (type == 'm' && n >= 4) {
        if (get32(p) != relay_gen) return;
        relay.queue.emplace_back(p + 4, p + n);
    }
    cv.notify_all();
}

void reader() {
    std::vector<uint8_t> buf;
    uint8_t chunk[65536];
    for (;;) {
        const int k = recv(sock, (char*)chunk, sizeof(chunk), 0);
        if (k <= 0) { lose("the app's line closed"); return; }
        buf.insert(buf.end(), chunk, chunk + k);
        size_t at = 0;
        while (buf.size() - at >= 5) {
            const uint32_t len = get32(buf.data() + at);
            if (len < 1 || len > (64u << 20)) { lose("bad message on the app's line"); return; }
            if (buf.size() - at < 4 + size_t(len)) break;
            on_message(char(buf[at + 4]), buf.data() + at + 5, len - 1);
            at += 4 + len;
        }
        buf.erase(buf.begin(), buf.begin() + at);
    }
}

// The line, opened the first time anything needs it. Without MKDD_BRIDGE (the game started on
// its own) there is none: online play then answers "service-unavailable", as a page without
// a service would.
bool line() {
    {
        std::lock_guard<std::mutex> g(m);
        if (tried) return sock != kNoSock && !lost;
        tried = true;
    }
    const char* bridge = getenv("MKDD_BRIDGE");
    const char* colon = bridge ? strchr(bridge, ':') : nullptr;
    if (!colon) { fprintf(stderr, "[page-host] no MKDD_BRIDGE: online play is off\n"); return false; }
#ifdef _WIN32
    WSADATA wsa;
    WSAStartup(MAKEWORD(2, 2), &wsa);
#endif
    sock_t s = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    sockaddr_in a{};
    a.sin_family = AF_INET;
    a.sin_port = htons((unsigned short)atoi(bridge));
    a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    if (s == kNoSock || connect(s, (sockaddr*)&a, sizeof(a)) != 0) {
        if (s != kNoSock) sock_close(s);
        fprintf(stderr, "[page-host] could not reach the app on port %d\n", atoi(bridge));
        std::lock_guard<std::mutex> g(m);
        lost = true;
        return false;
    }
    int one = 1;
    setsockopt(s, IPPROTO_TCP, TCP_NODELAY, (const char*)&one, sizeof(one));
    { std::lock_guard<std::mutex> g(send_lock); sock = s; }
    say('h', colon + 1);
    std::thread(reader).detach();
    fprintf(stderr, "[page-host] on the app's line\n");
    return true;
}
const bool opened_early = [] { if (getenv("MKDD_BRIDGE")) line(); return true; }();
}  // namespace

void page_host_hook(const char* name, const char* arg) {
    if (!line()) return;
    say('G', std::string(name) + '\0' + (arg ? arg : ""));
}
std::string page_host_dir(const char* name) {
    const char* base = getenv("MKDD_PAGE_FILES");
    std::string dir = base && *base ? base : ".";
    if (dir.back() != '/' && dir.back() != '\\') dir += '/';
    return dir + name + '/';
}

double web_now_ms() {
    using namespace std::chrono;
    return duration<double, std::milli>(steady_clock::now().time_since_epoch()).count();
}
// A wait on a game thread: 0 waits only until something comes from the app (at most 1 ms).
void web_sleep_ms(double ms) {
    if (ms >= 1) { std::this_thread::sleep_for(std::chrono::microseconds(int64_t(ms * 1000))); return; }
    std::unique_lock<std::mutex> g(m);
    const size_t queued = relay.queue.size();
    cv.wait_for(g, std::chrono::milliseconds(1), [&] { return relay.queue.size() != queued || lost; });
}

int web_service_start(const std::string& path, const std::string& body) {
    int id;
    {
        std::lock_guard<std::mutex> g(m);
        id = next_call++;
        calls[id] = Call{};
    }
    if (!line()) {
        std::lock_guard<std::mutex> g(m);
        calls[id] = Call{true, 0, "{\"error\":\"service-unavailable\"}"};
        return id;
    }
    std::string payload;
    put32(payload, uint32_t(id));
    payload += path; payload += '\0'; payload += body;
    say('S', payload);
    return id;
}
bool web_service_poll(int id, int& status, std::string& body) {
    std::lock_guard<std::mutex> g(m);
    auto it = calls.find(id);
    if (it == calls.end()) { status = 0; body = "{\"error\":\"service-unavailable\"}"; return true; }
    if (!it->second.done) return false;
    status = it->second.status; body = std::move(it->second.body);
    calls.erase(it);
    return true;
}
std::string web_service_call(const std::string& path, const std::string& body, int& status) {
    const int id = web_service_start(path, body);
    std::string reply;
    for (;;) {
        if (web_service_poll(id, status, reply)) return reply;
        std::unique_lock<std::mutex> g(m);
        cv.wait_for(g, std::chrono::milliseconds(20));
    }
}

void web_relay_open(const std::string& path, const std::string& hello) {
    unsigned gen;
    {
        std::lock_guard<std::mutex> g(m);
        gen = ++relay_gen;
        relay = Relay{};
        relay.state = 0;
    }
    if (!line()) { std::lock_guard<std::mutex> g(m); relay.state = -1; relay.error = "This game was started without the app: no race connection."; return; }
    std::string payload;
    put32(payload, gen);
    payload += path; payload += '\0'; payload += hello;
    say('O', payload);
}
int web_relay_state(unsigned& players, unsigned& slot, unsigned& delay, std::string& error) {
    std::lock_guard<std::mutex> g(m);
    players = relay.players; slot = relay.slot; delay = relay.delay;
    // queued input still counts while it lasts: the race can finish what arrived
    const int s = relay.state < 0 && !relay.queue.empty() ? 1 : relay.state;
    if (s < 0) error = relay.error.empty() ? "No race connection." : relay.error;
    return s;
}
void web_relay_send(const void* data, size_t size) {
    unsigned gen;
    { std::lock_guard<std::mutex> g(m); if (relay.state < 0) return; gen = relay_gen; }
    std::string payload;
    put32(payload, gen);
    payload.append((const char*)data, size);
    say('W', payload);
}
int web_relay_recv(void* data, size_t size) {
    std::lock_guard<std::mutex> g(m);
    if (relay.queue.empty()) return relay.state < 0 ? -1 : 0;
    auto msg = std::move(relay.queue.front());
    relay.queue.pop_front();
    if (msg.size() > size) return -1;
    memcpy(data, msg.data(), msg.size());
    return int(msg.size());
}
void web_relay_close() {
    unsigned gen;
    {
        std::lock_guard<std::mutex> g(m);
        if (relay.state == -1 && relay.queue.empty() && relay.error.empty()) return;   // none open
        gen = relay_gen;
        relay = Relay{};
        ++relay_gen;
    }
    std::string payload;
    put32(payload, gen);
    say('X', payload);
}

// Starting over (into a race, or back to the room after one): the browser build hands the
// page its whole environment and the page starts the next game; here the app does, with the
// page deciding, and this game ends now.
void web_relaunch() {
    std::string env;
    for (char** e = environ; e && *e; ++e) {
        if (strncmp(*e, "GCN_DISC_OVERLAY=", 17) && strncmp(*e, "MKDD_BRIDGE=", 12)) { env += *e; env += '\n'; }
    }
    if (line()) {
        say('L', env);
        fprintf(stderr, "[page-host] starting over: the app starts the next game\n");
    } else fprintf(stderr, "[page-host] starting over needs the app\n");
    fflush(stderr); fflush(stdout);
    // (give the line a moment to carry it, then go: an exit with the game's threads running
    // can crash in teardown, so none is done)
    std::this_thread::sleep_for(std::chrono::milliseconds(150));
    _Exit(0);
}
#endif  // GCN_PAGE_HOST && !__EMSCRIPTEN__
