// Discord names and profile pictures over the other players' karts in an online race,
// in the browser build. Each player's game knows who drives which kart from the room's
// launch (MKDD_NET_NAMES / MKDD_NET_DISCORD, in roster order like MKDD_NET_TAGS); the
// picture comes from the page (Module.kartAvatar writes /avatars/<id>.rgba, see
// classic_avatar in classic_production.inc).
//
// Where to draw: on the guest thread, each race frame, every kart's head (its body's
// position plus a little of its up axis) is put through the local player's camera
// (KartCam's view matrix, race.cpp) into view space. The renderer's frame hook picks the
// frame's main perspective projection (the one most draws use: the course and the karts)
// and the picture's aspect. The settings layer's ImGui overlay then projects each head to
// the window and draws a round picture with the name under it, for karts close enough.
#include "race_names.h"
#if defined(__EMSCRIPTEN__) || defined(GCN_PAGE_HOST)
#include "race.h"
#include "runtime.h"
#include "desktop_settings.h"
#include "gx/texture.h"
#include "imgui.h"
#ifdef __EMSCRIPTEN__
#include <GLES3/gl3.h>
#include <emscripten.h>
#define KART_AVATAR_DIR std::string("/avatars/")
#else
// the armeniabot PC app's build: the page writes the pictures beside the game (page_host.cpp)
#include "gx/gl.h"
#include "web/web.h"
#define emscripten_get_now web_now_ms
#define KART_AVATAR_DIR page_host_dir("avatars")
#endif
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <map>
#include <mutex>
#include <string>
#include <strings.h>
#include <cctype>
#include <vector>

extern "C" bool mkdd_online_pause_open();

namespace {
#ifdef __EMSCRIPTEN__
EM_JS(void, race_avatar_wanted, (const char* id), { if (Module.kartAvatar) Module.kartAvatar(UTF8ToString(id)); });
#else
void race_avatar_wanted(const char* id) { page_host_hook("kartAvatar", id); }
#endif

struct Rider { std::string name, id; };
// Who rides in each of the 8 karts, from the launch environment (as online_tags.cpp reads
// MKDD_NET_TAGS).
const std::vector<Rider>* riders() {
    static std::vector<Rider> karts[8];
    static bool read = false, any = false;
    if (read) return any ? karts : nullptr;
    read = true;
    const char* names = getenv("MKDD_NET_NAMES"), *ids = getenv("MKDD_NET_DISCORD");
    const char* seats = getenv("MKDD_NET_SEATS"), *layout = getenv("MKDD_NET_LAYOUT"), *map = getenv("MKDD_NET_KART_MAP");
    if (!names || !ids || !seats) return nullptr;
    std::vector<std::string> n, d;
    for (std::string s = names, part;; ) { const auto bar = s.find('|'); n.push_back(s.substr(0, bar)); if (bar == std::string::npos) break; s = s.substr(bar + 1); }
    for (std::string s = ids;; ) { const auto comma = s.find(','); d.push_back(s.substr(0, comma)); if (comma == std::string::npos) break; s = s.substr(comma + 1); }
    const bool shared = layout && !strcmp(layout, "coop"), mixed = layout && !strcmp(layout, "mixed") && map && strlen(map) == 16;
    const char* digits = "0123456789abcdef";
    for (size_t slot = 0; slot < strlen(seats) && slot < n.size(); ++slot) {
        const char* digit = strchr(digits, seats[slot]);
        if (!digit) continue;
        const unsigned seat = unsigned(digit - digits);
        const unsigned kart = mixed ? unsigned(map[seat] - '0') : shared ? seat / 2 : seat;
        if (kart >= 8) continue;
        Rider r{n[slot], slot < d.size() ? d[slot] : std::string()};
        if (r.name.empty() && r.id.empty()) continue;
        karts[kart].push_back(r);
        any = true;
    }
    return any ? karts : nullptr;
}

// ---- the minimap's faces --------------------------------------------------------------
// Character ids 1..20 (the game's order, as the room's roster uses them) and their face
// pictures in Race2D.arc.
const char* const kFaces[20] = {"baby_mario", "baby_luigi", "pata", "noko", "peach", "daisy", "mario", "luigi", "wario",
    "waluigi", "yoshi", "catherine", "donky", "diddy", "koopa", "koopa_jr", "kinopio", "kinopico", "teresa", "pakkun"};
// character id -> the Discord id of the player riding with it (from MKDD_NET_ROSTER).
const std::map<unsigned, std::string>& face_owners() {
    static std::map<unsigned, std::string> owners;
    static bool read = false;
    if (read) return owners;
    read = true;
    const auto* who = riders();
    const char* roster = getenv("MKDD_NET_ROSTER");
    if (!who || !roster || strlen(roster) != 48) return owners;
    auto byte = [&](unsigned i) { unsigned v = 0; sscanf(roster + 2 * i, "%2x", &v); return v; };
    for (unsigned kart = 0; kart < 8; ++kart) {
        const auto& rs = who[kart];
        if (rs.empty()) continue;
        const unsigned driver = byte(3 * kart + 1), partner = byte(3 * kart + 2);
        if (!rs[0].id.empty() && driver >= 1 && driver <= 20) owners[driver] = rs[0].id;
        const std::string& second = rs.size() > 1 && !rs[1].id.empty() ? rs[1].id : rs[0].id;
        if (!second.empty() && partner >= 1 && partner <= 20) owners[partner] = second;
    }
    return owners;
}
struct Face { uint32_t data, format, width, height; std::string id; unsigned tries = 0; bool done = false; };
std::vector<Face> faces;   // guest thread only
// The picture as a round badge on a W x H canvas (the shape of the picture the game
// draws there): a white ring with a dark edge, centred, see-through around it.
std::vector<uint32_t> badge(const std::vector<uint32_t>& px, int W = 64, int H = 64) {
    std::vector<uint32_t> out(size_t(W) * H, 0);
    const float R = std::min(W, H) * 0.5f, k = R / 32.0f, cx = W * 0.5f, cy = H * 0.5f;
    for (int y = 0; y < H; ++y) for (int x = 0; x < W; ++x) {
        const float dx = x + 0.5f - cx, dy = y + 0.5f - cy, d = std::sqrt(dx * dx + dy * dy) / k;   // in 64-pixel units
        uint32_t c;
        if (d <= 27.0f) {
            const int sx = std::clamp(int(32 + dx / k), 0, 63), sy = std::clamp(int(32 + dy / k), 0, 63);
            c = px[sy * 64 + sx] | 0xff000000u;
        } else if (d <= 30.0f) c = 0xffffffffu;
        else c = 0xff3a1f10u;   // ABGR in memory: a dark navy edge
        const float a = std::clamp((32.0f - d) * k, 0.0f, 1.0f);   // soft outer edge
        if (a <= 0) continue;
        out[size_t(y) * W + x] = (c & 0x00ffffffu) | (uint32_t(((c >> 24) & 255) * a) << 24);
    }
    return out;
}
void faces_tick() {
    for (auto& f : faces) {
        if (f.done) continue;
        if (f.tries == 0) race_avatar_wanted(f.id.c_str());
        if (f.tries++ % 30 || f.tries > 30 * 120) continue;   // look twice a second, for two minutes
        std::ifstream file(KART_AVATAR_DIR + f.id + ".rgba", std::ios::binary);
        uint32_t header[3]{};
        file.read((char*)header, sizeof(header));
        if (!file || header[0] != 0x31414752 || header[1] != 64 || header[2] != 64) continue;
        std::vector<uint32_t> px(64 * 64);
        file.read((char*)px.data(), px.size() * 4);
        if (!file) continue;
        // a square canvas for the faces; the map's markers keep their own shape, drawn sharper
        int W = 64, H = 64;
        if (f.width != f.height) { const unsigned m = std::max(f.width, f.height); W = std::max(8u, 128 * f.width / m); H = std::max(8u, 128 * f.height / m); }
        f.done = gx::texture_set_external_format(f.data, f.format, f.width, f.height, W, H, badge(px, W, H));
        fprintf(stderr, "[race-faces] %s picture over %08x: %s\n", f.id.c_str(), f.data, f.done ? "drawn" : "refused");
        f.done = true;
    }
}

struct Head { unsigned kart; float v[3]; };
std::mutex lock;
std::vector<Head> heads;          // newest race frame's, in the camera's view space
float proj[6] = {0};              // the frame's main perspective projection
float aspect = 4.0f / 3.0f;       // the picture's shape
bool live = false;

float rd(uint32_t a) { const uint32_t u = mem_r32(a); float f; memcpy(&f, &u, 4); return f; }
bool in_ram(uint32_t a, uint32_t size) { return a >= 0x80000000u && a + size <= 0x80000000u + RAM_SIZE && !(a & 3); }

// The pictures, as GL textures, made on the render thread when first drawn.
GLuint upload(const uint32_t* px) {
    GLuint t = 0;
    glGenTextures(1, &t);
    glBindTexture(GL_TEXTURE_2D, t);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA, 64, 64, 0, GL_RGBA, GL_UNSIGNED_BYTE, px);
    return t;
}
// An animated picture: every frame is uploaded once, then only which one is drawn changes.
struct Picture { GLuint tex = 0; unsigned tries = 0; std::vector<GLuint> frames; std::vector<uint32_t> ms; };
std::map<std::string, Picture> pictures;
GLuint picture(const std::string& id) {
    if (id.empty()) return 0;
    auto& p = pictures[id];
    if (!p.frames.empty()) return p.frames[mkdd::avatar_frame_now(p.ms)];
    if (p.tex) return p.tex;
    if (p.tries == 0) race_avatar_wanted(id.c_str());
    if (p.tries++ % 30 || p.tries > 30 * 60) return 0;   // look twice a second, for a minute
    std::ifstream file(KART_AVATAR_DIR + id + ".rgba", std::ios::binary);
    uint32_t header[3]{};
    file.read((char*)header, sizeof(header));
    if (!file || header[0] != 0x31414752 || header[1] != 64 || header[2] != 64) return 0;
    std::vector<uint32_t> px(64 * 64);
    file.read((char*)px.data(), px.size() * 4);
    if (!file) return 0;
    p.tex = upload(px.data());
    std::vector<std::vector<uint32_t>> frames;
    if (mkdd::avatar_frames(id, frames, p.ms)) {
        for (const auto& f : frames) p.frames.push_back(upload(f.data()));
        return p.frames[mkdd::avatar_frame_now(p.ms)];
    }
    return p.tex;
}

ImFont* font = nullptr;
bool font_tried = false;
const uint32_t kColours[8] = {0xff4242, 0x46e238, 0x3894ff, 0xffc838, 0xb26dff, 0xff79d7, 0x48efff, 0xff9c38};

// MKDD_RACE_NAMES_DEMO=<discord id>: two made-up karts in front of the camera, to see the
// drawing without a race (the browser test uses it).
void demo() {
    static const char* id = getenv("MKDD_RACE_NAMES_DEMO");
    if (!id || !*id) return;
    static bool set = false;
    if (!set) {
        set = true;
        const std::string seats = "01", names = std::string("Benpaq|Friendly Racer"), ids = std::string(id) + ",42";
        setenv("MKDD_NET_SEATS", seats.c_str(), 0); setenv("MKDD_NET_NAMES", names.c_str(), 0); setenv("MKDD_NET_DISCORD", ids.c_str(), 0);
    }
    const float t = float(emscripten_get_now() / 1000.0);
    live = true;
    heads = {Head{0, {-260.0f + 120.0f * std::sin(t), 60.0f, -900.0f}}, Head{1, {420.0f, 40.0f, -2900.0f + 400.0f * std::sin(t * 0.7f)}}};
    const float cot = 1.0f / std::tan(0.5f * 1.0f);   // a 57 degree view
    proj[0] = cot / aspect; proj[1] = 0; proj[2] = cot; proj[3] = 0; proj[4] = -1; proj[5] = -10;
}

bool overlay_active() {
    std::lock_guard<std::mutex> g(lock);
    demo();
    if (!live || heads.empty() || proj[0] == 0) return false;
    if (!font_tried) {
        font_tried = true;
        const char* art = getenv("MKDD_MENU_ART");
        const std::string path = std::string(art ? art : "assets/classic") + "/RacingSansOne-Regular.ttf";
        if (FILE* f = fopen(path.c_str(), "rb")) { fclose(f); font = ImGui::GetIO().Fonts->AddFontFromFileTTF(path.c_str(), 28.0f); }
    }
    return true;
}

ImU32 rgba(uint32_t rgb, float a) { return IM_COL32((rgb >> 16) & 255, (rgb >> 8) & 255, rgb & 255, int(255 * a)); }

void overlay_draw(float W, float H) {
    std::vector<Head> list; float p[6]; float shape;
    { std::lock_guard<std::mutex> g(lock); list = heads; memcpy(p, proj, sizeof(p)); shape = aspect; }
    const auto* who = riders();
    if (!who) return;
    // the picture, letterboxed in the window
    const float pw = std::min(W, H * shape), ph = pw / shape, ox = (W - pw) * 0.5f, oy = (H - ph) * 0.5f;
    // far ones first, so near ones are drawn over them
    std::sort(list.begin(), list.end(), [](const Head& a, const Head& b) { return a.v[2] < b.v[2]; });
    ImDrawList* dl = ImGui::GetForegroundDrawList();
    if (font) ImGui::PushFont(font, 0.0f);
    for (const auto& h : list) {
        const auto& rs = who[h.kart];
        if (rs.empty()) continue;
        const float dist = std::sqrt(h.v[0] * h.v[0] + h.v[1] * h.v[1] + h.v[2] * h.v[2]);
        constexpr float kNear = 2600.0f, kFar = 3600.0f;   // game units: 100 to the metre
        if (h.v[2] > -150.0f || dist > kFar) continue;     // behind the camera, or too far
        const float w = -h.v[2];
        const float nx = (p[0] * h.v[0] + p[1] * h.v[2]) / w, ny = (p[2] * h.v[1] + p[3] * h.v[2]) / w;
        if (nx < -1.2f || nx > 1.2f || ny < -1.2f || ny > 1.4f) continue;
        const float sx = ox + (nx * 0.5f + 0.5f) * pw, sy = oy + (0.5f - ny * 0.5f) * ph;
        const float alpha = dist < kNear ? 1.0f : 1.0f - (dist - kNear) / (kFar - kNear);
        const float scale = std::clamp(1100.0f / std::max(dist, 1.0f), 0.6f, 1.15f) * (ph / 720.0f);
        const float r = 28.0f * scale;
        // the pictures side by side (two riders share a kart), the names under them
        const float gap = r * 0.3f, total = rs.size() * 2 * r + (rs.size() - 1) * gap;
        float cx = sx - total * 0.5f + r;
        const float cy = sy - r;
        std::string label;
        for (const auto& rider : rs) {
            dl->AddCircleFilled(ImVec2(cx, cy), r + 3 * scale, rgba(kColours[h.kart % 8], alpha), 32);
            if (GLuint t = picture(rider.id))
                dl->AddImageRounded((ImTextureID)(intptr_t)t, ImVec2(cx - r, cy - r), ImVec2(cx + r, cy + r), ImVec2(0, 0), ImVec2(1, 1), rgba(0xffffff, alpha), r);
            else
                dl->AddCircleFilled(ImVec2(cx, cy), r, rgba(0x13254a, alpha), 32);
            if (!label.empty()) label += " & ";
            label += rider.name.empty() ? "?" : rider.name;
            cx += 2 * r + gap;
        }
        const float size = 25.0f * scale * (font ? 1.0f : 0.8f);
        const ImVec2 ts = ImGui::CalcTextSize(label.c_str());
        const float k = size / ImGui::GetFontSize(), tw = ts.x * k, th = ts.y * k;
        const float tx = sx - tw * 0.5f, ty = cy + r + 5 * scale;
        dl->AddRectFilled(ImVec2(tx - 7 * scale, ty - 2 * scale), ImVec2(tx + tw + 7 * scale, ty + th + 2 * scale), rgba(0x07133a, 0.78f * alpha), 8 * scale);
        dl->AddText(nullptr, size, ImVec2(tx + 1.5f * scale, ty + 1.5f * scale), rgba(0x000000, 0.7f * alpha), label.c_str());
        dl->AddText(nullptr, size, ImVec2(tx, ty), rgba(0xfff1bd, alpha), label.c_str());
    }
    if (font) ImGui::PopFont();
}

const bool installed = [] {
    desktop_settings_set_overlay(overlay_active, overlay_draw);
    return true;
}();
}  // namespace

namespace mkdd {
bool avatar_frames(const std::string& id, std::vector<std::vector<uint32_t>>& frames, std::vector<uint32_t>& ms) {
    std::ifstream file(KART_AVATAR_DIR + id + ".anim", std::ios::binary);
    uint32_t head[4]{};
    file.read((char*)head, sizeof(head));
    if (!file || head[0] != 0x32414752 || head[1] != 64 || head[2] != 64 || head[3] < 2 || head[3] > 64) return false;
    ms.assign(head[3], 0);
    file.read((char*)ms.data(), ms.size() * 4);
    frames.assign(head[3], std::vector<uint32_t>(64 * 64));
    for (auto& f : frames) file.read((char*)f.data(), f.size() * 4);
    if (!file) { frames.clear(); ms.clear(); return false; }
    for (auto& t : ms) t = std::clamp<uint32_t>(t, 20, 10000);
    return true;
}
size_t avatar_frame_now(const std::vector<uint32_t>& ms) {
    uint64_t total = 0;
    for (auto t : ms) total += t;
    if (!total) return 0;
    uint64_t at = uint64_t(emscripten_get_now()) % total;
    for (size_t i = 0; i < ms.size(); ++i) { if (at < ms[i]) return i; at -= ms[i]; }
    return 0;
}
void face_add(uint32_t resource, const std::string& id) {
    const uint32_t data = resource + mem_r32(resource + 28);
    const unsigned format = mem_r8(resource), w = mem_r16(resource + 2), h = mem_r16(resource + 4);
    if (!in_ram(data & ~3u, 64) || !w || !h || w > 256 || h > 256) return;
    for (auto& f : faces) if (f.data == data) { f = Face{data, format, w, h, id}; return; }
    faces.push_back(Face{data, format, w, h, id});
}
std::string squash(const char* s) { std::string out; for (; *s; ++s) if (*s != '_') out += char(tolower((unsigned char)*s)); return out; }
// The minimap draws each kart's small face (32x32, its own file in Race2D.arc, loaded by
// the race's screen, not by name through fn_801CF5E4). Race2D.arc sits whole in RAM
// (JKRMemArchive), so its RARC header is before the face that was just loaded: list its
// files there and take, for each player's character, the smaller pictures named after it
// ("koopa_jr" -> "koopajr...", the face's own format, smaller than the face).
void minimap_faces(uint32_t face_resource) {
    uint32_t hdr = 0;
    for (uint32_t a = face_resource & ~31u, n = 0; n < (8u << 20) / 32 && a > 0x80000020u; a -= 32, ++n)
        if (mem_r32(a) == 0x52415243 && mem_r32(a + 8) == 0x20 && a + mem_r32(a + 4) > face_resource) { hdr = a; break; }
    if (!hdr) return;
    const uint32_t size = mem_r32(hdr + 4), info = hdr + 0x20;
    if (!in_ram(hdr, size) || !in_ram(info, 0x20)) return;
    const uint32_t data_base = hdr + 0x20 + mem_r32(hdr + 0xc), entries = info + mem_r32(info + 0xc), count = mem_r32(info + 8);
    const uint32_t strings = info + mem_r32(info + 0x14), strings_size = mem_r32(info + 0x10);
    if (count > 4096 || !in_ram(entries, count * 0x14) || !in_ram(strings & ~3u, strings_size)) return;
    struct File { std::string name; uint32_t resource; };
    std::vector<File> files;
    bool found_face = false;
    for (uint32_t i = 0; i < count; ++i) {
        const uint32_t e = entries + i * 0x14;
        if (!(mem_r8(e + 4) & 1)) continue;   // a folder
        const uint32_t name_at = mem_r16(e + 6);
        if (name_at >= strings_size) continue;
        std::string name;
        for (uint32_t k = name_at; k < strings_size && mem_r8(strings + k) && name.size() < 64; ++k) name += char(mem_r8(strings + k));
        const uint32_t res = data_base + mem_r32(e + 8);
        if (res == face_resource) found_face = true;
        if (name.size() > 4 && !strcasecmp(name.c_str() + name.size() - 4, ".bti") && in_ram(res, 32)) files.push_back({name.substr(0, name.size() - 4), res});
    }
    if (!found_face) { fprintf(stderr, "[race-faces] Race2D.arc at %08x: its files do not match, no minimap pictures\n", hdr); return; }
    for (const auto& [character, id] : face_owners()) {
        const std::string key = squash(kFaces[character - 1]);
        uint32_t face = 0;
        for (const auto& f : files) if (squash(f.name.c_str()) == key) face = f.resource;
        if (!face) continue;
        for (const auto& f : files) {
            const std::string n = squash(f.name.c_str());
            if (f.resource == face || n.compare(0, key.size(), key)) continue;
            bool longer = false;   // "koopa" must not take "koopajr..."
            for (const char* other : kFaces) { const auto o = squash(other); if (o.size() > key.size() && !n.compare(0, o.size(), o)) longer = true; }
            if (longer || mem_r8(f.resource) != mem_r8(face) || mem_r16(f.resource + 2) >= mem_r16(face + 2)) continue;
            const uint32_t data = f.resource + mem_r32(f.resource + 28);
            bool known = false;
            for (const auto& had : faces) if (had.data == data && had.id == id) known = true;
            if (known) continue;   // every face of the race lands here: once is enough
            fprintf(stderr, "[race-faces] minimap %s: %s at %08x\n", id.c_str(), f.name.c_str(), f.resource);
            face_add(f.resource, id);
        }
    }
}
void race_face_loaded(const std::string& path, uint32_t resource) {
    const auto& owners = face_owners();
    if (owners.empty() || !in_ram(resource, 32)) return;
    for (const auto& [character, id] : owners) {
        if (path != std::string("timg/") + kFaces[character - 1] + ".bti") continue;
        face_add(resource, id);
        minimap_faces(resource);
        return;
    }
}
void race_marker_composed(unsigned kart, uint32_t data, unsigned width, unsigned height) {
    const auto* who = riders();
    if (!who || kart >= 8 || who[kart].empty() || who[kart][0].id.empty() || !in_ram(data & ~3u, 64)) return;
    for (auto& f : faces) if (f.data == data) { f = Face{data, 6, width, height, who[kart][0].id}; return; }
    faces.push_back(Face{data, 6, width, height, who[kart][0].id});   // 6: RGBA8, as online_tags.cpp makes them
}
void race_names_guest_tick() {
    faces_tick();
    const auto race = race_read();
    // each small picture drawn in an online race, once, in the log (where the minimap's are)
    gx::texture_trace_small(race.exists && !race.demo && riders() != nullptr);
    std::vector<Head> found;
    bool now = race.exists && !race.demo && race.screens == 1 && race.phase == kRunning && race.run_state != 0 && !race.paused &&
               !mkdd_online_pause_open() && riders();
    if (now) {
        const uint32_t ctrl = mem_r32(0x803CC588), mgr = mem_r32(0x803CB7E8);
        const uint32_t info = in_ram(mgr, 0x40) ? mem_r32(mgr + 0x38) : 0;
        const uint32_t cam = in_ram(ctrl, 0x220) ? mem_r32(ctrl + 0x200) : 0;
        const unsigned karts = in_ram(info, 0x20) ? mem_r16(info + 0x1c) : 0;
        if (!in_ram(cam, 0x294) || karts > 8) now = false;
        else {
            float v[3][4];
            for (int i = 0; i < 3; i++) for (int j = 0; j < 4; j++) v[i][j] = rd(cam + 0x80 + (i * 4 + j) * 4);
            const uint32_t mine = mem_r32(cam);
            for (unsigned k = 0; k < karts; ++k) {
                const uint32_t body = mem_r32(ctrl + 0xa0 + 4 * k);
                if (!in_ram(body, 0x140) || body == mine) continue;
                float m[3][4];
                for (int i = 0; i < 3; i++) for (int j = 0; j < 4; j++) m[i][j] = rd(body + 0x110 + (i * 4 + j) * 4);
                // a little above the riders' heads: along the kart's own up axis
                const float lift = 210.0f;
                const float w[3] = {m[0][3] + m[0][1] * lift, m[1][3] + m[1][1] * lift, m[2][3] + m[2][1] * lift};
                Head h{k, {0, 0, 0}};
                bool ok = true;
                for (int i = 0; i < 3; i++) {
                    h.v[i] = v[i][0] * w[0] + v[i][1] * w[1] + v[i][2] * w[2] + v[i][3];
                    ok = ok && std::isfinite(h.v[i]);
                }
                if (ok) found.push_back(h);
            }
        }
    }
    std::lock_guard<std::mutex> g(lock);
    live = now;
    heads.swap(found);
}

void race_names_frame(const gx::Batch& b, float picture_aspect) {
    // the perspective projection most of this frame's draws use
    std::map<std::vector<float>, unsigned> uses;
    for (const auto& c : b.cmds) {
        if (c.type != gx::CmdType::Draw || c.state >= b.states.size()) continue;
        const auto& st = b.states[c.state];
        if (st.proj[6] != 0.0f || st.proj[0] == 0.0f) continue;   // orthographic, or none
        uses[std::vector<float>(st.proj, st.proj + 6)] += 1;
    }
    const std::vector<float>* best = nullptr; unsigned most = 0;
    for (const auto& [p, n] : uses) if (n > most) { most = n; best = &p; }
    std::lock_guard<std::mutex> g(lock);
    aspect = picture_aspect;
    if (best) memcpy(proj, best->data(), sizeof(proj));
}
}  // namespace mkdd
#else
namespace mkdd {
bool avatar_frames(const std::string&, std::vector<std::vector<uint32_t>>&, std::vector<uint32_t>&) { return false; }
size_t avatar_frame_now(const std::vector<uint32_t>&) { return 0; }
void race_names_guest_tick() {}
void race_names_frame(const gx::Batch&, float) {}
void race_face_loaded(const std::string&, uint32_t) {}
void race_marker_composed(unsigned, uint32_t, unsigned, unsigned) {}
}  // namespace mkdd
#endif
