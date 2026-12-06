-- test/native-love.test.js: stands in for the web build's conf.lua (the app keeps it as conf_web.lua): no window
function love.conf(t)
  t.identity = "armeniabot-native-test-emerald"
  t.window = false
  t.modules.window, t.modules.graphics, t.modules.audio, t.modules.sound = false, false, false, false
  t.modules.joystick, t.modules.physics, t.modules.video = false, false, false
end
