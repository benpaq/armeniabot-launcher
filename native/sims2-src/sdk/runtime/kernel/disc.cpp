#include "kernel/disc.h"

#include <algorithm>
#include <cctype>
#include <cstring>

#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#elif defined(__EMSCRIPTEN__)
#include <list>
#include <unordered_map>
extern "C" {
// the page's disc image (web/sims2_web.js): its size, and an awaited read of it
double xw_disc_size_js();
int xw_disc_read_js(uint32_t lo, uint32_t hi, void* dst, uint32_t len);
}
#else
#include <fcntl.h>
#include <unistd.h>
#endif

namespace kernel {

namespace {

constexpr uint32_t kSector = 2048;
// the game partition: at the start of an xiso, past the video partition of a whole original Xbox disc dump
constexpr uint64_t kPartitions[] = {0, 0x18300000};
// volume descriptor, sector 32 of the partition: magic, root table sector and size, FILETIME, magic again at +0x7EC
constexpr uint32_t kVolume = 32 * kSector;
constexpr char kMagic[] = "MICROSOFT*XBOX*MEDIA";
constexpr size_t kMagicSize = sizeof(kMagic) - 1;
// A folder is a table of entries in a binary tree: +0 left and +2 right entry (in 4-byte units, 0 for none),
// +4 sector, +8 size, +0xC attributes (0x10 folder), +0xD name length, +0xE name. A table of 0xFF is empty.
constexpr uint32_t kEntryHead = 0xE;
constexpr uint8_t kFolder = 0x10;
constexpr uint32_t kMaxTable = 16 << 20;

std::unique_ptr<Disc> g_mounted;

bool SameName(std::string_view a, std::string_view b) {
    return a.size() == b.size() && std::equal(a.begin(), a.end(), b.begin(), [](char x, char y) {
               return std::toupper(uint8_t(x)) == std::toupper(uint8_t(y));
           });
}

std::string Upper(std::string s) {
    for (char& c : s) c = char(std::toupper(uint8_t(c)));
    return s;
}

}  // namespace

Disc::~Disc() {
    if (file_ == -1) return;
#if defined(__EMSCRIPTEN__)
    return;
#elif defined(_WIN32)
    CloseHandle(HANDLE(file_));
#else
    close(int(file_));
#endif
}

#if defined(__EMSCRIPTEN__)
namespace {
// The browser reads the image in blocks it keeps: every read from the page is awaited (the whole
// module waits for it), so small reads come out of what an earlier one brought in.
constexpr uint32_t kBlock = 256 << 10;
constexpr size_t kKeep = 96;  // blocks, 24 MB
struct Block { std::vector<uint8_t> data; std::list<uint64_t>::iterator lru; };
std::unordered_map<uint64_t, Block> g_blocks;
std::list<uint64_t> g_lru;

uint32_t PageRead(uint64_t at, void* out, uint32_t len) {
    return uint32_t(std::max(0, xw_disc_read_js(uint32_t(at), uint32_t(at >> 32), out, len)));
}
const Block* CachedBlock(uint64_t index) {
    auto it = g_blocks.find(index);
    if (it != g_blocks.end()) {
        g_lru.splice(g_lru.begin(), g_lru, it->second.lru);
        return &it->second;
    }
    Block b;
    b.data.resize(kBlock);
    uint32_t got = PageRead(index * kBlock, b.data.data(), kBlock);
    if (!got) return nullptr;
    b.data.resize(got);
    if (g_blocks.size() >= kKeep) {
        g_blocks.erase(g_lru.back());
        g_lru.pop_back();
    }
    g_lru.push_front(index);
    b.lru = g_lru.begin();
    return &(g_blocks[index] = std::move(b));
}
}  // namespace

uint32_t Disc::ReadAt(uint64_t at, void* out, uint32_t len) const {
    uint8_t* dst = static_cast<uint8_t*>(out);
    // a big read goes straight through: streamed data is read once
    if (len >= kBlock) return PageRead(at, out, len);
    uint32_t done = 0;
    while (done < len) {
        uint64_t pos = at + done, index = pos / kBlock;
        const Block* b = CachedBlock(index);
        if (!b) break;
        uint32_t off = uint32_t(pos - index * kBlock);
        if (off >= b->data.size()) break;
        uint32_t n = std::min<uint32_t>(len - done, uint32_t(b->data.size()) - off);
        std::memcpy(dst + done, b->data.data() + off, n);
        done += n;
    }
    return done;
}
#else
// each read carries its own position, so threads reading at once do not queue on one handle
uint32_t Disc::ReadAt(uint64_t at, void* out, uint32_t len) const {
#ifdef _WIN32
    thread_local HANDLE event = CreateEventW(nullptr, TRUE, FALSE, nullptr);
    OVERLAPPED o{};
    o.Offset = DWORD(at);
    o.OffsetHigh = DWORD(at >> 32);
    o.hEvent = event;
    DWORD got = 0;
    if (!ReadFile(HANDLE(file_), out, len, nullptr, &o) && GetLastError() != ERROR_IO_PENDING) return 0;
    if (!GetOverlappedResult(HANDLE(file_), &o, &got, TRUE)) return 0;
    return got;
#else
    ssize_t got = pread(int(file_), out, len, off_t(at));
    return got > 0 ? uint32_t(got) : 0;
#endif
}
#endif

bool Disc::Open(const std::filesystem::path& path, std::string& error) {
    path_ = path;
#if defined(__EMSCRIPTEN__)
    file_ = xw_disc_size_js() > 0 ? 1 : -1;  // the page's image; the path only names it in logs
#elif defined(_WIN32)
    file_ = intptr_t(CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING, FILE_FLAG_OVERLAPPED, nullptr));
#else
    file_ = open(path.c_str(), O_RDONLY | O_CLOEXEC);  // review note: not inherited across Relaunch's execv
#endif
    if (file_ == -1) {
        error = "cannot open the file";
        return false;
    }
    for (uint64_t base : kPartitions) {
        uint8_t volume[kSector];
        if (ReadAt(base + kVolume, volume, kSector) != kSector || std::memcmp(volume, kMagic, kMagicSize) != 0 ||
            std::memcmp(volume + 0x7EC, kMagic, kMagicSize) != 0)
            continue;
        base_ = base;
        uint32_t sector, size;
        std::memcpy(&sector, volume + 0x14, 4);
        std::memcpy(&size, volume + 0x18, 4);
        std::memcpy(&time_, volume + 0x1C, 8);
        root_ = {{}, base + uint64_t(sector) * kSector, size, true, {}};
        if (!ReadDir(root_, 0)) {
            error = "its folders cannot be read";
            return false;
        }
        return true;
    }
    error = "no Xbox disc image";
    return false;
}

bool Disc::ReadDir(Entry& dir, int depth) {
    if (!dir.size) return true;
    if (depth > 32 || dir.size > kMaxTable) return false;
    std::vector<uint8_t> table(dir.size);
    if (ReadAt(dir.offset, table.data(), dir.size) != dir.size) return false;
    std::vector<bool> seen(dir.size / 4 + 1);
    std::vector<uint32_t> todo{0};
    while (!todo.empty()) {
        uint32_t at = todo.back();
        todo.pop_back();
        if (at + kEntryHead > dir.size || seen[at / 4]) continue;
        seen[at / 4] = true;
        uint16_t left, right;
        uint32_t sector, size;
        std::memcpy(&left, &table[at], 2);
        std::memcpy(&right, &table[at + 2], 2);
        if (left == 0xFFFF) continue;
        std::memcpy(&sector, &table[at + 4], 4);
        std::memcpy(&size, &table[at + 8], 4);
        uint8_t attributes = table[at + 0xC], length = table[at + 0xD];
        if (at + kEntryHead + length > dir.size) continue;
        if (left) todo.push_back(uint32_t(left) * 4);
        if (right) todo.push_back(uint32_t(right) * 4);
        dir.children.push_back({std::string(reinterpret_cast<const char*>(&table[at + kEntryHead]), length),
                                base_ + uint64_t(sector) * kSector, size, (attributes & kFolder) != 0, {}});
    }
    std::sort(dir.children.begin(), dir.children.end(),
              [](const Entry& a, const Entry& b) { return Upper(a.name) < Upper(b.name); });
    for (Entry& child : dir.children)
        if (child.dir && !ReadDir(child, depth + 1)) return false;
    return true;
}

const Disc::Entry* Disc::Find(const std::vector<std::string>& parts) const {
    std::vector<const Entry*> path{&root_};
    for (const std::string& part : parts) {
        if (part.empty() || part == ".") continue;
        if (part == "..") {
            if (path.size() > 1) path.pop_back();
            continue;
        }
        const Entry* dir = path.back();
        auto it = std::find_if(dir->children.begin(), dir->children.end(), [&](const Entry& e) { return SameName(e.name, part); });
        if (it == dir->children.end()) return nullptr;
        path.push_back(&*it);
    }
    return path.back();
}

const Disc::Entry* Disc::Find(std::string_view path) const {
    std::vector<std::string> parts;
    size_t s = 0;
    while (s <= path.size()) {
        size_t e = std::min(path.find('\\', s), path.size());
        parts.emplace_back(path.substr(s, e - s));
        s = e + 1;
    }
    return Find(parts);
}

uint32_t Disc::Read(const Entry& file, uint64_t pos, void* out, uint32_t len) const {
    if (file.dir || pos >= file.size) return 0;
    return ReadAt(file.offset + pos, out, uint32_t(std::min<uint64_t>(len, file.size - pos)));
}

bool Disc::Load(std::string_view path, std::vector<uint8_t>& out) const {
    const Entry* e = Find(path);
    if (!e || e->dir) return false;
    out.resize(e->size);
    return Read(*e, 0, out.data(), e->size) == e->size;
}

void MountDisc(std::unique_ptr<Disc> disc) { g_mounted = std::move(disc); }

const Disc* MountedDisc() { return g_mounted.get(); }

}  // namespace kernel
