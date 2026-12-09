# armeniabot: no speed-up (benpaq 2026-11-13: "speed up should NOT be a thing!"). The game's own fast-forward
# ("Better Fast-forward Mode": hold or toggle a button to skip frames) is switched off, and its three settings are gone
# from the Gameplay options. Everyone plays at the same speed.
$GameSpeed = 0
$CanToggle = false
def pbAllowSpeedup
  $CanToggle = false
end

module Graphics
  def self.get_speedup_speed
    0
  end
end

class GameplayOptionsScene
  unless method_defined?(:armenia_speed_options)
    alias_method :armenia_speed_options, :pbGetOptions
    def pbGetOptions(*args)
      armenia_speed_options(*args).reject { |o| (o.name.to_s rescue "").start_with?(_INTL("Speed-up"), "Speed-up") }
    end
  end
end
