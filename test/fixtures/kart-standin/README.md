# Mario Kart: Double Dash!! stand-in (no game code)

A tiny fake "game" the Mario Kart build links with (GCN_FAKE_GEN): 4 guest threads, a scheduler, a frame loop, and
a test coordinator (gen/rbtest.cpp) that uses the game's real rollback checkpoint and its real race link
(net::PeerLink). It tests the PC build (GCN_PAGE_HOST) without a disc: kart.js builds it with the real downloaded
tools, then it races the same stand-in built for the browser (mkdd.wasm, made by the workflow's Linux job) through
the bot's real race relay (relay/, the bot's kartnet.js), the browser page in Chromium, the PC one through the line
(native.js, the bot page's own copy, does the page's half). Both must finish with the same checksum.

scripts/kart-standin.js runs it; .github/workflows/kart-test.yml runs that on Windows. README-original.md is the
stand-in's first write-up (browser rollback, 2026-11-14).
