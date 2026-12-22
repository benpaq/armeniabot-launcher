'use strict';
// The folder LÖVE keeps its games' save folders in. Windows: %APPDATA%\LOVE. Mac: ~/Library/Application Support/LOVE.
// Linux (the Steam Deck): $XDG_DATA_HOME/love, which is ~/.local/share/love unless somebody moved it. Electron's
// "appData" is ~/.config there, and the app used ~/.config/love until build 58: what it wrote for a game (Gold Guy
// Drop's versus answers and sounds, the saves from the bot, newer Pokémon's cries) never reached the game, and what
// the game saved never reached the bot.
const path = require('path');

function loveSaveRoot({ platform = process.platform, env = process.env, appData, home }) {
  if (platform === 'win32' || platform === 'darwin') return path.join(appData, 'LOVE');
  return path.join(env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'love');
}
// where the app looked before build 58, when that was somewhere else
function oldLoveSaveRoot({ platform = process.platform, appData }) {
  return platform === 'win32' || platform === 'darwin' ? null : path.join(appData, 'love');
}
module.exports = { loveSaveRoot, oldLoveSaveRoot };
