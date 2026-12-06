-- Procedural Crystal's own settings for the native layer (native/common): its name, colour, window and ROM.
return {
  id = "crystal",
  title = "Procedural Crystal",
  accent = { 0.56, 0.94, 1.0 },                 -- #8ff0ff
  width = 960, height = 864, unit = 144,        -- 6x the Game Boy screen (10:9)
  rom = {
    game = "Pokémon Crystal",
    what = "A clean Pokémon Crystal (.gbc), or a .zip with it inside.",
  },
}
