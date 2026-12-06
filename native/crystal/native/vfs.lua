-- Procedural Crystal, native (armeniabot Activities for Windows): the web build's /tmp, kept in memory.
--
-- In the browser the game and its page talk through little files in /tmp (the page reads /tmp/coop_out, writes
-- /tmp/coop_in, hands over the ROM as /tmp/web_pick/first.gbc...). The game's own code does that with io.open and
-- os.remove, through the web conf (conf_web.lua) and its pcg_web module. Here the same paths live in this table
-- instead of on the disk, and every change is told to the app (bridge.lua), which does the page's part. Nothing
-- else about io changes: any other path is the real disk, as before.
local V = { files = {} }
local realOpen, realRemove, realRename, realLines = io.open, os.remove, os.rename, io.lines

local function virtual(p) return type(p) == "string" and p:sub(1, 5) == "/tmp/" end
V.virtual = virtual

-- what the app should hear about (set by bridge.lua): changed(path, text) / removed(path)
V.changed, V.removed = function() end, function() end

local function commit(path, text)
  if V.files[path] == text then return end
  V.files[path] = text
  V.changed(path, text)
end

function V.get(path) return V.files[path] end
-- from the native layer itself (the chat box...): kept and told to the app, like the game's own writes
function V.write(path, text) commit(path, text) end
function V.remove(path) if V.files[path] ~= nil then V.files[path] = nil; V.removed(path) end end
-- from the app: no echo back to it
function V.put(path, text) V.files[path] = text end
function V.drop(path) V.files[path] = nil end

-- a file handle over one entry (enough of Lua's file methods for the game's readFile/writeFile and the ROM reader)
local Handle = {}
Handle.__index = Handle
function Handle:read(...)
  local n = select("#", ...)
  if n == 0 then return self:read("*l") end
  local out = {}
  for i = 1, n do
    local f = select(i, ...)
    local data, pos = self.data, self.pos
    local r
    if type(f) == "number" then
      if pos > #data then r = nil
      elseif f == 0 then r = "" else r = data:sub(pos, pos + f - 1); self.pos = pos + #r end
    else
      f = tostring(f):gsub("^%*", "")
      local c = f:sub(1, 1)
      if c == "a" then r = data:sub(pos); self.pos = #data + 1
      elseif c == "l" or c == "L" then
        if pos > #data then r = nil else
          local e = data:find("\n", pos, true)
          if e then r = data:sub(pos, c == "L" and e or e - 1); self.pos = e + 1
          else r = data:sub(pos); self.pos = #data + 1 end
        end
      elseif c == "n" then
        local s, e = data:find("^%s*[-+]?%d*%.?%d+[eE]?[-+]?%d*", pos)
        if s then r = tonumber(data:sub(s, e)); self.pos = e + 1 else r = nil end
      else error("bad argument to 'read' (invalid format)", 2) end
    end
    out[i] = r
    if r == nil then break end
  end
  return unpack(out, 1, n)
end
function Handle:lines()
  return function() return self:read("*l") end
end
function Handle:write(...)
  if not self.writable then return nil, "file not open for writing" end
  for i = 1, select("#", ...) do
    local s = select(i, ...)
    self.parts[#self.parts + 1] = tostring(s)
  end
  return self
end
function Handle:seek(whence, off)
  whence, off = whence or "cur", off or 0
  if self.writable then self:flush() end
  local size = #(self.data or "")
  local base = whence == "set" and 1 or whence == "end" and size + 1 or self.pos
  self.pos = math.max(1, math.min(size + 1, base + off))
  return self.pos - 1
end
function Handle:flush()
  if self.writable then
    self.data = (self.data or "") .. table.concat(self.parts)
    self.parts = {}
    commit(self.path, self.data)
  end
  return self
end
function Handle:setvbuf() return true end
function Handle:close()
  if self.closed then return nil, "attempt to use a closed file" end
  self:flush()
  self.closed = true
  return true
end
Handle.__tostring = function(self) return "file (native /tmp) " .. self.path end

function V.open(path, mode)
  mode = mode or "r"
  local m = mode:sub(1, 1)
  if m == "r" then
    local d = V.files[path]
    if d == nil then return nil, path .. ": No such file or directory", 2 end
    return setmetatable({ path = path, data = d, pos = 1, parts = {}, writable = mode:find("+", 1, true) ~= nil }, Handle)
  end
  local start = (m == "a") and (V.files[path] or "") or ""
  -- (nothing is told until it is closed or flushed, so the app never sees a file half written)
  return setmetatable({ path = path, data = start, pos = #start + 1, parts = {}, writable = true }, Handle)
end

function V.install()
  io.open = function(path, mode, ...)
    if virtual(path) then return V.open(path, mode) end
    return realOpen(path, mode, ...)
  end
  io.lines = function(path, ...)
    if virtual(path) then
      local h, err = V.open(path, "r")
      if not h then error(err, 2) end
      return h:lines()
    end
    return realLines(path, ...)
  end
  os.remove = function(path, ...)
    if virtual(path) then
      if V.files[path] == nil then return nil, path .. ": No such file or directory", 2 end
      V.files[path] = nil
      V.removed(path)
      return true
    end
    return realRemove(path, ...)
  end
  os.rename = function(a, b, ...)
    if virtual(a) or virtual(b) then
      if not (virtual(a) and virtual(b)) or V.files[a] == nil then return nil, a .. ": cannot rename", 2 end
      local d = V.files[a]
      V.files[a] = nil
      V.removed(a)
      commit(b, d)
      return true
    end
    return realRename(a, b, ...)
  end
end

return V
