-- Procedural Crystal, native: what the web page did for the game, done here and in the app instead.
-- boot() runs first thing in conf.lua (before the web build's own conf), afterConf() right after it.
local N = { title = "Procedural Crystal" }
local V = require("native.vfs")
local Bridge = require("native.bridge")
local getenv = os.getenv            -- (the real one: the web conf replaces os.getenv with its own list)
local realPrint = print
N.V, N.Bridge = V, Bridge
local overlay = nil
local function Overlay()
  if not overlay then overlay = require("native.overlay") end
  return overlay
end

-- ---- boot: the /tmp files in memory, the line to the app, and everything the start needs (the page's preRun)
function N.boot()
  if N.booted then return end
  N.booted = true
  V.install()
  -- every printed line goes to the app too (its log, and the crash report: main.lua prints "LUA ERROR: ...")
  print = function(...)
    realPrint(...)
    if Bridge.up then
      local parts = {}
      for i = 1, select("#", ...) do parts[i] = tostring((select(i, ...))) end
      Bridge.send("L", "", table.concat(parts, "\t"))
    end
  end
  local port, key = getenv("ARMENIABOT_BRIDGE_PORT"), getenv("ARMENIABOT_BRIDGE_KEY")
  if port then
    Bridge.on.W = function(name, data) V.put("/tmp/" .. name, data) end
    Bridge.on.D = function(name) V.drop("/tmp/" .. name) end
    Bridge.on.X = function(how)        -- the app asks the game to close (START > QUIT, the app closing) or start again
      if love.event then love.event.quit(how == "restart" and "restart" or nil) end
    end
    Bridge.on.F = function(how) N.window(how) end
    Bridge.onLost = function() if love.graphics then Overlay().lostApp() end end
    V.changed = function(path, text) if Bridge.up then Bridge.send("W", path:sub(6), text) end end
    V.removed = function(path) if Bridge.up then Bridge.send("D", path:sub(6), "") end end
    local ok, err = Bridge.connect(port, key, 5)
    if ok then
      -- the app sends the world list, your save from the bot, the server's settings... then G (it fetched them
      -- before it started the game, so this is quick)
      if not Bridge.waitFor("G", 120) then realPrint("[native] the app never said go; starting anyway") end
    else
      realPrint("[native] no line to the app (" .. tostring(err) .. "): playing on this PC only")
    end
  end
  -- (no app: like the web page without a ticket. No co-op, no save on the bot, the world made fresh.)
  if V.get("/tmp/web_touch") == nil then V.put("/tmp/web_touch", "0") end
end

-- ---- after the web conf: the window, and the hooks into LÖVE once its modules are there
function N.afterConf()
  local conf = love.conf
  love.conf = function(t)
    if conf then conf(t) end
    t.console = false
    if not t.window then return end                   -- (no window: the app's own test of this layer)
    t.window.title = N.title
    if love.filesystem.getInfo("native/icon.png") then t.window.icon = "native/icon.png" end
    t.window.width, t.window.height = 960, 864        -- 6x the Game Boy screen; the game scales to any size
  end
  -- the web conf wraps require (its module patches run on every require); this goes round it, once more
  local inner = require
  require = function(name, ...)
    N.hook()
    return inner(name, ...)
  end
end

-- ---- LÖVE's own functions the native layer needs (called often; does each thing once)
local hooked = {}
local realSleep = nil
function N.hook()
  -- love.timer.sleep: the web conf makes it do nothing (a page can't sleep). A PC can: without it the game's frame
  -- pacing would spin a CPU core at full speed
  if love.timer and not hooked.timer then
    hooked.timer = true
    realSleep = love.timer.sleep
  elseif hooked.timer and realSleep and love.timer.sleep ~= realSleep and not hooked.timerBack then
    hooked.timerBack = true
    love.timer.sleep = realSleep
  end
  if love.event and love.event.pump and not hooked.pump then
    hooked.pump = true
    local pump = love.event.pump
    love.event.pump = function(...)
      N.frame()
      return pump(...)
    end
  end
  if love.system and love.system.openURL and not hooked.url then
    hooked.url = true
    local open = love.system.openURL
    love.system.openURL = function(url, ...)
      if type(url) == "string" and url:sub(1, 7) == "pcgweb:" then
        if Bridge.up then Bridge.send("U", "", url) end
        Overlay().link(url)
        return true
      end
      return open(url, ...)
    end
  end
  if love.graphics and love.graphics.present and not hooked.present then
    hooked.present = true
    local present = love.graphics.present
    love.graphics.present = function(...)
      Overlay().draw()
      return present(...)
    end
  end
  -- the window's name: the engine names it after the ROM ("Pokemon Crystal (Gen 1 Recompilation Project)"); on a PC
  -- it's the game you opened from the library
  if love.window and love.window.setTitle and not hooked.title then
    hooked.title = true
    local setTitle = love.window.setTitle
    love.window.setTitle = function() return setTitle(N.title) end
  end
  -- a small screen (a 768-high laptop): the 960 x 864 window made to fit, still 10:9
  if love.window and love.window.isOpen and not hooked.fit and love.window.isOpen() then
    hooked.fit = true
    pcall(function()
      local _, dh = love.window.getDesktopDimensions()
      local w, h, flags = love.window.getMode()
      if dh and h > dh - 100 and not flags.fullscreen then
        local nh = math.max(432, math.floor((dh - 100) / 144) * 144)
        love.window.updateMode(math.floor(nh * 10 / 9), nh, flags)
        love.event.push("resize", math.floor(nh * 10 / 9), nh)
      end
    end)
  end
  if love.handlers and not hooked.handlers then
    hooked.handlers = true
    Overlay().input(love.handlers)
  end
end

-- the game's crash screen and quitting: what happened goes to the app first
local wrappedError, wrappedQuit = nil, nil
local function watchCallbacks()
  local eh = rawget(love, "errorhandler")
  if eh and eh ~= wrappedError then
    local real = eh
    wrappedError = function(msg, ...)
      pcall(function() Overlay().stop() end)
      pcall(function()
        Bridge.send("E", "", tostring(msg) .. "\n" .. debug.traceback("", 2))
        Bridge.drain(1.5)
      end)
      return real(msg, ...)
    end
    rawset(love, "errorhandler", wrappedError)
  end
  local q = rawget(love, "quit")
  if q ~= wrappedQuit then
    local real = q
    wrappedQuit = function(...)
      local stay = real and real(...)
      if not stay then pcall(function() Bridge.send("Q", "", ""); Bridge.drain(1.5) end) end
      return stay
    end
    rawset(love, "quit", wrappedQuit)
  end
end

-- every frame (love.event.pump): the app's messages in, ours out, the overlay's clock
function N.frame()
  N.hook()
  watchCallbacks()
  Bridge.pump()
  Overlay().update()
end

-- the window: to the front (Poképile closed, the app's PLAY while it runs) or out of the way (START > LIBRARY)
function N.window(how)
  if not love.window then return end
  if how == "min" then pcall(love.window.minimize); return end
  pcall(love.window.restore)
  require("native.sdl").raise()
end

return N
