# armeniabot Activities (PC app)

The armeniabot Activities game library as a Windows app, and as a Linux AppImage made for the Steam Deck. It looks and works like the library in Discord and at
play.armeniabot.com, because it shows that same library page from the bot.

## How it fits together

- **One library, two ways to open it.** The app's window loads `https://play.armeniabot.com/`. The library code
  (`web/main.js`, `web/launcher.js`, `web/style.css` on the bot) is the same for the web, Discord and the app, so every
  library update reaches both at once. App-only parts live here, in `src/`.
- **Sign-in** is the website's own "Sign in with Discord", inside the app window. Saves live on the bot, so they are the
  same in Discord, on the web and in the app. Each game still asks for its own ROM once on each computer.
- **Which games work in the app** is `packs.json` on the main branch of the public releases repo (fetched when the app
  opens, so a game can be switched on or updated without a new app build; `src/ported.json` is the built-in copy).
  `src/preload.js` gives the page `window.armeniaNative`, and the library shows **Not available yet** on every game
  that isn't listed. Add a game only after it has been ported and tested in the app.
  Three kinds of entry: `{ "builtin": true }` is always there (Daily, PVP Battles); `{ "builtin": true, "online": true }`
  shows **INSTALL** but nothing downloads: it just adds the game to this PC's library, and it plays straight from the
  bot (PokéRogue, Club Penguin, Infinite Fusion); a pack entry (below) downloads the game's files.
- **Installing games (opt in, opt out):** a listed game with a download shows **INSTALL**. The app downloads its pack
  (a zip of the game's page folder, checked by size and sha256) to `%APPDATA%\armeniabot Activities\games\<id>\`, and
  from then on that game's files come from the PC (`src/local.js`, `serve()` in `src/main.js`); its `.html` pages and
  everything else still come from the bot. **Uninstall** (press twice) deletes it. Saves are on the bot either way.
- **ROMs folder:** `Documents\armeniabot Activities\ROMs`, opened from **ROMS FOLDER** in the library's top bar. Games
  read it through `window.armeniaNative.roms` (`list()`, `read(name)`). ROMs never leave the PC, and packs never hold one.
- **Links** to anywhere other than the library and Discord's sign-in open in the normal browser.
- **No bot connection** shows a small offline page that tries again every 20 seconds.
- **Keys:** F11 or Alt+Enter full screen (also the library's FULL SCREEN button), Ctrl+Shift+R reload, Ctrl+Shift+I developer tools, Ctrl + / - / 0 zoom.
- **Settings** (build 8, `src/settings.js`, `%APPDATA%\armeniabot Activities\settings.json`), from the library's SETTINGS button: show or hide the games that aren't in the app yet, and whether updates put the desktop shortcut back (off = the updater runs the installer with `/MERGETASKS=!desktopicon`).
- **Tray** (build 21, `src/tray.js`, `src/recent.js`), setting `trayOnClose` (off by default): closing the window destroys it (its page unloads as if the app quit) and the app stays in the taskbar's tray. Right-click menu like Steam's: the 5 games played lately (from the library's presence line and native launches, `recent.json`; covers cut to 16/32 px squares, cached in `tray-icons/`), Library, ROMs folder, Settings, Check for updates, Exit. A menu pick reaches the page as `armeniaNative.onCommand({ cmd: 'play', id } | { cmd: 'settings' })`, queued until the library listens.
- **Discord rich presence** (build 9, `src/presence.js`, setting `richPresence`, on by default): the library page tells the app what is open (`armeniaNative.presence({ id, title, details, state, image, icon })`, from `pollLive`), and the app shows it through the Discord client's local pipe (`discord-ipc-0..9`), with the bot's application id from `/config.json`. No Discord open: it tries again every 20 s.

## Native ports (build 17: Procedural Crystal; build 18: Custom Emerald; build 19: Pokémon Boundless; Club Penguin on Ruffle; Quest 64)

A native port is a game that runs as a Windows program of its own instead of its web page in the app's browser. The
library marks every game **PORT** (gold) or **WEB** (blue) under its cover and in the spotlight (`g.runs` in the bot's
`web/launcher.js`, set from `state(id).native`).

- **Procedural Crystal** is gen1recomp, a LÖVE 11.5 Lua game; the web runs it with love.js. The app runs the same Lua on
  the real LÖVE 11.5 for Windows (`native/love/`, fetched by `scripts/fetch-love.js` from LÖVE's GitHub release and
  checked against its sha256; not in git). Same seed = the same world on both (checked chunk by chunk, 2026-12-06).
- **Always the bot's build:** every start reads the bot's `/crystal/game.js` package list and downloads only the
  packages that changed (`src/native/gamefiles.js`) into `%APPDATA%\armeniabot Activities\native\crystal\`, then
  unpacks them with the native layer on top. A new Crystal build on the bot reaches the PC with no app update.
- **The native layer** (`native/common/` shared by every port, plus `native/<game>/`: its `conf.lua`, `web_env.lua`
  and `native/game.lua` with its name, colour, window size and ROM; shipped in the app): `conf.lua` runs the web build's own conf (kept as
  `conf_web.lua`) after putting the web build's `/tmp` files in memory (`native/vfs.lua`) and opening a local line to the
  app (`native/bridge.lua`, 127.0.0.1 + a one-time key). `native/overlay.lua` draws what the page drew: chat box (T),
  ping badge, the ROM screen, pop-ups.
- **The page's job, done by the app** (`src/native/crystal.js`, a port of the game page's script): world list, the
  save from and to the bot (same rules as build 168: an unreachable bot never overwrites or deletes it), the co-op
  WebSocket (POST when it's down), Discord pictures, cries, crash report, cave cache, ROM from the ROMs folder (.gbc or
  .zip) or the PC's picker. LÖVE keeps its local save in `%APPDATA%\LOVE\armeniabot-crystal-<discord id>`.
- **The library** (Crystal's `games/crystal/tile.js` on the bot) asks the bot for the usual pass and calls
  `armeniaNative.game.launch('crystal', { ticket })`; it hears achievements, the player card, Poképile and START >
  LIBRARY back (`armeniaNative.game.on`). Test builds (DUNGEON TEST) stay on the web version.
- **Switches:** SETTINGS "Procedural Crystal: play the WEB version" (`crystalBrowser`), or `"native": false` on the
  game's `packs.json` entry turns the port off for everyone without an app build.
- The game's log: `%APPDATA%\armeniabot Activities\native\crystal\crystal-native.log`.
- **Every port's window:** a FULL SCREEN button top left while the mouse moves, F11 and Alt+Enter (`overlay.lua`).
- **Custom Emerald** (`src/native/creator.js`, build 18) is the same engine's Gen 3 side. Its one package is a plain
  love.js `game.data` (version = its `package_uuid`, new on every repack). Before the start the app fetches the
  player's creations (`/creator/bundle`); if the three starter lines and Birch's chaser aren't made, `launch()` answers
  `{ gate }` and the library opens the web page, whose screen sends you to the Creator. Otherwise the pictures become
  the game's RGBA files and `pack.lua` in `/tmp/creator/` (the page's `creator-game.js`, ported). Spectate: the app
  keeps the page's `watch?role=play` WebSocket and asks the game for small pictures of its screen while anyone watches
  (`native_snap` / `native_frame`, sent as JPEG). MAKE (the Creator) and WATCH stay web pages. The save is the same
  everywhere: the app fetches the bot's copy (`/creator/save`) as `coop_cloud`, the game plays the newer of it and the
  PC's own (`meta.savedAt`, Creator build 17's `creator.lua`), and every save it writes comes back as `coop_cloudsave` and
  goes up. If the bot can't be asked for 70 s, the PC's own save plays and nothing goes up that time (blind). The PC's
  copy lives in `%APPDATA%\LOVE\armeniabot-emerald-<discord id>`. ROM: a clean Emerald (USA/Europe) `.gba` or a
  `.zip` with it. Switch: `creatorBrowser`.
- **Pokémon Boundless** (`src/native/boundless.js`, build 19): the game (one plain love.js `game.data`, 70 MB) runs on
  LÖVE, but everything around it stays **the bot's own Boundless page**, run in a window of the app
  (`src/native/boundless-preload.js`): the lobby (saves, New game, the ROM steps, the trash), LOOK, RULES, Showdown's
  battle rules (`sd_req` / `sd_res`), the Poképile ledger, co-op. The page sees `window.armeniaNativeGame` and uses it
  instead of love.js: `fs` is its `Module.FS` (`/tmp/*` = the "box" the app keeps and sends to the game's in-memory
  `/tmp`; `/home/web_user/love/g3link/*` = the player's save folder `%APPDATA%\LOVE\armeniabot-boundless-<discord id>`;
  sync IPC, only from that window), `start()` gets the game ready and starts LÖVE (or restarts it in-process when the
  page reloads, as it does on the web after a game is set up), `go()` lets it run, `rom(sha1)` takes a ROM from the ROMs
  folder by its SHA-1 (`.gba` or inside a `.zip`; index cached in `rom-index.json`). The page window shows while the
  lobby, a card or its loading screen is up and hides while you play; its SAVES / LOOK / RULES buttons are drawn by the
  game's window (`/tmp/native_buttons`, `native:btn?id=` back). Showdown's check "on the web?" is answered yes for that
  module only (`native/boundless/native/game.lua`, `GAME.loaded`). Closing the game's window = START > QUIT (the page
  writes the save back, then everything closes). Switch: `boundlessBrowser`; test builds stay web.
- **Club Penguin** (`src/native/waddle.js`): Flash, so not LÖVE: it runs on **Ruffle's own desktop program**
  (`native/ruffle/ruffle.exe`, fetched by `scripts/fetch-ruffle.js` from Ruffle's GitHub release, checked by sha256;
  the same nightly as the WebAssembly Ruffle the bot's page uses). The island is the bot's Waddle Forever server, so
  there is nothing to save on the PC. The app stands in for the local Waddle Forever server the game expects: it reads
  the bot's `/cp/` page for the movie, its flashvars and the two sockets (`127.0.0.1:24106` login, `:24107` world on a
  normal bot), serves the game's files on a free `127.0.0.1` port from the bot's `/cp/<path>` (files the bot marks
  `public, max-age` are kept in `native\waddle\cache\`, revalidated with their ETag, oldest dropped past 2 GB), and
  carries each socket to the bot's WebSocket (`/cp/ws/login|world?t=<pass>`) in whole `\0`-ended packets, as the web
  page's Ruffle does. Ruffle runs with `--no-gui` (F11 / Alt+Enter / right-click menu for full screen) and its own
  config/save folders under `native\waddle\ruffle\`. Closing its window ends the session. If another program holds the
  socket ports (the real Waddle Forever app), PLAY says so. Switch: `waddleBrowser`. Log: `native\waddle\waddle-native.log`.
- **Chrono Trigger** (`src/native/belthasar.js`, build 27): the Belthasar C engine (the same data-free source as the
  web's wasm, built with `-DCT_NETHOST` for Windows with mingw-w64 + SDL2) is a Windows program **the bot serves**
  (`/ct/native/manifest.json` + `Belthasar.exe` + `SDL2.dll`, each with its sha256; the app keeps them per version in
  `%APPDATA%\armeniabot Activities\native\belthasar\engine\<version>`). As with Boundless, the lobby, the party,
  the colours and the saves stay **the bot's own Chrono Trigger page**, in a window of the app
  (`src/native/belthasar-preload.js`: `window.armeniaNativeGame.belthasar`). Where the page would load its wasm, it
  asks the app: `start()` writes the page's files (`ct_assets.dat` from the player's own browser storage, settings,
  save, bags, names) into a run folder and starts the engine, which joins the app on a TCP line on 127.0.0.1
  (`CT_BRIDGE=port:key`; `[u32 len][type][payload]`: K key, F flag, P party frames, G go, Q quit down; S/H/R/A/V/I/M
  frame, hash, report, achievement, save, info, marks up). A party with a PC player plays in lockstep (the web's
  rollback is wasm only); PC and web players stay in sync frame by frame. Solo saves go to the bot (`/ct/solo`,
  newest wins). The game's window: F11 / Alt+Enter. Switch: `belthasarBrowser`. Tests run a stand-in engine
  (`test/fixtures/fake-belthasar.js`), and the real one when `ARMENIABOT_CT_ENGINE` names it.
- **Quest 64** (`src/native/quest64.js`, 2026-12-09) is not a LÖVE game: its web page runs EmulatorJS's
  mupen64plus-next as WebAssembly. The app runs **the bot's own Quest 64 page** (party lobby, mods, netcode, saves: all
  unchanged) in a window of the app, but its N64 is **the same core built for Windows**: `q64core.js` (page q64-web-39+)
  sees `window.armeniaNativeQ64` (`src/native/q64-preload.js`) and loads it instead of the wasm one. The preload loads,
  with koffi, `q64host.dll`, a small libretro frontend (`native/quest64/src/q64host.c`), which loads
  `mupen64plus_next_libretro.dll` (EmulatorJS's fork, pinned commit, + `native/quest64/src/core.patch`: the web's
  rollback snapshots and picture resize, plus `rb_use_mem`). The core's memory is an ArrayBuffer of the page
  (`rb_use_mem` before `retro_init`; RDRAM at offset 0, the cartridge at 8 MB), so the page's scripts read and write the
  N64's RAM as on the web. It draws with OpenGL ES 3 through ANGLE (`libEGL.dll` / `libGLESv2.dll` in
  `native/quest64/angle/`, from Electron 43's release by `scripts/fetch-angle.js`, sha256-checked: Electron 44+ keeps
  ANGLE inside its exe; WARP when there's no GPU) into an offscreen buffer the page copies to its canvas; sound goes through the
  page's Web Audio. **Plays in step with web players:** no `-ffast-math`, `Q64_NATIVE` (no FPU rounding modes, as in
  wasm), cached interpreter: 900 frames of Quest 64 gave the same RAM as the web core, so native and web players share
  one party. Savestates are RetroArch's `RASTATE` format on both. Built on Linux with mingw-w64
  (`native/quest64/src/build-win.sh`, the CI's `q64core` job, cached by the source's hash) into `native/quest64/bin/`
  (not in git). The page signs in with a pass from the bot (`POST /q64/pass` with the library's sign-in, then
  `Authorization: Q64Pass <pass>`), and takes the cartridge from the ROMs folder (Quest 64 (USA) by its SHA-1:
  `.z64` / `.n64` / `.v64` or inside a `.zip`). Logs: `%APPDATA%\armeniabot Activities\native\quest64\quest64-native.log`.
  Tests: `test/quest64.test.js` (a made-up cartridge on the real core) and `scripts/q64-smoke.js` (the real preload in
  an Electron window; CI runs it on Windows). Switch: `quest64Browser`.

## Steam Deck and Linux (2026-12-16)

The same app for the Steam Deck, and any 64-bit Linux: one AppImage, `armeniabot-Activities-SteamDeck.AppImage`,
built by `.github/workflows/linux.yml` (Ubuntu 22.04, so any Deck's glibc is new enough) and added to every
`build-<n>` release next to the Windows installer (build.yml's `publish-linux` job).

- **Getting it on a Deck:** Desktop Mode, download the AppImage, right-click > Properties > "Is executable" (or
  `chmod +x`), open it. It asks to **Add to Steam** (`src/steam.js`): it copies itself to
  `~/Applications/armeniabot-Activities.AppImage`, adds a non-Steam game to every Steam account's
  `userdata/<id>/config/shortcuts.vdf` (binary KeyValues; the old file is kept once as `shortcuts.vdf.armeniabot-backup`),
  puts its cover, wide picture, hero banner and logo in `config/grid/` (`src/steam/`, drawn by `scripts/steam-art.py`)
  and a desktop menu entry. Steam reads shortcuts when it starts, so it offers to restart Steam. "Later" asks again a
  week on; `--add-to-steam` asks now.
- **Deck and Gaming Mode** (`src/deck.js`): a Deck is Valve's "Jupiter" (LCD) or "Galileo" (OLED) board, or
  `SteamDeck=1`; Gaming Mode is gamescope (`SteamGamepadUI=1`, `XDG_CURRENT_DESKTOP=gamescope`). There the library opens
  full screen, in **Big Picture** (the bot's `web/bigpic.js`; the preload sets `armeniamon:bigPicture`: every start in
  Gaming Mode, the first start on a Deck), Chromium draws through X11, the tray is off, and a text box picked with the
  controller or the touch screen opens Steam's keyboard (`steam://open/keyboard`). The library is told it's a computer
  (`?platform=desktop`), not a phone. The app's own small window (updates, Add to Steam) takes A / B. Try it all on
  a normal PC with `ARMENIABOT_DECK=1 ARMENIABOT_GAMING_MODE=1`.
- **Ports on Linux:** the engines have Linux versions (`LINUX` in `src/native/engines.js`): LÖVE 11.5's own
  AppImage, unpacked (`scripts/fetch-love.js` on Linux; the app runs its `AppRun`) for Procedural Crystal, Custom
  Emerald, Pokémon Boundless and Gold Guy Drop; Ruffle's Linux build for Club Penguin; Quest 64's emulator built for
  Linux (`native/quest64/src/build-linux.sh`, Mesa's EGL instead of ANGLE). PokéRogue's window port needs nothing.
  Chrono Trigger, Infinite Fusion, Mario Kart 64, Animal Crossing, KH 358/2 Days, The Sims 2 and Mario Kart: Double
  Dash!! have only Windows programs, so on Linux they play their WEB version (and SETTINGS shows no switch for them).
  The Linux engine zips are their own `engine-<name>-<version>` releases (a different version from Windows' files).
- **The AppImage's own variables** (`APPDIR`, `APPIMAGE`, its lib folder in `LD_LIBRARY_PATH`...) are taken out of the
  environment before any game starts (`deck.cleanEnv`).
- **Updates:** the updater downloads the release's AppImage beside the running one, checks it's a Linux program of
  the right size, swaps it in with one rename and starts again from it (`updater.js`). A copy that isn't an
  AppImage (`npm start`) isn't offered updates.
- **Discord rich presence** also finds Flathub's Discord, its Snap and Vesktop (their pipes live in their own folders).
- **Building it here:** `node scripts/fetch-love.js && node scripts/fetch-ruffle.js && native/quest64/src/build-linux.sh native/quest64/bin && npm run build:linux`.

## Releases and updates

The update offer, its download progress, "you have the newest version" and update errors show in the app's own small window (`src/updatewin.js`, `src/update.html`, `src/update-preload.js`, build 12) in the library's look, not Windows message boxes. The release text (the commit message) is shown as "What's new" without its attribution lines.

After an update the app shows what changed since the build that PC had (`src/changelog.js`, build 13), from **`src/changelog.json`: add each new build's entry there, in plain words, before pushing**. The last build opened is kept in `%APPDATA%\armeniabot Activities\seen-build.json`; a brand-new install shows nothing.


- Every push to `main` builds the installer on GitHub's Windows machines (`.github/workflows/build.yml`): Electron app
  folder, then an Inno Setup per-user installer (no admin prompt, `%LOCALAPPDATA%\Programs\armeniabot Activities`).
- This repo is private, so the installer is published as release `build-<run number>` of the public releases-only repo
  `benpaq/armeniabot-launcher-releases`, using the `RELEASES_TOKEN` secret (a fine-grained token with Contents: read and
  write on that repo only). Without the secret, the installer is kept as the run's artifact instead.
- The app checks `releases/latest` of that repo when it opens and every 6 hours. When the build number is newer, it asks;
  "Install and restart" downloads the installer, checks its size and that it starts with "MZ", runs it silently
  (`/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /CLOSEAPPLICATIONS`), and the installer opens the app again.
- downloads.armeniabot.com lists it through its `apps.json` (repo `benpaq/armeniabot-launcher-releases`, file
  `armeniabot-Activities-Setup.exe`).
- The app isn't code-signed, so Windows SmartScreen says "Windows protected your PC" the first time: More info, then
  Run anyway.

## Adding a game pack

1. `node scripts/make-pack.js <id> <page folder> <prefix> <version> [--title "..."] [--rom]` (it leaves out ROMs, patches,
   saves and .gz/.br copies) writes `dist/packs/<id>-pack-<version>.zip` and prints its `packs.json` entry.
2. Publish the zip as release `pack-<id>-<version>` of the releases repo, **not** marked latest (latest is the app).
3. Add the entry under `games` in the releases repo's `packs.json`. Apps pick it up the next time they open.
4. Every web update of that game gets a new pack version too (benpaq's rule: every update goes to both).

## Working on it

```
npm ci
npm test
npm start                                   # opens the real library
ARMENIABOT_SERVER=http://localhost:8120 npm start   # a local test copy of the bot instead
ARMENIABOT_CATALOG=http://localhost:8120/test/packs.json npm start   # a test list of games ready in the app
node scripts/fetch-love.js                  # LÖVE 11.5 for the native ports (the build does this too)
ARMENIABOT_LOVE=/path/to/love npm start     # another LÖVE (e.g. Linux) for the native ports
```
