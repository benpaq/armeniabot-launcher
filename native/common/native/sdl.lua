-- Procedural Crystal, native: SDL's own "bring the window to the front", which LÖVE 11 doesn't offer (LuaJIT's ffi
-- calls SDL2.dll, already part of LÖVE). Does nothing where it can't.
local S = {}
local lib = nil
local function load()
  if lib ~= nil then return lib end
  lib = false
  local okF, ffi = pcall(require, "ffi")
  if not okF then return lib end
  pcall(ffi.cdef, [[
    typedef struct SDL_Window SDL_Window;
    SDL_Window *SDL_GL_GetCurrentWindow(void);
    void SDL_RaiseWindow(SDL_Window *window);
    void SDL_HideWindow(SDL_Window *window);
    void SDL_ShowWindow(SDL_Window *window);
  ]])
  for _, name in ipairs({ "SDL2", "libSDL2-2.0.so.0" }) do
    local ok, l = pcall(ffi.load, name)
    if ok then lib = l break end
  end
  if not lib then pcall(function() local C = ffi.C; local _ = C.SDL_RaiseWindow; lib = C end) end
  return lib
end
function S.raise()
  local l = load()
  if not l then return false end
  return pcall(function() local w = l.SDL_GL_GetCurrentWindow(); if w ~= nil then l.SDL_RaiseWindow(w) end end)
end
-- (Pokémon Boundless, build 36) out of sight while its lobby is up, and back when you play: no taskbar button meanwhile
local function call(fn)
  local l = load()
  if not l then return false end
  return pcall(function() local w = l.SDL_GL_GetCurrentWindow(); if w ~= nil then l[fn](w) end end)
end
function S.hide() return call("SDL_HideWindow") end
function S.show() return call("SDL_ShowWindow") end
return S
