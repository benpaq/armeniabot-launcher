# TEST ONLY (Windows run of the native port, .github/workflows/fusion-wintest.yml): pictures of the game at a few
# moments into the save folder (the app sends them on like save files), presses through the intro, then quits.
module ArmeniaTest
  @f = 0
  SHOTS = [240, 700, 1300, 2000, 2700]
  def self.tick
    @f += 1
    if SHOTS.include?(@f)
      begin
        b = Graphics.snap_to_bitmap
        b.to_file(System.data_directory.to_s.sub(/\/+\z/, "") + "/shot#{@f}.png")
        b.dispose
      rescue StandardError => e
        ArmeniaNet.send({ "t" => "log", "text" => "test: snap #{e.class} #{e.message}" })
      end
      ArmeniaNet.send({ "t" => "log", "text" => "test: frame #{@f} scene=#{$scene.class} map=#{($game_map.map_id rescue '-')} dir=#{System.data_directory}" })
    end
    if @f == 1900
      begin
        pbSave rescue Game.save rescue nil
        ArmeniaNet.send({ "t" => "log", "text" => "test: saved? #{Dir.entries(System.data_directory).inspect}" })
      rescue StandardError => e
        ArmeniaNet.send({ "t" => "log", "text" => "test: save #{e.class} #{e.message}" })
      end
    end
    exit!(0) if @f == 2800
  end
end
module Graphics
  class << self
    alias_method :armenia_test_update, :update
    def update(*args)
      armenia_test_update(*args)
      ArmeniaTest.tick rescue nil
    end
  end
end
