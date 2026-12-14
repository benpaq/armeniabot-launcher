# Mario Kart rollback: stand-in test (no game code)

A tiny fake "game" the whole Mario Kart web build links with (GCN_FAKE_GEN), to test the
browser rollback without a disc: 4 guest threads, a decrementer scheduler with
OSSaveContext/OSLoadContext switches, a frame loop that calls a boundary, and a test
coordinator (gen/rbtest.cpp) that uses the game's real NativeCheckpoint.

Build (emsdk 6.0.13, kit source unzipped at SRC):
  python3 gen.py gen            # writes recomp_funcs.h, stubs.c, recomp_table.c, sources.cmake
  emcmake cmake -S SRC -B fbuild -G Ninja -DCMAKE_BUILD_TYPE=Release -DGCN_FAKE_GEN=$PWD/gen
  ninja -C fbuild mkdd && cp fbuild/mkdd.js fbuild/mkdd.wasm www/
  python3 mkiso.py www/disc.iso
(rbtest.cpp includes ../../src/tree/src/native_checkpoint.h: fix that path to SRC/src.)

Run (Playwright, headless Chromium):
  node run.js ref 600 "RB_WORK=60"                 # no rollback: prints the digest
  node run.js rb 600 "RB_WORK=60,GCN_WRITE_WATCH=1,MKDD_MEMORY_VERIFY=1"   # made-up late input
  node run.js netref 900 "RB_WORK=60"              # the two-player inputs, no network
  node run2.js 900 120 60 60                       # two pages through relay/kartnet.js, 120 ms + 0-60 ms lag
The digests of ref/rb and of netref/net must be equal. RB_WORK = background thread load (%).
