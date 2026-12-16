'use strict';
// Where the app looks for things. Everything here can be changed for a test with an environment variable.

// The library itself: the bot's own page. The app shows this same page, so the web library, the Discord
// Activity and the app are one piece of code (benpaq 2026-12-05: every update goes to both).
const SERVER = (process.env.ARMENIABOT_SERVER || 'https://play.armeniabot.com').replace(/\/+$/, '');

// New builds of the app: GitHub releases of the public releases-only repo (the source repo is private).
const RELEASES_REPO = process.env.ARMENIABOT_RELEASES_REPO || 'benpaq/armeniabot-launcher-releases';
const SETUP_FILE = 'armeniabot-Activities-Setup.exe';
// (2026-12-16) the Linux build, made for the Steam Deck: one AppImage, which also updates itself (updater.js)
const LINUX_FILE = 'armeniabot-Activities-SteamDeck.AppImage';

// The games ready in the app (and their downloads): packs.json on the releases repo's main branch (packs.js).
const CATALOG_URL = process.env.ARMENIABOT_CATALOG || `https://raw.githubusercontent.com/${RELEASES_REPO}/main/packs.json`;

// Where people put their own ROMs for the games that need one (the app never downloads ROMs).
const ROM_FOLDER_NAME = 'ROMs';

// Pages the window itself may go to: the library, and Discord's sign-in (and its captcha).
// Every other link opens in the computer's own browser.
const SIGN_IN_HOSTS = [/^discord\.com$/, /^(.+\.)?discord\.com$/, /^(.+\.)?discordapp\.com$/, /^(.+\.)?hcaptcha\.com$/];

module.exports = { SERVER, RELEASES_REPO, SETUP_FILE, LINUX_FILE, SIGN_IN_HOSTS, CATALOG_URL, ROM_FOLDER_NAME };
