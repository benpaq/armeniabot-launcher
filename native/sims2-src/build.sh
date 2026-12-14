#!/usr/bin/env bash
# The Sims 2's PC engines for the app, built on Linux (.github/workflows/sims2-native.yml):
#   <out>/mingw  the free compiler the app runs on the player's PC (llvm-mingw for Windows, x86_64 only)
#   <out>/sims2  everything of the port except the game's own code: the SDK runtime + the game's hooks as one
#                library (cross-compiled with the same llvm-mingw), SDL3, the recompiler (xbe_recomp.exe), its
#                tables, and the headers the recompiled code includes
# On the player's PC the app recompiles default.xbe from their own disc with xbe_recomp.exe, compiles that with
# <out>/mingw and links it with <out>/sims2/lib (src/native/sims2.js). Nothing of the game is in either folder.
#
#   native/sims2-src/build.sh <out> [work folder]
set -euo pipefail
SRC="$(cd "$(dirname "$0")" && pwd)"
OUT="$(mkdir -p "$1" && cd "$1" && pwd)"
WORK="${2:-${TMPDIR:-/tmp}/sims2-native-work}"
mkdir -p "$WORK"
DEPS="$SRC/deps.json"
dep() { node -p "require('$DEPS').$1"; }
LLVM="$(dep llvmMingw)"

# ---- the compilers: llvm-mingw for this machine (to build) and for Windows (to ship) ----
fetch() {  # url file
  [ -s "$2" ] || { curl -fsSL --retry 4 -o "$2.part" "$1" && mv "$2.part" "$2"; }
}
LNX="llvm-mingw-$LLVM-ucrt-ubuntu-22.04-x86_64"
WIN="llvm-mingw-$LLVM-ucrt-x86_64"
fetch "https://github.com/mstorsjo/llvm-mingw/releases/download/$LLVM/$LNX.tar.xz" "$WORK/$LNX.tar.xz"
fetch "https://github.com/mstorsjo/llvm-mingw/releases/download/$LLVM/$WIN.zip" "$WORK/$WIN.zip"
echo "$(dep llvmMingwSha.linux)  $WORK/$LNX.tar.xz" | sha256sum -c -
echo "$(dep llvmMingwSha.windows)  $WORK/$WIN.zip" | sha256sum -c -
[ -d "$WORK/$LNX" ] || tar -xf "$WORK/$LNX.tar.xz" -C "$WORK"
[ -d "$WORK/$WIN" ] || (cd "$WORK" && unzip -q "$WIN.zip")
export LLVM_MINGW="$WORK/$LNX"

# ---- the libraries, at the tags in deps.json ----
clone() {  # name repo tag [--recurse]
  local d="$SRC/third/$1"
  if [ ! -d "$d/.git" ] && [ ! -f "$d/.fetched" ]; then
    rm -rf "$d"
    git -c advice.detachedHead=false clone -q --depth 1 -b "$3" ${4:-} "$2" "$d"
    touch "$d/.fetched"
  fi
}
clone zydis https://github.com/zyantific/zydis.git "$(dep zydis)" --recurse-submodules
clone tomlplusplus https://github.com/marzer/tomlplusplus.git "$(dep tomlplusplus)"
clone imgui https://github.com/ocornut/imgui.git "$(dep imgui)"
clone SDL3 https://github.com/libsdl-org/SDL.git "$(dep sdl3)"

# ---- build: the runtime library and the recompiler, for Windows ----
B="$WORK/build"
cmake -S "$SRC" -B "$B" -G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_TOOLCHAIN_FILE="$SRC/cmake/mingw.cmake" -DSIMS2_TOOLS=ON > "$WORK/configure.log"
cmake --build "$B" --target sims2rt SDL3-static xbe_recomp

# ---- <out>/sims2 ----
S="$OUT/sims2"
rm -rf "$S"; mkdir -p "$S/lib" "$S/include" "$S/recomp/config" "$S/licenses"
cp "$B/libsims2rt.a" "$B/sdl/libSDL3.a" "$S/lib/"
# the headers the recompiled code includes (cpu/x86_ops.h and what it pulls in; all of the runtime's, to be safe)
(cd "$SRC/sdk/runtime" && find . -name '*.h' -print0 | xargs -0 -I{} cp --parents {} "$S/include/")
cp "$SRC/symbols/image_symbols.h" "$S/include/"
cp "$B/xbe_recomp.exe" "$S/recomp/"
cp -r "$SRC/sdk/xdk" "$S/recomp/xdk"
cp "$SRC/game/config/game.toml" "$S/recomp/config/game.toml"
cp "$SRC/sdk/LICENSE" "$S/licenses/XboxXBERecomp-LICENSE.txt"
cp "$SRC/sdk/THIRD_PARTY.txt" "$S/licenses/THIRD_PARTY.txt"
cp "$SRC/third/SDL3/LICENSE.txt" "$S/licenses/SDL3-LICENSE.txt"
cp "$SRC/third/imgui/LICENSE.txt" "$S/licenses/imgui-LICENSE.txt"
cp "$SRC/third/zydis/LICENSE" "$S/licenses/zydis-LICENSE.txt"
cp "$SRC/third/tomlplusplus/LICENSE" "$S/licenses/tomlplusplus-LICENSE.txt"
# what the app needs to know: how the recompiled code is compiled and linked (src/native/sims2.js)
node - "$S" "$SRC" <<'EOF'
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const [S, SRC] = process.argv.slice(2);
const deps = require(path.join(SRC, 'deps.json'));
const sha = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
// the recompiled code only depends on the headers, the recompiler and its tables, and the compile flags: when none
// of those changes, a new runtime library only needs a new link, not a new compile (codeKey)
const flags = ['-std=gnu++20', '-O2', '-fno-strict-aliasing', '-march=x86-64-v2', '-w', '-DUNICODE', '-D_UNICODE',
  '-D_CRT_SECURE_NO_WARNINGS', '-D_WIN32_WINNT=0x0A00', '-DWINVER=0x0A00', '-DNDEBUG'];
const h = crypto.createHash('sha256');
h.update(JSON.stringify({ flags, llvm: deps.llvmMingw }));
(function walk(d) {
  for (const n of fs.readdirSync(d).sort()) {
    const f = path.join(d, n);
    if (fs.statSync(f).isDirectory()) walk(f);
    else if (!/[\\/]lib[\\/]|[\\/]licenses[\\/]/.test(f)) h.update(path.relative(S, f) + '\0' + sha(f) + '\n');
  }
})(S);
const info = {
  game: 'The Sims 2 (USA, original Xbox)', xbeSha1: '16f9e41ce26c315a758f25d43ba1fa9d3809d1ad', titleId: '4541038B',
  llvmMingw: deps.llvmMingw, codeKey: h.digest('hex').slice(0, 16),
  compile: flags,
  link: ['-static', '-municode', '-mwindows', '-lsims2rt', '-lSDL3', '-lm', '-lkernel32', '-luser32', '-lgdi32', '-limm32',
    '-loleaut32', '-lversion', '-luuid', '-ladvapi32', '-lsetupapi', '-lshell32', '-ldinput8', '-ld3d12', '-ldxgi', '-ldxguid',
    '-ld3dcompiler', '-lxaudio2_9', '-lole32', '-lwindowscodecs', '-ldbghelp', '-lwinmm', '-ldwmapi', '-lws2_32'],
  partitions: 64
};
fs.writeFileSync(path.join(S, 'sims2-native.json'), JSON.stringify(info, null, 1) + '\n');
console.log('sims2-native.json', info.codeKey);
EOF

# ---- <out>/mingw: llvm-mingw for Windows, only what compiling and linking x86_64 C++ needs ----
M="$OUT/mingw"; W="$WORK/$WIN"
rm -rf "$M"; mkdir -p "$M/bin" "$M/lib/clang"
for f in clang.exe clang++.exe clang-*.exe x86_64-w64-mingw32-clang.exe x86_64-w64-mingw32-clang++.exe ld.lld.exe \
         libLLVM-*.dll libclang-cpp.dll libc++.dll libunwind.dll libwinpthread-1.dll mingw32-common.cfg \
         x86_64-w64-windows-gnu.cfg x86_64-pc-windows-gnu.cfg; do
  for g in "$W"/bin/$f; do [ -f "$g" ] && cp "$g" "$M/bin/"; done
done
rm -f "$M"/bin/clang-format.exe "$M"/bin/clang-tidy.exe "$M"/bin/clang-scan-deps*.exe "$M"/bin/clang-target-wrapper.exe
cp -r "$W/include" "$M/include"
CV="$(ls "$W/lib/clang")"
mkdir -p "$M/lib/clang/$CV/lib/windows"
cp -r "$W/lib/clang/$CV/include" "$M/lib/clang/$CV/include"
cp "$W/lib/clang/$CV/lib/windows/libclang_rt.builtins-x86_64.a" "$M/lib/clang/$CV/lib/windows/"
mkdir -p "$M/x86_64-w64-mingw32"
cp -r "$W/x86_64-w64-mingw32/lib" "$M/x86_64-w64-mingw32/lib"
cp -r "$W/x86_64-w64-mingw32/bin" "$M/x86_64-w64-mingw32/bin"
cp "$W/LICENSE.TXT" "$M/LICENSE.TXT"
echo "{\"llvmMingw\":\"$LLVM\",\"cxx\":\"bin/x86_64-w64-mingw32-clang++.exe\"}" > "$M/mingw.json"
du -sh "$S" "$M"
