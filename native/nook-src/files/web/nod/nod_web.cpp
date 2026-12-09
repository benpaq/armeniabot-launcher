// Web stand-in for nod (a Rust library): reads plain GameCube disc images
// (ISO/GCM, NKit ISO, and the compact image the page makes on import).
#include "nod.h"

#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

namespace {
std::string g_error;

uint32_t be32(const uint8_t* p) { return (uint32_t)p[0] << 24 | (uint32_t)p[1] << 16 | (uint32_t)p[2] << 8 | p[3]; }

enum class Kind { Disc, Partition, File };

struct Disc;
}  // namespace

struct NodHandle {
  Kind kind;
  Disc* disc = nullptr;     // for partition and file handles: shared disc
  bool ownsDisc = false;
  // file
  uint64_t base = 0, length = 0, pos = 0;
};

namespace {
struct Disc {
  NodDiscStream stream{};
  int64_t size = 0;
  int refs = 0;
  std::vector<uint8_t> boot, bi2, apploader, dol, fst;
  bool metaLoaded = false;
};

NodResult fail(NodResult r, const char* why) { g_error = why; return r; }

bool read_at(Disc* d, uint64_t off, void* out, size_t len) {
  uint8_t* o = (uint8_t*)out;
  while (len) {
    int64_t n = d->stream.read_at(d->stream.user_data, off, o, len);
    if (n <= 0) return false;
    off += (uint64_t)n; o += n; len -= (size_t)n;
  }
  return true;
}

void release(Disc* d) {
  if (--d->refs == 0) {
    if (d->stream.close) d->stream.close(d->stream.user_data);
    delete d;
  }
}

bool load_meta(Disc* d) {
  if (d->metaLoaded) return true;
  d->bi2.resize(0x2000);
  if (!read_at(d, 0x440, d->bi2.data(), d->bi2.size())) return false;
  uint8_t ah[0x20];
  if (!read_at(d, 0x2440, ah, sizeof ah)) return false;
  uint32_t alen = 0x20 + be32(ah + 0x14) + be32(ah + 0x18);
  d->apploader.resize(alen);
  if (!read_at(d, 0x2440, d->apploader.data(), alen)) return false;
  const uint8_t* b = d->boot.data();
  uint32_t dolOff = be32(b + 0x420), fstOff = be32(b + 0x424), fstLen = be32(b + 0x428);
  uint8_t dh[0x100];
  if (!read_at(d, dolOff, dh, sizeof dh)) return false;
  uint32_t dolLen = 0x100;
  for (int i = 0; i < 18; ++i) {
    uint32_t o = be32(dh + i * 4), s = be32(dh + 0x90 + i * 4);
    if (o + s > dolLen) dolLen = o + s;
  }
  d->dol.resize(dolLen);
  if (!read_at(d, dolOff, d->dol.data(), dolLen)) return false;
  d->fst.resize(fstLen);
  if (!read_at(d, fstOff, d->fst.data(), fstLen)) return false;
  d->metaLoaded = true;
  return true;
}
}  // namespace

extern "C" {
const char* nod_error_message(void) { return g_error.empty() ? nullptr : g_error.c_str(); }

NodResult nod_disc_open(const char*, const NodDiscOptions*, NodHandle**) {
  return fail(NOD_RESULT_ERR_OTHER, "nod_disc_open is not available on the web");
}

NodResult nod_disc_open_stream(const NodDiscStream* stream, const NodDiscOptions*, NodHandle** out) {
  if (!stream || !stream->read_at || !stream->stream_len || !out) return fail(NOD_RESULT_ERR_INVALID_HANDLE, "bad stream");
  auto* d = new Disc;
  d->stream = *stream;
  d->size = stream->stream_len(stream->user_data);
  d->refs = 1;
  d->boot.resize(0x440);
  if (d->size < 0x2460 || !read_at(d, 0, d->boot.data(), 0x440)) {
    d->stream.close = nullptr;
    delete d;
    return fail(NOD_RESULT_ERR_IO, "Could not read the disc header");
  }
  if (be32(d->boot.data() + 0x1C) != 0xC2339F3Du) {
    d->stream.close = nullptr;
    delete d;
    return fail(NOD_RESULT_ERR_FORMAT, "Not a GameCube disc image (ISO, GCM or NKit ISO)");
  }
  auto* h = new NodHandle{Kind::Disc};
  h->disc = d;
  *out = h;
  return NOD_RESULT_OK;
}

NodResult nod_disc_open_partition(NodHandle* disc, uint32_t index, const NodPartitionOptions*, NodHandle** out) {
  if (!disc || disc->kind != Kind::Disc) return fail(NOD_RESULT_ERR_INVALID_HANDLE, "not a disc");
  if (index != 0) return fail(NOD_RESULT_ERR_NOT_FOUND, "GameCube discs have one partition");
  if (!load_meta(disc->disc)) return fail(NOD_RESULT_ERR_IO, "Could not read the disc's file table");
  auto* h = new NodHandle{Kind::Partition};
  h->disc = disc->disc;
  ++h->disc->refs;
  *out = h;
  return NOD_RESULT_OK;
}

NodResult nod_disc_open_partition_kind(NodHandle* disc, uint32_t kind, const NodPartitionOptions* o, NodHandle** out) {
  if (kind != 0) return fail(NOD_RESULT_ERR_NOT_FOUND, "GameCube discs only have a data partition");
  return nod_disc_open_partition(disc, 0, o, out);
}

NodResult nod_partition_open_file(NodHandle* part, uint32_t idx, NodHandle** out) {
  if (!part || part->kind != Kind::Partition) return fail(NOD_RESULT_ERR_INVALID_HANDLE, "not a partition");
  const auto& fst = part->disc->fst;
  if (fst.size() < 12) return fail(NOD_RESULT_ERR_FORMAT, "empty file table");
  uint32_t count = be32(fst.data() + 8);
  if (idx == 0 || idx >= count) return fail(NOD_RESULT_ERR_NOT_FOUND, "no such file");
  const uint8_t* e = fst.data() + idx * 12;
  if (e[0] != 0) return fail(NOD_RESULT_ERR_NOT_FOUND, "that is a folder");
  auto* h = new NodHandle{Kind::File};
  h->disc = part->disc;
  ++h->disc->refs;
  h->base = be32(e + 4);
  h->length = be32(e + 8);
  *out = h;
  return NOD_RESULT_OK;
}

void nod_free(NodHandle* h) {
  if (!h) return;
  if (h->disc) release(h->disc);
  delete h;
}

int64_t nod_read(NodHandle* h, uint8_t* buf, size_t len) {
  if (!h) return -1;
  uint64_t limit = h->kind == Kind::File ? h->length : (uint64_t)h->disc->size;
  if (h->pos >= limit) return 0;
  if (len > limit - h->pos) len = (size_t)(limit - h->pos);
  if (!read_at(h->disc, h->base + h->pos, buf, len)) { g_error = "read failed"; return -1; }
  h->pos += len;
  return (int64_t)len;
}

int64_t nod_seek(NodHandle* h, int64_t offset, int32_t whence) {
  if (!h) return -1;
  int64_t limit = h->kind == Kind::File ? (int64_t)h->length : h->disc->size;
  int64_t p = whence == 0 ? offset : whence == 1 ? (int64_t)h->pos + offset : limit + offset;
  if (p < 0) return -1;
  h->pos = (uint64_t)p;
  return p;
}

const void* nod_buf_read(NodHandle*, size_t* out_len) { if (out_len) *out_len = 0; return nullptr; }
void nod_buf_consume(NodHandle*, size_t) {}

NodResult nod_disc_header(const NodHandle* h, NodDiscHeader* out) {
  if (!h || !h->disc || !out) return fail(NOD_RESULT_ERR_INVALID_HANDLE, "bad handle");
  static_assert(sizeof(NodDiscHeader) == 0x400, "header layout");
  std::memcpy(out, h->disc->boot.data(), sizeof(NodDiscHeader));
  return NOD_RESULT_OK;
}

NodResult nod_disc_meta(const NodHandle* h, NodDiscMeta* out) {
  if (!h || !out) return fail(NOD_RESULT_ERR_INVALID_HANDLE, "bad handle");
  std::memset(out, 0, sizeof *out);
  return NOD_RESULT_OK;
}

uint64_t nod_disc_size(const NodHandle* h) { return h && h->disc ? (uint64_t)h->disc->size : 0; }

size_t nod_disc_partitions(const NodHandle*, NodPartitionInfo*, size_t) { return 0; }
bool nod_partition_is_wii(const NodHandle*) { return false; }

NodResult nod_partition_meta(const NodHandle* h, NodPartitionMeta* out) {
  if (!h || h->kind != Kind::Partition || !out) return fail(NOD_RESULT_ERR_INVALID_HANDLE, "not a partition");
  std::memset(out, 0, sizeof *out);
  Disc* d = h->disc;
  out->raw_boot = {d->boot.data(), d->boot.size()};
  out->raw_bi2 = {d->bi2.data(), d->bi2.size()};
  out->raw_apploader = {d->apploader.data(), d->apploader.size()};
  out->raw_dol = {d->dol.data(), d->dol.size()};
  out->raw_fst = {d->fst.data(), d->fst.size()};
  return NOD_RESULT_OK;
}

void nod_partition_iterate_fst(const NodHandle* h, NodFstCallback cb, void* user) {
  if (!h || h->kind != Kind::Partition || !cb) return;
  const auto& fst = h->disc->fst;
  if (fst.size() < 12) return;
  uint32_t count = be32(fst.data() + 8);
  const char* names = (const char*)fst.data() + count * 12;
  uint32_t i = 1;  // like nod: the root is not reported
  while (i < count) {
    const uint8_t* e = fst.data() + i * 12;
    bool dir = e[0] != 0;
    uint32_t nameOff = be32(e) & 0xFFFFFF;
    const char* name = names + nameOff;
    uint32_t size = be32(e + 8);  // a directory's is the index just past its subtree
    uint32_t next = cb(i, dir ? NOD_NODE_KIND_DIRECTORY : NOD_NODE_KIND_FILE, name, size, user);
    if (next == NOD_FST_STOP) return;
    i = next;
  }
}

uint32_t nod_partition_find_file(const NodHandle*, const char*, NodNodeKind*, uint32_t*) { return NOD_FST_STOP; }
}
