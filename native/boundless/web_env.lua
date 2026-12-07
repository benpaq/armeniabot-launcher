-- (native) the web build's settings, plus this PC's own save folder for the signed-in player
-- (%APPDATA%\LOVE\armeniabot-boundless-<Discord id>; the app says which), so two players on one PC never share a save
local id = os.getenv("ARMENIABOT_GAME_IDENTITY")
if not (id and id:match("^[%w%-]+$")) then id = "armeniabot-boundless" end
return { POKEPORT_WEB_THREADS = "0", POKEPORT_IDENTITY = id }
