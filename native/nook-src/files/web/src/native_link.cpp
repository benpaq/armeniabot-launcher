// The shared town's link in the armeniabot Activities app (Windows; NOOK_NATIVE_LINK). The browser build's game talks
// to its page through web_host.js; this build's game talks to the app instead, over a local TCP line, and the app
// passes everything on to the bot's own Animal Crossing page (running in a window of the app: src/native/nook.js and
// nook-preload.js in the app). So web_town.c is the same file in both builds, and the page does what it does on the
// web: the bot link, the town saves, the train's other towns, the HD pictures.
//
// The line (the same framing as the app's other native ports): "<OP> <length> <name>\n" then <length> bytes.
//   game -> app   H key          the first frame (ARMENIABOT_BRIDGE_KEY)
//                 S <bytes>      a town message for the bot (web_town.c's nook_town_send)
//                 E <json>       a town event for the page (ready, ach, autosave, conflict...)
//                 D              a save file was written (the page sends it to the bot)
//                 L <text>       a line for the log
//                 T <path>       an HD picture the game needs (name = request number)
//                 V <n>          the game's volumes (master | music << 8 | sfx << 16), when they change
//                 M <n>          a remerge's result (name = request number)
//                 Q <how>        the game is closing (window closed)
//   app -> game   B <bytes>      a town message from the bot
//                 O <on seat need>  the link's state
//                 C <seconds>    the town's clock, from this PC's
//                 W <m s f>      the page's volume sliders
//                 M <path>       remerge the save at path with the bot's newest town (name = request number)
//                 t              an HD picture is in (name = request number; body "1" ok, "0" failed)
//                 P <name\nrgba> a player of the town, for the tags over heads (name = seat; rgba 32 x 32, optional)
//                 N <name>       this player's Discord name (Rover's question)
//                 U <text>       a toast (the page's notes: "The town is saved on the bot." ...)
//                 F              come to the front
//                 X              close the game
#ifdef NOOK_NATIVE_LINK
#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <winsock2.h>
#include <ws2tcpip.h>
typedef SOCKET sock_t;
#define BAD_SOCK INVALID_SOCKET
#define close_sock closesocket
#else
#include <arpa/inet.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <sys/socket.h>
#include <unistd.h>
typedef int sock_t;
#define BAD_SOCK (-1)
#define close_sock ::close
#endif

#include <SDL3/SDL.h>
#include <aurora/aurora.h>
#include <aurora/imgui.h>

#include <algorithm>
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

#include "acgc/settings.hpp"

extern "C" {
extern int g_pc_running;
int web_town_remerge(const char* save_path);
void web_set_clock(int seconds);
void web_set_volume(int master, int music, int sfx);
int web_get_volume(void);
}

namespace {
struct Frame {
  char op;
  std::string name;
  std::vector<uint8_t> body;
};

sock_t s_sock = BAD_SOCK;
std::mutex s_sendMutex;
std::mutex s_inMutex;
std::deque<Frame> s_control;               // for the game's frame (main thread)
std::deque<std::vector<uint8_t>> s_town;   // town messages, for nook_town_recv
std::atomic<int> s_on{0}, s_seat{-1}, s_need{0}, s_connected{0};
std::string s_myName;
std::string s_latest;
int s_lastVolume = -1;
int s_frames = 0;

// HD pictures asked for by the texture workers
std::mutex s_texMutex;
std::condition_variable s_texCv;
std::map<int, int> s_texDone;   // request -> 1 ok / 0 failed
int s_texNext = 1;

// the tags over the other players' heads
struct Person {
  std::string name;
  std::vector<uint8_t> rgba;
  ImTextureID tex{};
  bool texMade = false;
};
std::map<int, Person> s_people;
std::vector<float> s_labels;
struct Toast {
  std::string text;
  double until;
};
std::deque<Toast> s_toasts;
double s_pillUntil = 0;

double now_s() {
  using namespace std::chrono;
  return duration<double>(steady_clock::now().time_since_epoch()).count();
}

bool send_all(const char* p, size_t n) {
  while (n > 0) {
    const int k = ::send(s_sock, p, static_cast<int>(std::min<size_t>(n, 1 << 20)), 0);
    if (k <= 0) return false;
    p += k;
    n -= static_cast<size_t>(k);
  }
  return true;
}

void send_frame(char op, const std::string& name, const void* data, size_t n) {
  if (!s_connected.load()) return;
  char head[96];
  const int h = std::snprintf(head, sizeof head, "%c %zu %s\n", op, n, name.empty() ? "-" : name.c_str());
  std::lock_guard lock{s_sendMutex};
  if (!send_all(head, static_cast<size_t>(h)) || (n && !send_all(static_cast<const char*>(data), n))) {
    s_connected = 0;
  }
}
void send_text(char op, const std::string& text, const std::string& name = {}) {
  send_frame(op, name, text.data(), text.size());
}

bool recv_all(char* p, size_t n) {
  while (n > 0) {
    const int k = ::recv(s_sock, p, static_cast<int>(std::min<size_t>(n, 1 << 20)), 0);
    if (k <= 0) return false;
    p += k;
    n -= static_cast<size_t>(k);
  }
  return true;
}

void reader() {
  std::string line;
  for (;;) {
    line.clear();
    char c;
    for (;;) {
      if (!recv_all(&c, 1)) goto gone;
      if (c == '\n') break;
      if (line.size() > 4096) goto gone;
      line.push_back(c);
    }
    {
      Frame f;
      if (line.size() < 3 || line[1] != ' ') goto gone;
      f.op = line[0];
      const size_t sp = line.find(' ', 2);
      const std::string len = line.substr(2, sp == std::string::npos ? std::string::npos : sp - 2);
      f.name = sp == std::string::npos ? std::string{} : line.substr(sp + 1);
      if (f.name == "-") f.name.clear();
      const size_t n = std::strtoull(len.c_str(), nullptr, 10);
      if (n > 64u * 1024 * 1024) goto gone;
      f.body.resize(n);
      if (n && !recv_all(reinterpret_cast<char*>(f.body.data()), n)) goto gone;
      if (f.op == 'B') {
        std::lock_guard lock{s_inMutex};
        s_town.push_back(std::move(f.body));
        // (positions can go; ground changes never: the same rule as the page's inbox)
        if (s_town.size() > 3000) {
          for (auto it = s_town.begin(); it != s_town.end(); ++it) {
            if (!it->empty() && (*it)[0] == 1) {
              s_town.erase(it);
              break;
            }
          }
        }
      } else if (f.op == 'O') {
        int on = 0, seat = -1, need = 0;
        std::string t(f.body.begin(), f.body.end());
        std::sscanf(t.c_str(), "%d %d %d", &on, &seat, &need);
        s_on = on;
        s_seat = seat;
        s_need = need;
      } else if (f.op == 't') {
        std::lock_guard lock{s_texMutex};
        s_texDone[std::atoi(f.name.c_str())] = (!f.body.empty() && f.body[0] == '1') ? 1 : 0;
        s_texCv.notify_all();
      } else if (f.op == 'N') {
        std::lock_guard lock{s_inMutex};
        s_myName.assign(f.body.begin(), f.body.end());
      } else {
        std::lock_guard lock{s_inMutex};
        s_control.push_back(std::move(f));
      }
    }
  }
gone:
  s_connected = 0;
  s_on = 0;
  {
    std::lock_guard lock{s_texMutex};
    s_texCv.notify_all();
  }
  // the app is gone (it closed, or crashed): the game can't keep the town in step any more
  std::lock_guard lock{s_inMutex};
  s_control.push_back(Frame{'X', "app", {}});
}

void connect_app() {
  const char* port = std::getenv("ARMENIABOT_BRIDGE_PORT");
  const char* key = std::getenv("ARMENIABOT_BRIDGE_KEY");
  if (const char* l = std::getenv("ARMENIABOT_NOOK_LATEST")) s_latest = l;
  if (!port || !key) return;
#ifdef _WIN32
  WSADATA wsa;
  if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0) return;
#endif
  s_sock = ::socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
  if (s_sock == BAD_SOCK) return;
  sockaddr_in a{};
  a.sin_family = AF_INET;
  a.sin_port = htons(static_cast<uint16_t>(std::atoi(port)));
  a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  if (::connect(s_sock, reinterpret_cast<sockaddr*>(&a), sizeof a) != 0) {
    close_sock(s_sock);
    s_sock = BAD_SOCK;
    return;
  }
  int one = 1;
  setsockopt(s_sock, IPPROTO_TCP, TCP_NODELAY, reinterpret_cast<const char*>(&one), sizeof one);
  s_connected = 1;
  send_text('H', key);
  std::thread(reader).detach();
}

struct Starter {
  Starter() { connect_app(); }
} s_starter;

void set_fullscreen(bool on) {
  auto& mode = acgc::settings().video.windowMode;
  if ((mode.get() != 0) != on) mode.set(on ? 1 : 0);
}
bool is_fullscreen() { return acgc::settings().video.windowMode.get() != 0; }

// the tags over the other players' heads (web_town.c gives [seat, x, y, depth] each; x and y from -1 to 1), the
// page's notes as toasts, and the FULL SCREEN pill (every port has one)
void draw_overlay() {
  if (!ImGui::GetCurrentContext()) return;
  ImGuiIO& io = ImGui::GetIO();
  const float W = io.DisplaySize.x, H = io.DisplaySize.y;
  if (W <= 0 || H <= 0) return;
  ImDrawList* dl = ImGui::GetForegroundDrawList();
  ImFont* font = ImGui::GetFont();
  const float fs = std::max(14.0f, H / 40.0f);
  for (size_t i = 0; i + 3 < s_labels.size(); i += 4) {
    const int seat = static_cast<int>(s_labels[i]);
    const float x = s_labels[i + 1], y = s_labels[i + 2], z = s_labels[i + 3];
    auto it = s_people.find(seat);
    if (it == s_people.end() || z <= 0) continue;
    Person& p = it->second;
    if (!p.texMade && p.rgba.size() == 32 * 32 * 4) {
      p.tex = aurora_imgui_add_texture(32, 32, p.rgba.data());
      p.texMade = true;
    }
    const float px = W / 2 + x * H * 2 / 3, py = H / 2 - y * H / 2;
    const ImVec2 ts = font->CalcTextSizeA(fs, 1e9f, 0, p.name.c_str());
    const float pic = p.texMade ? fs * 2.2f : 0;
    const float top = py - ts.y - 6 - pic;
    if (p.texMade) {
      const ImVec2 a{px - pic / 2, top}, b{px + pic / 2, top + pic};
      dl->AddImageRounded(p.tex, a, b, ImVec2{0, 0}, ImVec2{1, 1}, IM_COL32_WHITE, pic / 2);
      dl->AddCircle(ImVec2{px, top + pic / 2}, pic / 2, IM_COL32(255, 255, 255, 220), 0, 2.0f);
    }
    const ImVec2 t0{px - ts.x / 2 - 6, py - ts.y - 4}, t1{px + ts.x / 2 + 6, py};
    dl->AddRectFilled(t0, t1, IM_COL32(0, 0, 0, 140), 6.0f);
    dl->AddText(font, fs, ImVec2{px - ts.x / 2, py - ts.y - 2}, IM_COL32_WHITE, p.name.c_str());
  }
  const double t = now_s();
  while (!s_toasts.empty() && s_toasts.front().until < t) s_toasts.pop_front();
  if (!s_toasts.empty()) {
    const Toast& to = s_toasts.back();
    const ImVec2 ts = font->CalcTextSizeA(fs, W * 0.7f, W * 0.7f, to.text.c_str());
    const float bx = W / 2 - ts.x / 2, by = H - ts.y - fs * 3;
    dl->AddRectFilled(ImVec2{bx - 14, by - 10}, ImVec2{bx + ts.x + 14, by + ts.y + 10}, IM_COL32(20, 32, 24, 225), 10.0f);
    dl->AddText(font, fs, ImVec2{bx, by}, IM_COL32_WHITE, to.text.c_str(), nullptr, W * 0.7f);
  }
  // FULL SCREEN pill: top left, while the mouse moves (F11 or Alt+Enter work any time)
  if (io.MouseDelta.x != 0 || io.MouseDelta.y != 0) s_pillUntil = t + 2.5;
  if (t < s_pillUntil) {
    const char* label = is_fullscreen() ? "WINDOW" : "FULL SCREEN";
    const float pfs = std::max(13.0f, H / 52.0f);
    const ImVec2 ls = font->CalcTextSizeA(pfs, 1e9f, 0, label);
    const ImVec2 a{10, 10}, b{10 + ls.x + 24, 10 + ls.y + 12};
    const bool hover = io.MousePos.x >= a.x && io.MousePos.x <= b.x && io.MousePos.y >= a.y && io.MousePos.y <= b.y;
    dl->AddRectFilled(a, b, hover ? IM_COL32(60, 90, 60, 235) : IM_COL32(0, 0, 0, 160), (b.y - a.y) / 2);
    dl->AddText(font, pfs, ImVec2{a.x + 12, a.y + 6}, IM_COL32_WHITE, label);
    if (hover && ImGui::IsMouseClicked(ImGuiMouseButton_Left)) set_fullscreen(!is_fullscreen());
  }
}

void handle(Frame& f) {
  const std::string text(f.body.begin(), f.body.end());
  switch (f.op) {
  case 'C': web_set_clock(std::atoi(text.c_str())); break;
  case 'W': {
    int m = 80, mu = 100, sf = 100;
    std::sscanf(text.c_str(), "%d %d %d", &m, &mu, &sf);
    web_set_volume(m, mu, sf);
    s_lastVolume = web_get_volume();
    break;
  }
  case 'M': {
    const int r = web_town_remerge(text.c_str());
    send_text('M', std::to_string(r), f.name);
    break;
  }
  case 'P': {
    const int seat = std::atoi(f.name.c_str());
    if (f.body.empty()) {
      s_people.erase(seat);
      break;
    }
    const auto nl = std::find(f.body.begin(), f.body.end(), static_cast<uint8_t>('\n'));
    Person p;
    p.name.assign(f.body.begin(), nl);
    if (nl != f.body.end() && static_cast<size_t>(f.body.end() - nl - 1) == 32 * 32 * 4) p.rgba.assign(nl + 1, f.body.end());
    auto old = s_people.find(seat);
    if (old != s_people.end() && old->second.name == p.name && old->second.texMade && p.rgba == old->second.rgba) break;
    s_people[seat] = std::move(p);
    break;
  }
  case 'U': s_toasts.push_back(Toast{text, now_s() + 4.5}); if (s_toasts.size() > 4) s_toasts.pop_front(); break;
  case 'F':
    if (SDL_Window* w = aurora_get_window()) {
      SDL_RestoreWindow(w);
      SDL_RaiseWindow(w);
    }
    break;
  case 'X': g_pc_running = 0; break;
  default: break;
  }
}
} // namespace

extern "C" {
// ---- what web_town.c and the game call (web_host.js's functions in the browser build) ----
int nook_town_on(void) { return s_on.load(); }
int nook_town_need_save(void) { return s_need.load(); }
int nook_town_seat(void) { return s_seat.load(); }
int nook_town_debug_save(void) { return 0; }
void nook_town_debug_pos(float* out) { out[0] = out[1] = 0; }
void nook_town_send(const uint8_t* p, int n) {
  if (n > 0) send_frame('S', {}, p, static_cast<size_t>(n));
}
int nook_town_recv(uint8_t* p, int max) {
  std::lock_guard lock{s_inMutex};
  if (s_town.empty()) return 0;
  std::vector<uint8_t>& m = s_town.front();
  if (static_cast<int>(m.size()) > max) {
    s_town.pop_front();
    return -1;
  }
  const int n = static_cast<int>(m.size());
  std::memcpy(p, m.data(), m.size());
  s_town.pop_front();
  return n;
}
void nook_town_labels(const float* p, int n) { s_labels.assign(p, p + std::max(0, n)); }
void nook_town_event(const char* json) { send_text('E', json ? json : ""); }
// the player's Discord name for Rover's "what's your name?" (letters, digits and a few signs, padded with spaces)
int nook_my_name(uint8_t* out, int max) {
  std::string raw;
  {
    std::lock_guard lock{s_inMutex};
    raw = s_myName;
  }
  std::string name;
  for (char c : raw) {
    const bool ok = (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || std::strchr(" !%&'(),-.:<=>?@_", c);
    if (ok && c) name.push_back(c == '\t' ? ' ' : c);
  }
  while (!name.empty() && name.front() == ' ') name.erase(name.begin());
  if (static_cast<int>(name.size()) > max) name.resize(static_cast<size_t>(max));
  while (!name.empty() && name.back() == ' ') name.pop_back();
  if (name.empty()) return 0;
  for (int i = 0; i < max; i++) out[i] = i < static_cast<int>(name.size()) ? static_cast<uint8_t>(name[static_cast<size_t>(i)]) : ' ';
  return static_cast<int>(name.size());
}
void web_saves_dirty(void) { send_text('D', ""); }
void web_status(const char* text) { send_text('L', text ? text : ""); }
const char* nook_latest_path(void) { return s_latest.c_str(); }

// a texture worker needs an HD picture: the app gets it from the bot (and keeps it on disk); 1 = it's there
int nook_tex_fetch(const char* path) {
  if (!s_connected.load()) return 0;
  int id;
  {
    std::lock_guard lock{s_texMutex};
    id = s_texNext++;
  }
  send_text('T', path, std::to_string(id));
  std::unique_lock lock{s_texMutex};
  s_texCv.wait_for(lock, std::chrono::seconds(20), [id] { return s_texDone.count(id) || !s_connected.load(); });
  auto it = s_texDone.find(id);
  const int ok = it != s_texDone.end() ? it->second : 0;
  if (it != s_texDone.end()) s_texDone.erase(it);
  return ok;
}

// every frame, in the game's frame (aurora_main.cpp): the app's messages, the volumes, the overlay
void nook_native_frame(void) {
  std::deque<Frame> got;
  {
    std::lock_guard lock{s_inMutex};
    got.swap(s_control);
  }
  for (Frame& f : got) handle(f);
  if (++s_frames % 30 == 0 && s_connected.load()) {
    const int v = web_get_volume();
    if (v != s_lastVolume) {
      s_lastVolume = v;
      send_text('V', std::to_string(v));
    }
  }
  draw_overlay();
}

// keys every port has: F11 and Alt+Enter switch full screen; the window's close goes to the app first
void nook_native_event(const SDL_Event* e) {
  if (e->type == SDL_EVENT_KEY_DOWN && !e->key.repeat) {
    if (e->key.key == SDLK_F11 || (e->key.key == SDLK_RETURN && (e->key.mod & SDL_KMOD_ALT))) set_fullscreen(!is_fullscreen());
  }
}
void nook_native_quit(void) { send_text('Q', "window"); }
}
#endif
