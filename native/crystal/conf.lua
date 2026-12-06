-- Procedural Crystal, native: the start of the game in the armeniabot Activities app for Windows.
--
-- This folder is the same game as on the web: the app downloads the bot's own game files (engine.data, media.data,
-- game.data, the very packages the browser gets) and unpacks them here, so every Crystal build reaches the PC the
-- moment it is on the bot. Only this file and native/ are the app's: the web build's conf.lua is kept beside it as
-- conf_web.lua and runs unchanged, after native/ has put the web page's part (the /tmp files, the link to the bot)
-- on this PC instead (native/init.lua). The engine is LÖVE 11.5 itself, a real Windows program, no browser.
require("native").boot()
love.filesystem.load("conf_web.lua")()
require("native").afterConf()
