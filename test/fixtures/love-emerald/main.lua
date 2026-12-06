-- test/native-love.test.js: stands in for Custom Emerald on the real LÖVE with the app's native layer on top. It reads
-- what the page (here: the app) wrote before the start, the way creator.lua does, and talks back with /tmp files.
local function rd(p) local f = io.open(p, "rb") if not f then return nil end local t = f:read("*a") f:close() return t end
local function wr(p, t) local f = assert(io.open(p, "wb")) f:write(t) f:close() end
local step, clock = 0, 0
function love.update(dt)
  clock = clock + dt
  if step == 0 then
    local pack = assert(loadstring(rd("/tmp/creator/pack.lua") or "return nil"))()
    local front = rd("/tmp/creator/" .. pack.mons[1].id .. "/front.rgba")
    print(("seen mons=%d starters=%d front=%d icon=%d wipe=%s"):format(#pack.mons, #pack.starters, front and #front or 0,
      #(rd("/tmp/creator/" .. pack.mons[1].id .. "/icon.rgba") or ""), tostring(rd("/tmp/creator/wipe.txt"))))
    print("seen cloud=" .. tostring(rd("/tmp/coop_cloud")))
    wr("/tmp/coop_cloudsave", "return { meta = { savedAt = 2 } }")       -- (an in-game SAVE: up it goes)
    wr("/tmp/creator_toast", "Make a Pokémon for this grass first")
    wr("/tmp/creator_where", "LITTLEROOT TOWN")
    step = 1
  elseif step == 1 and clock > 0.5 then
    love.system.openURL("pcgweb:close")
    step = 2
  elseif clock > 20 then
    error("the app never closed the game")
  end
end
