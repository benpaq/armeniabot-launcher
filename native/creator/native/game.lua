-- Custom Emerald's own settings for the native layer (native/common): its name, colour, window and ROM.
return {
  id = "creator",
  title = "Custom Emerald",
  accent = { 0.50, 0.88, 0.66 },                -- #7fe0a8, its library colour
  width = 960, height = 640, unit = 160,        -- 4x the Game Boy Advance screen (3:2)
  rom = {
    game = "Pokémon Emerald",
    what = "A clean Pokémon Emerald (USA/Europe, .gba), or a .zip with it inside.",
  },
}
