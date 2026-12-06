-- (native) the web build's settings, plus this PC's own save folder for the signed-in player
-- (%APPDATA%\LOVE\armeniabot-crystal-<Discord id>; the app says which), so two players on one PC never share a save
local id = os.getenv("ARMENIABOT_CRYSTAL_IDENTITY")
if not (id and id:match("^[%w%-]+$")) then id = "armeniabot-crystal" end
return { POKEPORT_WEB_THREADS = "0", POKEPORT_IDENTITY = id }
