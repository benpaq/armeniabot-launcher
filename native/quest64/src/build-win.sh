#!/usr/bin/env bash
# Builds Quest 64's PC emulator for Windows, on Linux (Ubuntu) with mingw-w64:
#   mupen64plus_next_libretro.dll  the N64 emulator: the same mupen64plus-next the web page runs (EmulatorJS's fork at
#                                  the commit below) with the same patches (rollback snapshots, picture resize), plus
#                                  rb_use_mem (the emulator's memory lives in the page's ArrayBuffer) and Q64_NATIVE
#                                  (no FPU rounding modes and no -ffast-math, so it plays in step with the web's wasm)
#   q64host.dll                    a small libretro frontend (q64host.c) the app window loads with koffi
# Both draw with OpenGL ES 3 through ANGLE's libEGL.dll / libGLESv2.dll (native/quest64/angle, scripts/fetch-angle.js).
#
#   apt-get install mingw-w64 libegl-dev libgles-dev git make
#   native/quest64/src/build-win.sh <out dir>
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
OUT="$(mkdir -p "${1:-$HERE/../bin}" && cd "${1:-$HERE/../bin}" && pwd)"
WORK="${Q64_WORK:-$(mktemp -d)}"
REPO=https://github.com/EmulatorJS/mupen64plus-libretro-nx
COMMIT=4a3925d2861f17719586dffb178c1dd5339d3a68
CC=x86_64-w64-mingw32-gcc CXX=x86_64-w64-mingw32-g++
JOBS="$(nproc 2>/dev/null || echo 4)"

# ANGLE's import libraries and the Khronos headers
mkdir -p "$WORK/gl/include"
for d in EGL GLES2 GLES3 KHR; do cp -r "/usr/include/$d" "$WORK/gl/include/"; done
x86_64-w64-mingw32-dlltool -d "$HERE/libEGL.def" -l "$WORK/gl/libEGL.a"
x86_64-w64-mingw32-dlltool -d "$HERE/libGLESv2.def" -l "$WORK/gl/libGLESv2.a"

# the emulator source at the pinned commit + our patch
if [ ! -d "$WORK/m64/.git" ]; then
  git init -q "$WORK/m64"
  git -C "$WORK/m64" fetch -q --depth 1 "$REPO" "$COMMIT"
  git -C "$WORK/m64" checkout -q FETCH_HEAD
  git -C "$WORK/m64" apply "$HERE/core.patch"
fi

# -static: no libwinpthread / libstdc++ DLLs beside it (only ANGLE + Windows' own)
make -C "$WORK/m64" -j"$JOBS" platform=win CC=$CC CXX=$CXX AR=x86_64-w64-mingw32-ar \
  WITH_DYNAREC= HAVE_PARALLEL_RSP=0 HAVE_PARALLEL_RDP=0 HAVE_THR_AL=0 LLE=0 GLES3=1 \
  GL_LIB="-static -L$WORK/gl -lGLESv2" EGL_LIB="-L$WORK/gl -lEGL" \
  CPUOPTS="-O2 -DNDEBUG -fsigned-char -fno-strict-aliasing -fomit-frame-pointer -fvisibility=hidden -fcommon -DQ64_NATIVE -DNO_ASM -DWIN64 -I$WORK/gl/include"
cp "$WORK/m64/mupen64plus_next_libretro.dll" "$OUT/"

$CC -O2 -Wall -shared -static -I "$WORK/gl/include" -I "$WORK/m64/libretro-common/include" \
  -o "$OUT/q64host.dll" "$HERE/q64host.c" -L "$WORK/gl" -lEGL -lGLESv2
x86_64-w64-mingw32-strip "$OUT/q64host.dll" "$OUT/mupen64plus_next_libretro.dll"

# only ANGLE and Windows' own DLLs may be needed
for f in "$OUT/q64host.dll" "$OUT/mupen64plus_next_libretro.dll"; do
  deps="$(x86_64-w64-mingw32-objdump -p "$f" | sed -n 's/.*DLL Name: //p' | sort -u | tr '\n' ' ')"
  echo "$(basename "$f"): $deps"
  for d in $deps; do
    case "${d,,}" in libegl.dll|libglesv2.dll|kernel32.dll|msvcrt.dll|user32.dll|advapi32.dll|ws2_32.dll|shell32.dll|ole32.dll|gdi32.dll|winmm.dll|api-ms-win-*) ;;
      *) echo "unexpected DLL dependency: $d" >&2; exit 1 ;;
    esac
  done
done
ls -la "$OUT"
