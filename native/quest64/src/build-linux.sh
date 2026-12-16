#!/usr/bin/env bash
# Builds Quest 64's PC emulator for Linux (the Steam Deck build, 2026-12-16), on Linux (Ubuntu 22.04 or newer):
#   mupen64plus_next_libretro.so  the same emulator as build-win.sh (EmulatorJS's fork at the same commit, the same
#                                 core.patch: rollback snapshots, picture resize, rb_use_mem, Q64_NATIVE)
#   libq64host.so                 the same small libretro frontend (q64host.c) the app window loads with koffi
# They draw with OpenGL ES 3 through the system's own EGL (Mesa on a Steam Deck), so there's no ANGLE on Linux.
#
#   apt-get install build-essential libegl-dev libgles-dev git make
#   native/quest64/src/build-linux.sh <out dir>
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
OUT="$(mkdir -p "${1:-$HERE/../bin}" && cd "${1:-$HERE/../bin}" && pwd)"
WORK="${Q64_WORK:-$(mktemp -d)}"
REPO=https://github.com/EmulatorJS/mupen64plus-libretro-nx
COMMIT="$(sed -n 's/^COMMIT=//p' "$HERE/build-win.sh")"
JOBS="$(nproc 2>/dev/null || echo 4)"

if [ ! -d "$WORK/m64/.git" ]; then
  git init -q "$WORK/m64"
  git -C "$WORK/m64" fetch -q --depth 1 "$REPO" "$COMMIT"
  git -C "$WORK/m64" checkout -q FETCH_HEAD
  git -C "$WORK/m64" apply "$HERE/core.patch"
  # (the fork's Linux line ends in a stray "-Wl", which g++ refuses)
  sed -i 's|link.T -Wl$|link.T|' "$WORK/m64/Makefile"
fi

# (no -ffast-math and Q64_NATIVE, as for Windows: the same N64 results as the web's wasm)
make -C "$WORK/m64" -j"$JOBS" platform=unix \
  WITH_DYNAREC= HAVE_PARALLEL_RSP=0 HAVE_PARALLEL_RDP=0 HAVE_THR_AL=0 LLE=0 GLES3=1 \
  GL_LIB="-lGLESv2 -lEGL" EGL_LIB="-lEGL" \
  CPUOPTS="-O2 -DNDEBUG -fsigned-char -fno-strict-aliasing -fomit-frame-pointer -fvisibility=hidden -fcommon -DQ64_NATIVE -DNO_ASM"
cp "$WORK/m64/mupen64plus_next_libretro.so" "$OUT/"

gcc -O2 -Wall -shared -fPIC -I "$WORK/m64/libretro-common/include" \
  -o "$OUT/libq64host.so" "$HERE/q64host.c" -ldl -lEGL -lGLESv2
strip "$OUT/libq64host.so" "$OUT/mupen64plus_next_libretro.so"

# only the system's own libraries (libc, libm, libstdc++, EGL / GLES) may be needed
for f in "$OUT/libq64host.so" "$OUT/mupen64plus_next_libretro.so"; do
  deps="$(objdump -p "$f" | sed -n 's/.*NEEDED *//p' | sort -u | tr '\n' ' ')"
  echo "$(basename "$f"): $deps"
  for d in $deps; do
    case "$d" in libc.so.*|libm.so.*|libdl.so.*|libpthread.so.*|libstdc++.so.*|libgcc_s.so.*|libEGL.so.*|libGLESv2.so.*|ld-linux*) ;;
      *) echo "unexpected library dependency: $d" >&2; exit 1 ;;
    esac
  done
done
ls -la "$OUT"
