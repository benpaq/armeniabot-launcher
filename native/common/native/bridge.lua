-- The native ports (Procedural Crystal, Custom Emerald): the line to the armeniabot Activities app.
--
-- The app starts the game and listens on 127.0.0.1 (a port and a one-time key in the environment). Everything the web
-- page used to do for the game happens in the app: the save to and from the bot, the link to the other players, the
-- server's settings, avatars, achievements, Poképile, the crash log. The two sides only swap the web build's /tmp
-- files, so the game's own code is the same as on the web. Each message: "<op> <length> <name>\n" + <length> bytes.
--   game -> app: H (hello, the key), W (a /tmp file changed), D (removed), U (a pcgweb: link), L (a printed line),
--                E (the game stopped on an error), Q (quitting)
--   app -> game: W, D, G (everything for the start is in), X (close, the app asks), F (come to the front)
local B = { on = {}, up = false, out = {}, outN = 0 }
local socket = nil
local sock, inbuf = nil, ""

local function frame(op, name, data)
  data = data or ""
  return ("%s %d %s\n"):format(op, #data, (name ~= nil and name ~= "") and name or "-") .. data
end

function B.connect(port, key, timeout)
  local ok, s = pcall(require, "socket")
  if not ok then return false, "no socket module" end
  socket = s
  local c = socket.tcp()
  c:settimeout(timeout or 5)
  local r, err = c:connect("127.0.0.1", tonumber(port))
  if not r then return false, err end
  c:setoption("tcp-nodelay", true)
  c:settimeout(0)
  sock = c
  B.up = true
  B.send("H", (require("native.game").id or "game"), key or "")
  return true
end

function B.send(op, name, data)
  if not sock then return end
  B.outN = B.outN + 1
  B.out[B.outN] = frame(op, name, data)
end

local pending, pendingAt = nil, 1
local function flush()
  if not sock then return end
  while true do
    if not pending then
      if B.outN == 0 then return end
      pending, pendingAt = table.concat(B.out, "", 1, B.outN), 1
      B.out, B.outN = {}, 0
    end
    local last, err, partial = sock:send(pending, pendingAt)
    last = last or partial
    if last and last >= #pending then pending = nil
    else
      if last and last >= pendingAt then pendingAt = last + 1 end
      if err == "closed" then B.lost("closed") end
      return
    end
  end
end

-- (reads every whole message by its place in the buffer and cuts the buffer once at the end: after the PC slept, the
-- app's backlog can be thousands of messages, and cutting the rest of the buffer off after each one copied it again
-- for every message, gigabytes of copies, and the game's memory blew up on waking)
local function dispatch()
  local at = 1
  while true do
    local nl = inbuf:find("\n", at, true)
    if not nl then break end
    local op, len, name = inbuf:sub(at, nl - 1):match("^(%u) (%d+) (.*)$")
    if not op then B.lost("bad message"); return end
    len = tonumber(len)
    if #inbuf < nl + len then break end
    local data = inbuf:sub(nl + 1, nl + len)
    at = nl + len + 1
    local fn = B.on[op]
    if fn then
      local ok, err = pcall(fn, name ~= "-" and name or "", data)
      if not ok then print("[native] bridge " .. op .. ": " .. tostring(err)) end
    end
  end
  if at > 1 then inbuf = inbuf:sub(at) end
end

function B.pump()
  if not sock then return end
  flush()
  if not sock then return end
  local data, err, partial = sock:receive("*a")
  local got = data or partial
  if got and got ~= "" then inbuf = inbuf .. got; dispatch() end
  if err == "closed" then B.lost("closed") end
end

-- the app went away (it closed, or crashed): the game keeps running on its own, as a page would without its bot
function B.lost(why)
  if not sock then return end
  pcall(sock.close, sock)
  sock = nil
  B.up = false
  if B.onLost then pcall(B.onLost, why) end
end

-- wait (blocking, at the start only) until the app says everything is in
function B.waitFor(op, seconds)
  local deadline = socket.gettime() + (seconds or 30)
  local seen = false
  local was = B.on[op]
  B.on[op] = function(...) seen = true; if was then return was(...) end end
  while not seen and sock and socket.gettime() < deadline do
    B.pump()
    if not seen then socket.sleep(0.005) end
  end
  B.on[op] = was
  return seen
end

-- everything out before the process ends (quitting, or the error screen)
function B.drain(seconds)
  if not sock then return end
  local deadline = socket.gettime() + (seconds or 1)
  repeat
    flush()
    if not pending and B.outN == 0 then return true end
    socket.sleep(0.005)
  until not sock or socket.gettime() > deadline
end

return B
