-- Procedural Crystal, native: what the web page drew over the game, drawn by the game itself here.
--   - WORLD CHAT: the box in the bottom left (T or / to type, Enter sends, Esc closes), the same files as the page
--     (/tmp/coop_chatlog in, /tmp/coop_chatout out, /tmp/coop_chatopen while typing, /tmp/coop_chatraise)
--   - the ping badge in the top right (the app writes /tmp/native_ping: "<ms>", "away" or nothing); a click makes
--     it just the dot and back
--   - the ROM screen: the first start on a PC needs your own Pokémon Crystal ROM. The app looks in the ROMs folder
--     first; if it isn't there, this asks for it (/tmp/native_rom), and shows the import's progress (/tmp/web_progress)
--   - pop-ups (/tmp/native_toast "<n>\t<kind>\t<title>\t<text>"): achievements, and notes from the app
-- Everything is drawn just before the frame goes on screen (love.graphics.present), on top of the game.
local V = require("native.vfs")
local O = {}

local FONT = "native/Figtree.ttf"
local GAME = require("native.game")
local ACCENT = GAME.accent or { 0.56, 0.94, 1.0 }   -- the game's accent (Crystal: #8ff0ff)
local GOLD = { 0.96, 0.77, 0.26 }
local fonts = {}
local function font(px)
  px = math.max(8, math.floor(px + 0.5))
  local f = fonts[px]
  if not f then
    local ok, nf = pcall(love.graphics.newFont, FONT, px)
    if not ok then ok, nf = pcall(love.graphics.newFont, px) end
    f = ok and nf or love.graphics.getFont()
    fonts[px] = f
  end
  return f
end
-- (the Android app, 2026-12-09: a phone has no F11, no ROMs folder and no keys; taps are clicks here)
local isAndroid = nil
local function android()
  if isAndroid == nil then isAndroid = (love.system and love.system.getOS and love.system.getOS() == "Android") or false end
  return isAndroid
end
O.android = android
local function now() return love.timer and love.timer.getTime() or os.clock() end
local function file(name) return V.get("/tmp/" .. name) end
local function write(name, text) V.write("/tmp/" .. name, text) end
local function send(url) local B = require("native.bridge") if B.up then B.send("U", "", url) end end

-- ---- state
local chat = { rows = {}, lastText = nil, lastSeq = 0, until_ = 0, typing = false, input = "", raised = false, skipText = nil, swallowUp = nil }
local ping = { text = nil, away = false, small = false }
local rom = { state = "", err = "", progress = nil, status = "" }
local toasts, toastSeen = {}, nil
local hits = {}                               -- clickable spots drawn this frame: { x, y, w, h, fn }
local lost = false

-- (the badge's size choice is kept in the save folder, like the page kept it)
pcall(function() ping.small = love.filesystem.read("native-ping.txt") == "dot" end)

local function scale()
  local w, h = love.graphics.getDimensions()
  return math.max(1, math.min(w / 960, h / 720) * 1.0), w, h
end

local function chatOn() return file("native_chat") == "1" end

-- the colour a name gets in the chat (the page's hsl(hash, 75%, 72%))
local function hsl(h, s, l)
  local function f(n)
    local k = (n + h / 30) % 12
    local a = s * math.min(l, 1 - l)
    return l - a * math.max(-1, math.min(k - 3, 9 - k, 1))
  end
  return f(0), f(8), f(4)
end
local nameColors = {}
local function colorOf(name)
  local c = nameColors[name]
  if c then return c end
  local hsh = 0
  for i = 1, #name do hsh = (hsh * 31 + name:byte(i)) % 4294967296 end
  local r, g, b = hsl(hsh % 360, 0.75, 0.72)
  c = { r, g, b }
  nameColors[name] = c
  return c
end

-- ---- every frame: what the game and the app left in the files
function O.update()
  O.afterResize()
  local t = file("coop_chatlog")
  if t and t ~= chat.lastText then
    chat.lastText = t
    local fresh = false
    for line in (t .. "\n"):gmatch("([^\n]*)\n") do
      local seq, kind, name, text = line:match("^(%d+)\t([^\t]*)\t([^\t]*)\t(.*)$")
      seq = tonumber(seq)
      if seq and seq > chat.lastSeq then
        chat.lastSeq = seq
        chat.rows[#chat.rows + 1] = { kind = kind, name = name, text = (text:gsub("\t", " ")) }
        while #chat.rows > 40 do table.remove(chat.rows, 1) end
        fresh = true
      end
    end
    if fresh then chat.until_ = now() + 10 end
  end
  chat.raised = file("coop_chatraise") == "1"

  local p = file("native_ping")
  if p == "away" then ping.away, ping.text = true, "reconnecting"
  elseif p and p:match("^%d+$") then ping.away, ping.text, ping.ms = false, p .. " ms", tonumber(p)
  else ping.text, ping.away = nil, false end

  local r = file("native_rom") or ""
  rom.state, rom.err = r:match("^(%w*)\t?(.*)$")
  local pr = GAME.rom ~= false and file("web_progress")    -- (rom = false: the game's page shows imports itself)
  if pr and pr ~= "done" then
    local v, st = pr:match("^([%d%.]+)%s*(.*)$")
    rom.progress, rom.status = tonumber(v), st or ""
  else
    rom.progress = nil
  end

  local ts = file("native_toast")
  if ts and ts ~= toastSeen then
    toastSeen = ts
    for line in (ts .. "\n"):gmatch("([^\n]*)\n") do
      local n, kind, title, text = line:match("^(%d+)\t([^\t]*)\t([^\t]*)\t(.*)$")
      n = tonumber(n)
      if n and n > (O.toastTop or 0) then
        O.toastTop = n
        toasts[#toasts + 1] = { kind = kind, title = title, text = text, t0 = nil }
      end
    end
  end
end

-- the game sent a pcgweb: link: the ones that change what's on screen here
function O.link(url)
  if url:find("^pcgweb:need%-rom") then
    if rom.state == "" then V.put("/tmp/native_rom", "looking\t") end
  end
end

function O.lostApp()
  lost = true
  O.toast("note", "Lost the line to the app", "The game goes on, but your save and the other players can't reach the bot until you start it again from the app.")
end

local localToast = 0
function O.toast(kind, title, text)
  localToast = localToast + 1
  toasts[#toasts + 1] = { kind = kind, title = title, text = text }
end

-- ---- chat typing
local function openChat()
  chat.typing, chat.input = true, ""
  chat.until_ = math.huge
  write("coop_chatopen", "1")
  if love.keyboard then
    chat.repeatWas = love.keyboard.hasKeyRepeat()
    love.keyboard.setKeyRepeat(true)
    love.keyboard.setTextInput(true)
  end
end
local function shutChat()
  chat.typing, chat.input = false, ""
  chat.until_ = now() + 10
  V.remove("/tmp/coop_chatopen")
  if love.keyboard and chat.repeatWas ~= nil then love.keyboard.setKeyRepeat(chat.repeatWas) end
  if android() and love.keyboard then pcall(love.keyboard.setTextInput, false) end   -- (the phone's keyboard goes away)
end
local function sendChat()
  local text = chat.input:gsub("%s+", " "):gsub("^ ", ""):gsub(" $", "")
  if text ~= "" then
    local q = file("coop_chatout") or ""
    write("coop_chatout", (q ~= "" and (q:gsub("\n+$", "") .. "\n") or "") .. text)
  end
  shutChat()
end
-- (a whole UTF-8 character off the end)
local function backspace(s)
  local i = #s
  while i > 0 do
    local b = s:byte(i)
    i = i - 1
    if b < 0x80 or b >= 0xC0 then break end
  end
  return s:sub(1, i)
end
local function utf8len(s) local _, n = s:gsub("[^\128-\191]", "") return n end

-- full screen on and off (F11, Alt+Enter); the game hears it as a resize, the way a dragged window is
function O.fullscreen()
  if not (love.window and love.window.setFullscreen) then return end
  local on = not love.window.getFullscreen()
  if pcall(love.window.setFullscreen, on, "desktop") then O.resizeIn = 2 end
end
-- (a frame or two later, when the window has its new size: told to the game like a dragged window's resize)
function O.afterResize()
  if not O.resizeIn then return end
  O.resizeIn = O.resizeIn - 1
  if O.resizeIn > 0 then return end
  O.resizeIn = nil
  local w, h = love.graphics.getDimensions()
  print(("[native] full screen %s: %dx%d"):format(tostring(love.window.getFullscreen()), w, h))
  love.event.push("resize", w, h)
end

-- ---- input: the overlay's keys and clicks never reach the game
function O.input(handlers)
  local kp, kr, ti, mp, mr = handlers.keypressed, handlers.keyreleased, handlers.textinput, handlers.mousepressed, handlers.mousereleased
  local function mods()
    local k = love.keyboard
    return k and (k.isDown("lctrl", "rctrl", "lalt", "ralt", "lgui", "rgui")) or false
  end
  handlers.keypressed = function(key, scancode, isrepeat, ...)
    -- F11 or Alt+Enter: full screen and back, as in the app and on the web (the window's own, like the game's
    -- BORDERLESS video mode: the desktop's size, no mode change)
    if (key == "f11" or ((key == "return" or key == "kpenter") and love.keyboard.isDown("lalt", "ralt"))) then
      if not isrepeat then O.fullscreen() end
      O.swallowFs = key
      return
    end
    if O.stopped then return kp and kp(key, scancode, isrepeat, ...) end
    if rom.state ~= "" or rom.progress then
      if rom.state == "need" and not isrepeat then
        if key == "return" or key == "kpenter" or key == "p" then send("native:pickrom") end
        if key == "o" then send("native:romfolder") end
      end
      return
    end
    if chat.typing then
      if key == "escape" then shutChat()
      elseif key == "return" or key == "kpenter" then sendChat()
      elseif key == "backspace" then chat.input = backspace(chat.input)
      elseif key == "v" and love.keyboard.isDown("lctrl", "rctrl") then
        local clip = love.system and love.system.getClipboardText() or ""
        chat.input = (chat.input .. clip:gsub("[\r\n\t]", " "))
        while utf8len(chat.input) > 100 do chat.input = backspace(chat.input) end
      end
      return
    end
    if (key == "t" or key == "/" or key == "kp/") and not isrepeat and chatOn() and not mods() then
      openChat()
      chat.skipText, chat.swallowUp = true, key
      return
    end
    if kp then return kp(key, scancode, isrepeat, ...) end
  end
  handlers.keyreleased = function(key, ...)
    if O.swallowFs == key then O.swallowFs = nil return end
    if chat.swallowUp == key then chat.swallowUp = nil return end
    if chat.typing or rom.state ~= "" then return end
    if kr then return kr(key, ...) end
  end
  handlers.textinput = function(t, ...)
    if chat.typing then
      if chat.skipText then chat.skipText = nil return end
      if utf8len(chat.input) + utf8len(t) <= 100 then chat.input = chat.input .. t end
      return
    end
    chat.skipText = nil
    if rom.state ~= "" then return end
    if ti then return ti(t, ...) end
  end
  -- phones: the overlay's buttons answer the finger itself (touchpressed), so a tap works whether or not the
  -- engine also turns it into a mouse click; those made-up clicks are then left to the game as before
  local tp, tr, tm = handlers.touchpressed, handlers.touchreleased, handlers.touchmoved
  local fingers = {}
  handlers.touchpressed = function(id, x, y, ...)
    if android() then
      for i = #hits, 1, -1 do
        local h = hits[i]
        if x >= h.x and x < h.x + h.w and y >= h.y and y < h.y + h.h then
          print("[native] tap on an overlay button")
          fingers[id] = true
          h.fn()
          return
        end
      end
      if rom.state ~= "" then return end
    end
    if tp then return tp(id, x, y, ...) end
  end
  handlers.touchmoved = function(id, ...)
    if fingers[id] then return end
    if tm then return tm(id, ...) end
  end
  handlers.touchreleased = function(id, ...)
    if fingers[id] then fingers[id] = nil return end
    if tr then return tr(id, ...) end
  end
  handlers.mousepressed = function(x, y, b, istouch, ...)
    if istouch and android() then
      if rom.state ~= "" then return end
      if mp then return mp(x, y, b, istouch, ...) end
      return
    end
    for i = #hits, 1, -1 do
      local h = hits[i]
      if x >= h.x and x < h.x + h.w and y >= h.y and y < h.y + h.h then
        if b == 1 then h.fn() end
        hits.down = true
        return
      end
    end
    if rom.state ~= "" then return end
    if mp then return mp(x, y, b, istouch, ...) end
  end
  local mm = handlers.mousemoved
  handlers.mousemoved = function(x, y, ...)
    O.mouseAt = now()
    if mm then return mm(x, y, ...) end
  end
  handlers.mousereleased = function(...)
    if hits.down then hits.down = nil return end
    if mr then return mr(...) end
  end
end

-- ---- drawing
local function rect(mode, x, y, w, h, r) love.graphics.rectangle(mode, x, y, w, h, r or 0, r or 0) end
local function button(label, x, y, f, fn, primary)
  local w, h = f:getWidth(label) + f:getHeight() * 1.4, f:getHeight() * 1.9
  love.graphics.setColor(primary and ACCENT[1] or 1, primary and ACCENT[2] or 1, primary and ACCENT[3] or 1, primary and 1 or 0.12)
  rect("fill", x, y, w, h, h * 0.3)
  love.graphics.setColor(primary and 0.04 or 1, primary and 0.08 or 1, primary and 0.14 or 1, 1)
  love.graphics.setFont(f)
  love.graphics.print(label, math.floor(x + (w - f:getWidth(label)) / 2), math.floor(y + (h - f:getHeight()) / 2))
  hits[#hits + 1] = { x = x, y = y, w = w, h = h, fn = fn }
  return w, h
end

local function drawRom(s, W, H)
  love.graphics.setColor(0.043, 0.063, 0.094, 1)
  rect("fill", -1, -1, W + 2, H + 2)
  local f1, f2 = font(22 * s), font(15 * s)
  local cw = math.min(W - 40 * s, 620 * s)
  local x, y = math.floor((W - cw) / 2), math.floor(H * 0.26)
  love.graphics.setColor(ACCENT)
  love.graphics.setFont(f1)
  local R = GAME.rom or {}
  local title = rom.progress and ("Reading your " .. R.game .. " ROM…")
    or rom.state == "looking" and ("Looking for your " .. R.game .. " ROM…")
    or (GAME.title .. " needs your " .. R.game .. " ROM")
  love.graphics.printf(title, x, y, cw, "left")
  y = y + f1:getHeight() * (math.ceil(f1:getWidth(title) / cw) + 0.6)
  love.graphics.setFont(f2)
  love.graphics.setColor(0.85, 0.89, 0.94, 1)
  if rom.progress then
    love.graphics.printf(rom.status ~= "" and rom.status or "Only the first time on this PC.", x, y, cw, "left")
    y = y + f2:getHeight() * 2
    love.graphics.setColor(1, 1, 1, 0.12)
    rect("fill", x, y, cw, 10 * s, 5 * s)
    love.graphics.setColor(ACCENT)
    rect("fill", x, y, math.max(10 * s, cw * math.min(1, rom.progress)), 10 * s, 5 * s)
    return
  end
  local text = rom.state == "looking" and "Checking the ROMs folder."
    or android() and (R.what .. " Pick the file on this phone (Downloads, or anywhere the phone's file picker reaches). The game keeps it from then on, on this phone only: nothing is uploaded.")
    or R.what .. " Put it in the ROMs folder (Documents\\armeniabot Activities\\ROMs) and the game finds it from now on, or pick the file. It stays on this PC: nothing is uploaded."
  local _, lines = f2:getWrap(text, cw)
  love.graphics.printf(text, x, y, cw, "left")
  y = y + f2:getHeight() * (#lines + 1)
  if rom.err and rom.err ~= "" then
    love.graphics.setColor(1, 0.55, 0.5, 1)
    local _, el = f2:getWrap(rom.err, cw)
    love.graphics.printf(rom.err, x, y, cw, "left")
    y = y + f2:getHeight() * (#el + 1)
  end
  if rom.state == "need" and android() then
    button("Pick the ROM file…", x, y, font(19 * s), function() send("native:pickrom") end, true)
  elseif rom.state == "need" then
    local bw = button("Pick the ROM file…  (Enter)", x, y, f2, function() send("native:pickrom") end, true)
    button("Open the ROMs folder  (O)", x + bw + 12 * s, y, f2, function() send("native:romfolder") end)
  end
end

local function drawChat(s, W, H)
  if not chatOn() then return end
  local t = now()
  local alpha = 1
  if not chat.typing then
    if t > chat.until_ + 0.4 then alpha = 0 elseif t > chat.until_ then alpha = 1 - (t - chat.until_) / 0.4 end
  end
  local f = font(14 * s)
  local fh = f:getHeight()
  local bw = math.floor(math.min(W * 0.46, 440 * s))
  local pad = math.floor(8 * s)
  if alpha > 0 and #chat.rows + (chat.typing and 1 or 0) > 0 then
    -- the newest lines that fit in 7 rows
    local lines = {}
    for i = #chat.rows, 1, -1 do
      local r = chat.rows[i]
      local head = r.kind == "sys" and "" or (r.name .. ": ")
      local _, wrapped = f:getWrap(head .. r.text, bw - pad * 2)
      for j = #wrapped, 1, -1 do table.insert(lines, 1, { row = r, text = wrapped[j], first = j == 1, head = head }) end
      if #lines >= 7 then break end
    end
    while #lines > 7 do table.remove(lines, 1) end
    local rowsH = #lines * fh
    local inputH = chat.typing and (fh + pad * 1.5) or 0
    local bh = rowsH + pad * 2 + inputH
    local bottom = H - pad * 2 - (chat.raised and not chat.typing and H * 0.3 or 0)
    local x, y = pad * 2, math.floor(bottom - bh)
    love.graphics.setColor(0, 0, 0, 0.58 * alpha)
    rect("fill", x, y, bw, bh, 6 * s)
    love.graphics.setFont(f)
    local ly = y + pad
    for _, l in ipairs(lines) do
      local r = l.row
      if r.kind == "sys" then
        love.graphics.setColor(0.75, 0.8, 0.88, 0.9 * alpha)
        love.graphics.print(l.text, x + pad, ly)
      elseif l.first and l.head ~= "" and l.text:sub(1, #l.head) == l.head then
        local c = r.kind == "me" and ACCENT or colorOf(r.name)
        love.graphics.setColor(c[1], c[2], c[3], alpha)
        love.graphics.print(l.head, x + pad, ly)
        love.graphics.setColor(1, 1, 1, alpha)
        love.graphics.print(l.text:sub(#l.head + 1), x + pad + f:getWidth(l.head), ly)
      else
        love.graphics.setColor(1, 1, 1, alpha)
        love.graphics.print(l.text, x + pad, ly)
      end
      ly = ly + fh
    end
    if chat.typing then
      local iy = y + bh - pad * 0.5 - fh - pad * 0.5
      love.graphics.setColor(1, 1, 1, 0.12)
      rect("fill", x + pad * 0.5, iy - pad * 0.25, bw - pad, fh + pad * 0.5, 4 * s)
      local shown = chat.input
      while f:getWidth(shown) > bw - pad * 3 and #shown > 0 do shown = shown:sub(2) end
      love.graphics.setColor(1, 1, 1, 1)
      love.graphics.print(shown, x + pad, iy)
      if (t * 2) % 2 < 1.2 then rect("fill", x + pad + f:getWidth(shown) + 1, iy + 2, math.max(1, s), fh - 4) end
      if shown == "" then
        love.graphics.setColor(1, 1, 1, 0.45)
        love.graphics.print(android() and "Say something to everyone in the world…" or "Say something to everyone in the world… (Enter sends, Esc closes)", x + pad + 4 * s, iy)
      end
    end
  end
end

-- the FULL SCREEN button (every native port; benpaq 2026-12-06): top left, there while the mouse moves, gone a few
-- seconds after it stops (like the web page's back button). F11 and Alt+Enter do the same.
local function drawFullscreen(s, W, H)
  local t = now()
  local idle = t - (O.mouseAt or -100)
  local a = idle < 2.5 and 1 or math.max(0, 1 - (idle - 2.5) / 0.4)
  if a <= 0 then return end
  local f = font(16 * s)
  local on = love.window.getFullscreen()
  local label = on and "EXIT FULL SCREEN  (F11)" or "FULL SCREEN  (F11)"
  local pad = math.floor(10 * s)
  local w, h = f:getWidth(label) + pad * 2 + 20 * s, f:getHeight() + pad * 1.2
  local x, y = math.floor(10 * s), math.floor(10 * s)
  love.graphics.setColor(0.03, 0.05, 0.07, 0.72 * a)
  rect("fill", x, y, w, h, h / 2)
  love.graphics.setColor(1, 1, 1, 0.25 * a)
  love.graphics.setLineWidth(math.max(1, s))
  rect("line", x, y, w, h, h / 2)
  -- (the four corners icon)
  local ix, iy, c = x + pad, y + h / 2 - 6.5 * s, 13 * s
  local k = 4.5 * s
  love.graphics.setColor(ACCENT[1], ACCENT[2], ACCENT[3], a)
  love.graphics.setLineWidth(math.max(1, 1.6 * s))
  if on then
    love.graphics.line(ix + k, iy, ix + k, iy + k, ix, iy + k)
    love.graphics.line(ix + c - k, iy, ix + c - k, iy + k, ix + c, iy + k)
    love.graphics.line(ix, iy + c - k, ix + k, iy + c - k, ix + k, iy + c)
    love.graphics.line(ix + c, iy + c - k, ix + c - k, iy + c - k, ix + c - k, iy + c)
  else
    love.graphics.line(ix, iy + k, ix, iy, ix + k, iy)
    love.graphics.line(ix + c - k, iy, ix + c, iy, ix + c, iy + k)
    love.graphics.line(ix, iy + c - k, ix, iy + c, ix + k, iy + c)
    love.graphics.line(ix + c - k, iy + c, ix + c, iy + c, ix + c, iy + c - k)
  end
  love.graphics.setFont(f)
  love.graphics.setColor(0.92, 0.95, 0.98, a)
  love.graphics.print(label, math.floor(ix + c + 7 * s), math.floor(y + (h - f:getHeight()) / 2))
  hits[#hits + 1] = { x = x, y = y, w = w, h = h, fn = O.fullscreen }
  -- the page's own buttons over the game (Pokémon Boundless: SAVES, LOOK, RULES; /tmp/native_buttons, one
  -- "<id>\t<label>" a line): beside it, the same look; a click presses the page's button (native:btn)
  local list = file("native_buttons")
  if list and list ~= "" then
    x = x + w + math.floor(8 * s)
    for line in (list .. "\n"):gmatch("([^\n]*)\n") do
      local id, text = line:match("^([%w%-]+)\t(.+)$")
      if id then
        text = text:upper()
        local bw = f:getWidth(text) + pad * 2
        love.graphics.setColor(0.03, 0.05, 0.07, 0.72 * a)
        rect("fill", x, y, bw, h, h / 2)
        love.graphics.setColor(1, 1, 1, 0.25 * a)
        love.graphics.setLineWidth(math.max(1, s))
        rect("line", x, y, bw, h, h / 2)
        love.graphics.setColor(0.92, 0.95, 0.98, a)
        love.graphics.print(text, math.floor(x + pad), math.floor(y + (h - f:getHeight()) / 2))
        hits[#hits + 1] = { x = x, y = y, w = bw, h = h, fn = function() send("native:btn?id=" .. id) end }
        x = x + bw + math.floor(6 * s)
      end
    end
  end
end

local function drawBadges(s, W, H)
  local f = font(12 * s)
  local pad = math.floor(5 * s)
  local x = W - pad
  local y = pad
  love.graphics.setFont(f)
  if ping.text then
    local dot = 7 * s
    local label = ping.small and "" or ping.text
    local w = dot + (label ~= "" and (f:getWidth(label) + pad * 1.6) or pad) + pad
    local h = f:getHeight() + pad
    x = x - w
    love.graphics.setColor(0, 0, 0, 0.5)
    rect("fill", x, y, w, h, h / 2)
    local ms = ping.ms or 0
    if ping.away then love.graphics.setColor(0.6, 0.6, 0.6, 1)
    elseif ms < 80 then love.graphics.setColor(0.3, 0.77, 0.45, 1)
    elseif ms < 160 then love.graphics.setColor(0.94, 0.71, 0.29, 1)
    else love.graphics.setColor(0.94, 0.42, 0.37, 1) end
    love.graphics.circle("fill", x + pad + dot / 2, y + h / 2, dot / 2)
    if label ~= "" then
      love.graphics.setColor(1, 1, 1, 0.9)
      love.graphics.print(label, x + pad * 1.6 + dot, y + pad / 2)
    end
    hits[#hits + 1] = { x = x, y = y, w = w, h = h, fn = function()
      ping.small = not ping.small
      pcall(love.filesystem.write, "native-ping.txt", ping.small and "dot" or "ms")
    end }
    x = x - pad
  end
  if chatOn() and not chat.typing then
    local label = android() and "CHAT" or "CHAT  T"
    local w, h = f:getWidth(label) + pad * 3, f:getHeight() + pad
    x = x - w
    love.graphics.setColor(0, 0, 0, 0.5)
    rect("fill", x, y, w, h, h / 2)
    love.graphics.setColor(1, 1, 1, 0.9)
    love.graphics.print(label, x + pad * 1.5, y + pad / 2)
    hits[#hits + 1] = { x = x, y = y, w = w, h = h, fn = openChat }
  end
end

local function drawToasts(s, W, H)
  local t = now()
  local cur = toasts[1]
  if not cur then return end
  cur.t0 = cur.t0 or t
  local life = cur.kind == "note" and 9 or 5.5
  local age = t - cur.t0
  if age > life then table.remove(toasts, 1) return end
  local a = math.min(1, age / 0.25, (life - age) / 0.4)
  local f1, f2 = font(15 * s), font(13 * s)
  local w = math.min(W - 40 * s, 430 * s)
  local pad = 12 * s
  -- (both wrap: a game's own note is one long title, and it ran out of the box)
  local title, text = cur.title or "", cur.text or ""
  local _, hl = f1:getWrap(title, w - pad * 2)
  local _, tl = f2:getWrap(text, w - pad * 2)
  local titleH = math.max(1, #hl) * f1:getHeight()
  local h = pad * 2 + titleH + (text ~= "" and (#tl * f2:getHeight() + 4 * s) or 0)
  local x, y = math.floor((W - w) / 2), math.floor(14 * s + (1 - a) * -10 * s)
  local c = cur.kind == "ach" and GOLD or cur.kind == "note" and { 0.94, 0.42, 0.37 } or ACCENT
  love.graphics.setColor(0.06, 0.08, 0.12, 0.94 * a)
  rect("fill", x, y, w, h, 8 * s)
  love.graphics.setColor(c[1], c[2], c[3], a)
  love.graphics.setLineWidth(math.max(1, 2 * s))
  rect("line", x, y, w, h, 8 * s)
  love.graphics.setFont(f1)
  love.graphics.printf(title, x + pad, y + pad, w - pad * 2, "left")
  love.graphics.setFont(f2)
  love.graphics.setColor(0.88, 0.91, 0.95, a)
  love.graphics.printf(text, x + pad, y + pad + titleH + 4 * s, w - pad * 2, "left")
end

-- the game stopped on an error: its own screen says so, the overlay steps aside (and stops taking keys)
function O.stop() O.stopped = true; pcall(shutChat) end

function O.draw()
  hits = { down = hits.down }
  if not love.graphics.isActive or not love.graphics.isActive() then return end
  love.graphics.push("all")
  local ok, err = pcall(function()
    love.graphics.setCanvas()
    love.graphics.origin()
    love.graphics.setScissor()
    love.graphics.setShader()
    love.graphics.setBlendMode("alpha")
    love.graphics.setLineWidth(1)
    local s, W, H = scale()
    if O.stopped then
      -- (the game's own crash screen: nothing over it)
    elseif rom.state ~= "" or rom.progress then
      drawRom(s, W, H)
    else
      drawChat(s, W, H)
      drawBadges(s, W, H)
    end
    if not O.stopped and love.window and love.window.getFullscreen and not android() then drawFullscreen(s, W, H) end
    drawToasts(s, W, H)
  end)
  love.graphics.pop()
  if not ok and not O.warned then O.warned = true print("[native] overlay: " .. tostring(err)) end
end

return O
