-- The native ports (Procedural Crystal, Custom Emerald): what the web page did for the game, done here and in the app instead.
-- boot() runs first thing in conf.lua (before the web build's own conf), afterConf() right after it.
local GAME = require("native.game")
local N = { title = GAME.title, game = GAME }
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
      N.appQuit = true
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
    t.window.width, t.window.height = GAME.width or 960, GAME.height or 864   -- (the game scales to any size)
    -- (a game that opens behind a lobby of the app's: made off screen, hidden on its first frame, and put in the middle
    -- of the screen the first time it shows; GAME.startHidden)
    if GAME.startHidden and getenv("ARMENIABOT_BRIDGE_PORT") then
      t.window.x, t.window.y = -30000, -30000
      N.hidden, N.offScreen = true, true
    end
  end
  -- the web conf wraps require (its module patches run on every require); this goes round it, once more
  -- (and a game's own native.game may look at a module once it has loaded: GAME.loaded(name, module))
  local inner = require
  local seen = {}
  require = function(name, ...)
    N.hook()
    if not GAME.loaded or seen[name] then return inner(name, ...) end
    local r = { inner(name, ...) }
    if not seen[name] then
      seen[name] = true
      local ok, err = pcall(GAME.loaded, name, r[1])
      if not ok then realPrint("[native] " .. tostring(name) .. ": " .. tostring(err)) end
    end
    return unpack(r)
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
  -- (a quit remembers whether the game starts again by itself: Pokémon Boundless's lobby does, after a game is set up)
  if love.event and love.event.quit and not hooked.quit then
    hooked.quit = true
    local quit = love.event.quit
    love.event.quit = function(how, ...)
      N.quitHow = how
      return quit(how, ...)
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
      N.snapFrame()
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
  -- a small screen (a 768-high laptop): the window made to fit, the same shape (whole steps of the console's screen)
  -- (not on a phone: its window is the whole screen, and turns with it)
  if love.window and love.window.isOpen and not hooked.fit and love.window.isOpen() and not (love.system and love.system.getOS() == "Android") then
    hooked.fit = true
    pcall(function()
      local _, dh = love.window.getDesktopDimensions()
      local w, h, flags = love.window.getMode()
      local unit = GAME.unit or 144
      local ratio = (GAME.width or 960) / (GAME.height or 864)
      if dh and h > dh - 100 and not flags.fullscreen then
        local nh = math.max(unit * 3, math.floor((dh - 100) / unit) * unit)
        love.window.updateMode(math.floor(nh * ratio), nh, flags)
        love.event.push("resize", math.floor(nh * ratio), nh)
      end
    end)
  end
  if love.handlers and not hooked.handlers then
    hooked.handlers = true
    Overlay().input(love.handlers)
  end
end

-- ---- pictures of the game for the app (Custom Emerald's spectate: someone is watching your run). The app writes
-- /tmp/native_snap (a new number each time it wants one, about 8 a second while anyone watches); the screen is taken
-- as it goes out, made 256 pixels wide on the next frame, and handed over as /tmp/native_frame "<w> <h>\n" + RGBA.
local snap = { seen = nil, shot = nil, canvas = nil }
function N.snapFrame()
  if snap.shot then
    local shot = snap.shot
    snap.shot = nil
    local ok, err = pcall(function()
      local iw, ih = shot:getDimensions()
      local w = 256
      local h = math.max(1, math.floor(w * ih / iw + 0.5))
      if not snap.canvas or snap.canvas:getWidth() ~= w or snap.canvas:getHeight() ~= h then snap.canvas = love.graphics.newCanvas(w, h) end
      local image = love.graphics.newImage(shot)
      image:setFilter("linear", "linear")
      love.graphics.push("all")
      love.graphics.setCanvas(snap.canvas)
      love.graphics.origin()
      love.graphics.setScissor()
      love.graphics.setShader()
      love.graphics.setBlendMode("alpha")
      love.graphics.clear(0, 0, 0, 1)
      love.graphics.setColor(1, 1, 1, 1)
      love.graphics.draw(image, 0, 0, 0, w / iw, h / ih)
      love.graphics.pop()
      local data = snap.canvas:newImageData()
      V.write("/tmp/native_frame", w .. " " .. h .. "\n" .. data:getString())
      data:release(); image:release()
    end)
    pcall(shot.release, shot)
    if not ok and not snap.warned then snap.warned = true; print("[native] snapshot: " .. tostring(err)) end
  end
  local want = V.get("/tmp/native_snap")
  if want and want ~= snap.seen and love.graphics.captureScreenshot then
    snap.seen = want
    pcall(love.graphics.captureScreenshot, function(d) snap.shot = d end)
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
      -- (Q says how: "restart" when the game starts again by itself, "app" when the app asked, else nothing)
      local how = N.appQuit and "app" or (N.quitHow == "restart" and "restart" or "")
      if not stay then pcall(function() Bridge.send("Q", "", how); Bridge.drain(1.5) end) end
      return stay
    end
    rawset(love, "quit", wrappedQuit)
  end
end

-- every frame (love.event.pump): the app's messages in, ours out, the overlay's clock
local shownHidden = nil
local function applyHidden()
  if not (love.window and love.window.isOpen and love.window.isOpen()) then return end
  local want = N.hidden and true or false
  if shownHidden == want then return end
  shownHidden = want
  local sdl = require("native.sdl")
  if want then sdl.hide() return end
  if N.offScreen then
    N.offScreen = false
    pcall(function()
      local _, _, display = love.window.getPosition()
      local dw, dh = love.window.getDesktopDimensions(display)
      local w, h = love.window.getMode()
      love.window.setPosition(math.max(0, math.floor((dw - w) / 2)), math.max(0, math.floor((dh - h) / 2)), display)
    end)
  end
  sdl.show()
  pcall(love.window.restore)
  sdl.raise()
end
function N.frame()
  N.hook()
  applyHidden()
  watchCallbacks()
  Bridge.pump()
  Overlay().update()
end

-- the window: to the front (Poképile closed, the app's PLAY while it runs) or out of the way (START > LIBRARY)
function N.window(how)
  -- hide: out of sight, no taskbar button (Pokémon Boundless while its lobby is up); front shows it again (kept until
  -- the window is there, and put right every frame)
  if how == "hide" then N.hidden = true; applyHidden(); return end
  if N.hidden then N.hidden = false; applyHidden(); return end
  if not love.window then return end
  if how == "min" then pcall(love.window.minimize); return end
  pcall(love.window.restore)
  require("native.sdl").raise()
end

return N
