-- test/native-love.test.js: a tiny game on the real LÖVE with the app's native layer on top. It talks to its "page"
-- the way Procedural Crystal does: files in /tmp and pcgweb: links.
local function rd(p) local f = io.open(p, "rb") if not f then return nil end local t = f:read("*a") f:close() return t end
local function wr(p, t) local f = assert(io.open(p, "wb")) f:write(t) f:close() end
local step, clock = 0, 0
function love.update(dt)
  clock = clock + dt
  if step == 0 then
    print("seen world=" .. tostring(rd("/tmp/coop_world")) .. " cloud=" .. tostring(rd("/tmp/coop_cloud")) .. " disk=" .. tostring(rd("conf.lua") ~= nil))
    wr("/tmp/coop_cloudsave", "SAVE FROM " .. (jit and jit.version or _VERSION))
    wr("/tmp/coop_ach", "n=1 ids=CR3")
    step = 1
  elseif step == 1 and clock > 0.5 then
    love.system.openURL("pcgweb:close")
    step = 2
  elseif clock > 20 then
    error("the app never closed the game")
  end
end
