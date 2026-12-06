-- Custom Emerald, native: the start of the game in the armeniabot Activities app for Windows.
--
-- This folder is the same game as on the web: the app downloads the bot's own game file (game.data, the very package
-- the browser gets) and unpacks it here, so every Custom Emerald build reaches the PC the moment it is on the bot.
-- Only this file and native/ are the app's (native/ = the shared layer of native/common plus native/game.lua): the
-- web build's conf.lua is kept beside it as conf_web.lua and runs unchanged, after native/ has put the web page's part
-- (the /tmp files, your creations from the bot) on this PC instead. The engine is LÖVE 11.5 itself, no browser.
require("native").boot()
love.filesystem.load("conf_web.lua")()
require("native").afterConf()
