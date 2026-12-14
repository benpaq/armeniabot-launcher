# armeniabot changes in this source

This is Project Tandem 0.1.0-beta.9 (MIT, https://github.com/badcompany94-rcmp/project-tandem), as the armeniabot
Mario Kart web kit ships it (kit rollback-2026-11-14: the browser build, its room service, race relay, rollback),
plus the PC app's build, `GCN_PAGE_HOST` (2026-12-14). `ARMENIABOT-PAGE-HOST.patch` is that last step as a diff.

`GCN_PAGE_HOST=ON` (src/native/kart.js passes it) is a Windows build whose online side is the browser build's:
everything in `web.h` (the room service, the race relay, starting over, the page's hooks) goes over a local line
to the bot's Mario Kart page in the app (`gcn-recomp/runtime/web/page_host.cpp`), which does it with the same code
it uses for mkdd.wasm. Threads, drawing, sound, the disc and saves stay the PC build's.

- `CMakeLists.txt`: the `GCN_PAGE_HOST` option, and `MKDD_COMPAT_ID` (the online id to report: the web kit's, so
  PC and browser players share rooms; `armeniabot-port.json` holds it)
- `gcn-recomp/runtime/recomp.h`, `cpu.cpp`: fused multiply-add through the CPU's FMA (checked at start, exact `fma()`
  without it), the same results as the web build's relaxed-SIMD FMA
- `gcn-recomp/runtime/net/peer_link*.cpp`, `src/online_*.cpp`, `src/race_names.cpp`, `src/classic_production.inc`:
  the browser paths taken on page host too (pictures from `MKDD_PAGE_FILES/avatars/`)
- `gcn-recomp/recomp/recomp.py`: generated files are written only when they changed (a rebuild after an update
  compiles only what changed)
- `distribution/assets/project-tandem.ico` (and .png, menu-cursor.png): back from upstream (the web kit left them out)
