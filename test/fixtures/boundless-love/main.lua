-- test/boundless-love.test.js: Pokémon Boundless stepping into another game on the real LÖVE. The first run goes full
-- screen once its window is shown, then starts again by itself (love.event.quit("restart")); the run after says where
-- its window came back. Which run this is: a file beside the app's log (BL_TEST_PHASE).
local phaseFile = os.getenv("BL_TEST_PHASE")
local function rd(p) local f = io.open(p, "rb") if not f then return nil end local t = f:read("*a") f:close() return t end
local function wr(p, t) local f = assert(io.open(p, "wb")) f:write(t) f:close() end
local run = tonumber(rd(phaseFile) or "1") or 1
local clock, step, shownAt = 0, 0, nil
local function visible()
  local x, y = love.window.getPosition()
  return x > -10000 and y > -10000 and love.window.isVisible()
end
function love.update(dt)
  clock = clock + dt
  if not shownAt and visible() then shownAt = clock end
  if run == 1 then
    if step == 0 and shownAt then
      love.window.setFullscreen(true, "desktop")
      step = 1
    elseif step == 1 and clock - shownAt > 0.6 then
      print("run1 full=" .. tostring(love.window.getFullscreen()))
      wr(phaseFile, "2")
      step = 2
      love.event.quit("restart")
    end
  elseif step == 0 and shownAt and clock - shownAt > 0.6 then
    local x, y = love.window.getPosition()
    print(("run2 shown x=%d y=%d full=%s visible=%s"):format(x, y, tostring(love.window.getFullscreen()), tostring(love.window.isVisible())))
    step = 1
  end
  if clock > 30 then error("the test game ran too long") end
end
function love.draw() love.graphics.clear(0.1, 0.2, 0.4) end
function love.quit() end   -- (the real game has one: the native layer tells the app how it quits from there)
