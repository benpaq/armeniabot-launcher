# Animal Crossing's native program (native/nook-src)

The PC app's Animal Crossing port runs Nookery (the PC port of the Animal Crossing decompilation,
github.com/flyngmt/ACGC-PC-Port) as a Windows program, with the same changes the bot's browser build has
(the shared town, achievements, the town clock, volumes...) and a link to the app instead of the browser page.

- `upstream.json`: the commits it is built from (the same ones the browser build, nook-web-source.zip, is made from)
- `nookery.patch`, `aurora.patch`, `borealis.patch`: every change (the browser build's, plus the native link's)
- `files/web/`: new files (web/src/web_town.c = the shared town, used by both builds; web/src/native_link.cpp = the
  app's link; web/native.cmake; the browser build's web_host.* and web.cmake)
- `apply.js <checkout>`: the changes onto a checkout; `collect.js <checkout> <out>`: the program's files for the app

`-DNOOK_NATIVE_LINK=ON` builds the app's version (`.github/workflows/nook-native.yml`). The same tree still builds
the browser version with Emscripten (`emcmake cmake ... -C web/preload.cmake`): NOOK_LINK is on in both.
Nothing of the game is in any of this: each player's own Animal Crossing (USA) disc is read on their PC.
