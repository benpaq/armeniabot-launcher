// Disc overlay: files that stand in for files on the disc, for one run of the game (custom
// tracks). GCN_DISC_OVERLAY names a pack; the disc image itself is never changed.
//
// The pack (little-endian), built by the bot from a track's zip:
//   "KCP1", u32 header_size, u32 files, u32 pokes, u32 regs, u32 skips
//   files: char path[120] (from the disc root, NUL padded), u32 offset (in the pack), u32 size
//   pokes: u32 address, u32 value      -- words written to RAM once the DOL is loaded
//   regs:  u32 pc, u32 reg, u32 value  -- "li reg,imm" at pc loads value instead (patches.txt)
//   skips: u32 pc                      -- the "bl" at pc is not made (patches.txt)
//   then the files' bytes.
// Each replaced file's FST entry is pointed at OVERLAY_BASE + its offset in the pack, past
// the end of any disc, and iso_read serves those offsets from the pack.
#include "runtime.h"
#include "recomp.h"
#include "platform.h"
#include <string>
#include <vector>
#include <cctype>
#include <algorithm>

namespace {
constexpr uint64_t OVERLAY_BASE = 0xC0000000ull;
constexpr uint32_t OVERLAY_MAX = 0x30000000u;   // 768 MB of pack at most
PlatFile* g_pack;
uint32_t g_pack_size;
struct Reg { uint32_t pc, reg, value; };
std::vector<Reg> g_regs;
std::vector<uint32_t> g_skips;

uint32_t le32(const uint8_t* p) { return p[0] | (p[1] << 8) | (p[2] << 16) | ((uint32_t)p[3] << 24); }
uint32_t be32(const uint8_t* p) { return ((uint32_t)p[0] << 24) | (p[1] << 16) | (p[2] << 8) | p[3]; }
void wbe32(uint8_t* p, uint32_t v) { p[0] = v >> 24; p[1] = v >> 16; p[2] = v >> 8; p[3] = v; }
std::string lower(std::string s) { for (auto& ch : s) ch = (char)tolower((unsigned char)ch); return s; }

// Full path ("course/luigi.arc") of every file entry in the FST at fst.
void fst_walk(uint8_t* fst, uint32_t fst_size, std::vector<std::pair<std::string, uint32_t>>& out) {
    if (fst_size < 12) return;
    const uint32_t count = be32(fst + 8);
    if (!count || (uint64_t)count * 12 > fst_size) return;
    const char* names = (const char*)fst + count * 12;
    const uint32_t names_size = fst_size - count * 12;
    struct Dir { uint32_t end; std::string path; };
    std::vector<Dir> dirs{{count, ""}};
    for (uint32_t i = 1; i < count; i++) {
        while (dirs.size() > 1 && i >= dirs.back().end) dirs.pop_back();
        const uint8_t* e = fst + i * 12;
        const uint32_t name_off = be32(e) & 0xFFFFFF;
        if (name_off >= names_size) return;
        std::string name(names + name_off, strnlen(names + name_off, names_size - name_off));
        std::string path = dirs.back().path + lower(name);
        if (e[0] & 1) dirs.push_back({be32(e + 8), path + "/"});
        else out.push_back({path, i});
    }
}
}

// boot_load: after the FST is in RAM, before the game starts.
void disc_overlay_apply(uint32_t fst_addr, uint32_t fst_size) {
    const char* path = getenv("GCN_DISC_OVERLAY");
    if (!path || !*path) return;
    g_pack = plat_open_read(path);
    if (!g_pack) fatal("cannot open the disc overlay %s", path);
    uint8_t head[24];
    if (!plat_read_at(g_pack, 0, head, sizeof(head)) || memcmp(head, "KCP1", 4) != 0) fatal("%s is not a disc overlay", path);
    const uint32_t header_size = le32(head + 4), nfiles = le32(head + 8), npokes = le32(head + 12),
                   nregs = le32(head + 16), nskips = le32(head + 20);
    if (header_size > (1u << 20) || nfiles > 256 || npokes > 256 || nregs > 256 || nskips > 1024 ||
        24ull + nfiles * 128ull + npokes * 8ull + nregs * 12ull + nskips * 4ull > header_size)
        fatal("disc overlay %s: bad header", path);
    std::vector<uint8_t> h(header_size);
    if (!plat_read_at(g_pack, 0, h.data(), header_size)) fatal("disc overlay %s: cannot read", path);
    const uint8_t* p = h.data() + 24;

    std::vector<std::pair<std::string, uint32_t>> files;
    fst_walk(mem_ptr(fst_addr), fst_size, files);
    for (uint32_t i = 0; i < nfiles; i++, p += 128) {
        std::string want = lower(std::string((const char*)p, strnlen((const char*)p, 120)));
        const uint32_t off = le32(p + 120), size = le32(p + 124);
        if ((off & 31) || (uint64_t)off + size > OVERLAY_MAX || off < header_size) fatal("disc overlay: bad file %s", want.c_str());
        g_pack_size = std::max(g_pack_size, off + size);
        bool found = false;
        for (auto& [name, entry] : files) {
            if (name != want) continue;
            uint8_t* e = mem_ptr(fst_addr + entry * 12);
            wbe32(e + 4, (uint32_t)(OVERLAY_BASE + off));
            wbe32(e + 8, size);
            found = true;
            break;
        }
        LOG(LOG_OS, "disc overlay: %s %s (%u bytes)", found ? "replaces" : "has no disc file for", want.c_str(), size);
        if (!found) fprintf(stderr, "[overlay] no disc file %s: left out\n", want.c_str());
    }
    for (uint32_t i = 0; i < npokes; i++, p += 8) {
        const uint32_t a = le32(p), v = le32(p + 4);
        if (a < 0x80003100 || a >= 0x81800000 || (a & 3)) fatal("disc overlay: bad poke %08X", a);
        mem_w32(a, v);
    }
    for (uint32_t i = 0; i < nregs; i++, p += 12) g_regs.push_back({le32(p), le32(p + 4), le32(p + 8)});
    for (uint32_t i = 0; i < nskips; i++, p += 4) g_skips.push_back(le32(p));
    fprintf(stderr, "[overlay] %u files, %u pokes, %u register loads, %u calls left out\n", nfiles, npokes, nregs, nskips);
}

// iso_read: offsets past OVERLAY_BASE are the pack's.
bool disc_overlay_read(uint64_t offset, void* dst, uint32_t len, bool* ok) {
    if (!g_pack || offset < OVERLAY_BASE) return false;
    const uint64_t at = offset - OVERLAY_BASE;
    uint8_t* out = (uint8_t*)dst;
    memset(out, 0, len);
    // reads are rounded up to 32 bytes: the last one can run past the pack's end
    const uint32_t have = at >= g_pack_size ? 0 : (uint32_t)std::min<uint64_t>(len, g_pack_size - at);
    *ok = !have || plat_read_at(g_pack, at, out, have);
    return true;
}

// patches.txt hooks (see recomp.h). Each checks that the instruction is the one expected,
// so a pack made for another version of the game changes nothing.
extern "C" void gcn_patch_reg(CPU* c, uint32_t pc) {
    for (const auto& r : g_regs) {
        if (r.pc != pc || r.reg > 31) continue;
        const uint32_t ins = mem_r32(pc);
        if ((ins >> 26) == 14 && ((ins >> 16) & 31) == 0 && ((ins >> 21) & 31) == r.reg) c->r[r.reg] = r.value;
    }
}
extern "C" int gcn_patch_skip(uint32_t pc) {
    for (uint32_t s : g_skips)
        if (s == pc) return (mem_r32(pc) & 0xFC000003u) == 0x48000001u;
    return 0;
}
