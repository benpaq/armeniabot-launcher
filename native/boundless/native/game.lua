-- Pokémon Boundless's own settings for the native layer (native/common): its name, colour, window and ROM.
-- (The lobby, LOOK, RULES and the ROM steps are the web page's own, in the app's page window: see src/native/boundless.js.)
-- Showdown's battle rules (g3link_showdown.lua) run only on the web: the page answers them (sd_req / sd_res). Here the
-- page answers them too (src/native/boundless.js), so the check "is this the web?" says yes, for that check only.
local function loaded(name, mod)
  if name ~= "src.core.game3.g3link_showdown" or type(mod) ~= "table" or type(mod.usable) ~= "function" then return end
  local usable = mod.usable
  mod.usable = function(...)
    local sys = love.system
    local getOS = sys.getOS
    sys.getOS = function() return "Web" end
    local r = { pcall(usable, ...) }
    sys.getOS = getOS
    if not r[1] then error(r[2], 0) end
    return unpack(r, 2)
  end
end

return {
  loaded = loaded,
  id = "boundless",
  title = "Pokémon Boundless",
  accent = { 0.50, 0.77, 1.0 },                 -- #7fc4ff, the page's accent
  width = 960, height = 640, unit = 160,        -- 4x the Game Boy Advance screen (3:2)
  rom = false,                                  -- (the lobby's ROM steps, in the page, take the ROMs)
  -- (build 36, benpaq: "can it load the lobby and THEN the game?") the game's window stays out of sight while the
  -- lobby is up; it shows once you pick a save or New game (the page's view "game": src/native/boundless.js)
  startHidden = true,
}
