-- test/boundless-love.test.js: stands in for Pokémon Boundless's web conf.lua (kept as conf_web.lua): a small window
function love.conf(t)
  t.identity = "armeniabot-boundless-love-test"
  t.window.width, t.window.height = 320, 288
  t.modules.audio, t.modules.sound, t.modules.joystick, t.modules.physics, t.modules.video = false, false, false, false, false
end
