# armeniabot Activities (PC app)

The armeniabot Activities game library as a Windows app. It looks and works like the library in Discord and at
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
- **Discord rich presence** (build 9, `src/presence.js`, setting `richPresence`, on by default): the library page tells the app what is open (`armeniaNative.presence({ id, title, details, state, image, icon })`, from `pollLive`), and the app shows it through the Discord client's local pipe (`discord-ipc-0..9`), with the bot's application id from `/config.json`. No Discord open: it tries again every 20 s.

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
```
