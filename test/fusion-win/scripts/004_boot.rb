# armeniabot: no opening movie and no title screen. The lobby page asks what to do (Continue a save file, New Game,
# New Game +, Options first, language) and writes it to <save folder>/_armenia_boot before the game's first frame:
#   {"action":"continue"|"new"|"ngp", "file":"File A" (optional), "options":true|false, "lang":0..3 (optional)}
# The game then goes straight to the map. If the game comes back to the title later (e.g. after changing language),
# it shows the game's own load menu, without the movie.
module ArmeniaBoot
  @choice = nil
  @used = false

  def self.path
    (System.data_directory rescue ".").to_s.sub(/\/+\z/, "") + "/_armenia_boot"
  end

  # what the lobby asked for (read once)
  def self.choice
    return @choice if @choice
    c = {}
    begin
      if File.exist?(self.path)
        text = File.open(self.path, "rb") { |f| f.read }
        c = ArmeniaJSON.parse(text)
        c = {} unless c.is_a?(Hash)
      else
        self.log("no choice file at #{self.path}: #{(Dir.entries(File.dirname(self.path)) rescue $!.message).inspect}")
      end
    rescue StandardError => e
      self.log("choice: #{e.class} #{e.message}")
      c = {}
    end
    @choice = c
  end

  # the first call to the title gets the lobby's choice; later calls get nil
  def self.take
    return nil if @used
    @used = true
    c = self.choice   # (read before the file goes)
    File.delete(self.path) rescue nil
    c
  end

  def self.lang
    l = self.choice["lang"]
    l.is_a?(Integer) ? l : nil
  end

  def self.log(text)
    echoln("[armenia] boot: #{text}") rescue nil
    ArmeniaNet.send({ "t" => "log", "text" => "boot: #{text}" }) rescue nil
  end
end

# a new slot has no save, and the game would ask for a language here: the lobby already picked one
alias armenia_pbChooseLanguage pbChooseLanguage unless defined?(armenia_pbChooseLanguage)
def pbChooseLanguage(*args)
  l = ArmeniaBoot.lang
  n = (Settings::LANGUAGES[Settings::GAME_ID].length rescue 1)
  return l if l && l >= 0 && l < n
  return 0 if ArmeniaBoot.choice["action"]
  armenia_pbChooseLanguage(*args)
end

class PokemonLoadScreen
  # the lobby's choice, done the way the game's own load menu does it
  def armenia_boot(c)
    action = c["action"].to_s
    file = c["file"].to_s
    file = nil if file.empty? || !(SaveData::AUTO_SLOTS + SaveData::MANUAL_SLOTS).include?(file) ||
                  !File.file?(SaveData.get_full_path(file))
    file ||= SaveData.get_newest_save_slot
    @selected_file = file
    @save_data = file ? load_save_file(SaveData.get_full_path(file)) : {}
    @save_data = {} unless @save_data.is_a?(Hash)
    have = !@save_data.empty?
    l = ArmeniaBoot.lang
    if l && have && l != $PokemonSystem.language
      $PokemonSystem.language = l
      MessageConfig.pbResetSystemFontName rescue nil
      pbLoadMessages("Data/" + Settings::LANGUAGES[Settings::GAME_ID][l][1]) rescue nil
    end
    if c["options"]
      pbFadeOutIn do
        scene = PokemonGameOption_Scene.new
        screen = PokemonOptionScreen.new(scene)
        screen.pbStartScreen(true)
      end
    end
    action = "new" if action == "continue" && !have
    ngp_ok = have && (@save_data[:player].new_game_plus_unlocked rescue false)
    action = "new" if action == "ngp" && !ngp_ok
    ArmeniaBoot.log("#{action} #{file || '-'}")
    case action
    when "continue"
      Game.load(@save_data)
      $game_switches[SWITCH_V5_1] = true rescue nil
      ensureCorrectDifficulty rescue nil
      setGameMode rescue nil
      initialize_alt_sprite_substitutions rescue nil
      $PokemonGlobal.autogen_sprites_cache = {} rescue nil
      preload_party(@save_data[:player]) rescue nil
    when "ngp"
      Game.start_new(true, @save_data[:bag], @save_data[:storage_system], @save_data[:player])
      initialize_alt_sprite_substitutions rescue nil
      @save_data[:player].new_game_plus_unlocked = true
    else
      Game.start_new(ngp_ok)
      initialize_alt_sprite_substitutions rescue nil
      @save_data[:player].new_game_plus_unlocked = ngp_ok if @save_data[:player]
    end
  end
end

# (999_Main defines pbCallTitle after this file, so the title scene itself is replaced)
class Scene_Intro
  def main
    Graphics.transition(0)
    c = ArmeniaBoot.take
    if c && !c.empty?
      PokemonLoadScreen.new(nil).armenia_boot(c)
    else
      # no lobby choice (or back at the title later): the game's own load menu, without the movie
      sscene = PokemonLoad_Scene.new
      sscreen = PokemonLoadScreen.new(sscene)
      sscreen.pbStartLoadScreen
    end
    Graphics.freeze
  end
end

# The new-game intro first asks where the game was downloaded from (common event 108) and, for some answers, quits the
# game to open a web page. This copy comes from the game's own GitHub through the bot, so that question is skipped.
class Interpreter
  alias_method :armenia_command_117, :command_117 unless method_defined?(:armenia_command_117)
  def command_117
    return true if @parameters && @parameters[0] == 108
    armenia_command_117
  end
end
