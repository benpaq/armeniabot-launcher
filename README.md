# armeniabot Activities (PC app)

The armeniabot Activities game library as a Windows app. It looks and works like the library in Discord and at
play.armeniabot.com, because it shows that same library page from the bot.

## How it fits together

- **One library, two ways to open it.** The app's window loads `https://play.armeniabot.com/`. The library code
  (`web/main.js`, `web/launcher.js`, `web/style.css` on the bot) is the same for the web, Discord and the app, so every
  library update reaches both at once. App-only parts live here, in `src/`.
- **Sign-in** is the website's own "Sign in with Discord", inside the app window. Saves live on the bot, so they are the
  same in Discord, on the web and in the app. Each game still asks for its own ROM once on each computer.
- **Which games work in the app** is `src/ported.json`. `src/preload.js` gives the page `window.armeniaNative`, and
  the library shows **Not available yet** on every game that isn't listed. Add a game there only after it has been
  ported and tested in the app.
- **Links** to anywhere other than the library and Discord's sign-in open in the normal browser.
- **No bot connection** shows a small offline page that tries again every 20 seconds.
- **Keys:** F11 full screen, Ctrl+Shift+R reload, Ctrl+Shift+I developer tools, Ctrl + / - / 0 zoom.

## Releases and updates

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

## Working on it

```
npm ci
npm test
npm start                                   # opens the real library
ARMENIABOT_SERVER=http://localhost:8120 npm start   # a local test copy of the bot instead
```
