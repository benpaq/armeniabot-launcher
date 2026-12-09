# armeniabot: CO-OP RUNS (like Platinum's). A co-op run is a save you start together with one friend in the lobby, and
# you can only play it together with that friend (they play their own co-op run save at the same time):
#   - you're always a team (no leaving, no teaming up with someone else in this save)
#   - when your friend isn't in the game, your game waits for them (the page shows "Waiting for ...")
#   - shared story: what one of you does in an event (story steps, beaten trainers, gyms and badges, items found and
#     given) happens in both saves. Gift Pokémon and Pokémon met in events (legendaries, trades) stay each player's own.
#   - the same randomizer: the one who started the run (the leader) decides it; the friend's game copies the leader's
#     randomizer settings and tables.
# The lobby starts a co-op run with {"action":"new","coop":{"run":id,"with":friend id,"name":friend's name,"leader":bool}}.
class PokemonGlobalMetadata
  attr_accessor :armenia_run, :armenia_story
end

module ArmeniaRun
  GRACE = 600         # frames at the start before the game waits for the friend (they may still be loading)
  MISSING = 150       # frames the friend can be gone before the game waits
  @present_at = 0
  @started_at = nil
  @was_present = false
  @waiting = false
  @last_team = -9999
  @last_ask = -9999

  def self.data
    d = ($PokemonGlobal.armenia_run rescue nil)
    d.is_a?(Hash) && !d["with"].to_s.empty? ? d : nil
  end

  def self.active?
    !data.nil?
  end

  def self.partner
    d = data
    d ? d["with"].to_s : nil
  end

  def self.partner?(id)
    active? && partner == id.to_s
  end

  def self.partner_name
    d = data
    d ? (d["name"] || "your friend").to_s : ""
  end

  def self.leader?
    d = data
    d ? !!d["leader"] : false
  end

  def self.id
    d = data
    d ? d["run"].to_s : nil
  end

  # for the save card in the lobby
  def self.info
    d = data
    return nil unless d
    { "run" => d["run"].to_s, "with" => d["with"].to_s, "name" => d["name"].to_s, "leader" => !!d["leader"] }
  end

  def self.setup(c)
    return unless c.is_a?(Hash) && $PokemonGlobal
    run = c["run"].to_s[0, 40]
    with = c["with"].to_s[0, 30]
    return if run.empty? || with.empty?
    $PokemonGlobal.armenia_run = { "run" => run, "with" => with, "name" => c["name"].to_s[0, 32], "leader" => !!c["leader"] }
    ArmeniaBoot.log("co-op run #{run} with #{with} (#{c['leader'] ? 'leader' : 'friend'})") rescue nil
  end

  # is the friend in the game, playing this run's save?
  def self.present?
    p = ArmeniaCoop.peers[partner]
    p && p.run.to_s == id
  end

  def self.tell_page
    ArmeniaNet.send({ "t" => "run", "info" => info })
  end

  # every frame on the map
  def self.update
    return unless active?
    now = ArmeniaNet.frame
    unless @started_at
      @started_at = now
      tell_page
    end
    if present?
      @present_at = now
      unless @was_present
        @was_present = true
        ArmeniaStory.hello
      end
      # always a team with the friend
      if ArmeniaCoop.team != partner && now - @last_team > 60
        @last_team = now
        ArmeniaCoop.set_team(partner, partner_name)
      end
      ArmeniaStory.update
      ArmeniaRando.update
    else
      @was_present = false
      gone_for = now - [@present_at, @started_at].max
      limit = @present_at > 0 ? MISSING : GRACE
      wait_for_friend if gone_for > limit && ArmeniaCoop.map_free?
    end
  end

  # the game stops until the friend is back (the page shows who we're waiting for, and "Back to saves")
  def self.wait_for_friend
    return if @waiting
    @waiting = true
    ArmeniaNet.send({ "t" => "runWait", "on" => true, "name" => partner_name })
    shade = Sprite.new
    shade.z = 99_999
    shade.bitmap = Bitmap.new(Graphics.width, Graphics.height)
    shade.bitmap.fill_rect(0, 0, Graphics.width, Graphics.height, Color.new(0, 0, 0, 150))
    pbSetSystemFont(shade.bitmap) rescue nil
    shade.bitmap.font.color = Color.new(255, 255, 255)
    shade.bitmap.draw_text(0, Graphics.height / 2 - 32, Graphics.width, 32, _INTL("Co-op run with {1}", partner_name), 1)
    shade.bitmap.draw_text(0, Graphics.height / 2, Graphics.width, 32, _INTL("Waiting for them to join you..."), 1)
    begin
      until present?
        Graphics.update
        Input.update
        ArmeniaCoop.send_me rescue nil
      end
    ensure
      shade.bitmap.dispose
      shade.dispose
      @waiting = false
      @present_at = ArmeniaNet.frame
      ArmeniaNet.send({ "t" => "runWait", "on" => false })
    end
    ArmeniaCoop.toast("#{partner_name} is back!")
  end

  # messages from the friend (through the LINK "duo" channel)
  def self.message(from, body)
    return unless partner?(from)
    case body["k"]
    when "story" then ArmeniaStory.got(body)
    when "storyHave" then ArmeniaStory.resend(body["got"].to_i)
    when "randoAsk" then ArmeniaRando.asked(body)
    when "rando" then ArmeniaRando.got(body)
    end
  end
end

# ---- the lobby's choice: a new co-op run ----
class PokemonLoadScreen
  unless method_defined?(:armenia_run_boot)
    alias_method :armenia_run_boot, :armenia_boot
    def armenia_boot(c)
      armenia_run_boot(c)
      if c["coop"].is_a?(Hash) && %w[new ngp].include?(c["action"].to_s)
        ArmeniaRun.setup(c["coop"])
      end
    end
  end
end

# ---- LINK in a co-op run: no leaving the friend, nobody else ----
module ArmeniaCoop
  class << self
    unless method_defined?(:armenia_run_act)
      alias_method :armenia_run_act, :act
      def act(what, id, name)
        if ArmeniaRun.active?
          if what == :leave && ArmeniaRun.partner?(id)
            return pbMessage(_INTL("This is your co-op run with {1}: you stay a team.", name))
          end
          if what == :invite && !ArmeniaRun.partner?(id)
            return pbMessage(_INTL("This save is your co-op run with {1}. Team up with others in a solo save.", ArmeniaRun.partner_name))
          end
        end
        armenia_run_act(what, id, name)
      end
    end
    unless method_defined?(:armenia_run_answer_invite)
      alias_method :armenia_run_answer_invite, :answer_invite
      def answer_invite(id, name)
        if ArmeniaRun.active?
          to(id, { "k" => ArmeniaRun.partner?(id) ? "accept" : "decline" })
          set_team(id, name) if ArmeniaRun.partner?(id)
          return
        end
        armenia_run_answer_invite(id, name)
      end
    end
  end
end

# ---- shared story ----
module ArmeniaStory
  LOG_MAX = 600
  # randomizer and game-mode switches are the leader's (ArmeniaRando); the rest of these are per player or not story
  SW_DENY = /\As:|random|rnd|rand_|randomi|gamemode|mode|turbo|autosave|intro|temp|\Atest\z|lock player|block-opening|selectingclothes|freeze_time|outfit|cheat|debug|converted|up.to.date|version|playing from|v4\.|v5\.|\Av \d|demo|3d mode|scenemotion|sliding|exp\.all|autohook|no_repel|override|in battle|timer|faster bike|single_pokemon|spm_|double_abilities|no_levels|no money lost|shiny wild|fused wild|double wild|can't catch|disable_exp|canforfeit|healing-messages|no_bump|disptp|superslow|not the first|starting over|choosing starter|fusion waves|running-|forcing-fusion|force fuse|teleporting pokemon|fleeing pokemon|exploding pokemon|dont randomize|special - |mixed_starters|new game plus|nightmareeffect|on_top|back indoor|tv-on|pokedex_synced|been to |visited |trainer house|th-\d/i
  VAR_DENY = /temp|rand|time|cursor|elevator|price|money|debt|bet|card|blackjack|gambl|choice|name|age\b|gender|position|_x\b|_y\b|x pos|y pos|steps|count|\bnb|total|stat|score|turbo|autosave|sliding|battleui|scenemotion|icons|save_slot|bst|range|daily|selection|shop|wondertrade|record|highest|lap|coin|\btp|death|override|level|speed|mode|custom|tokens|won|loss|lottery|sale|curr|array|of the day|video|hue|moon|weather|map|artist|gallery|sprite|tip|coffee|joke|truck|aleatoire|prev|party|hotel|radio|crimes|eggs|contest|trainer_house|th-|diff|course|fused|candy|candies|starter|rival|karma|payout|boss|legendary|rate|lounge|factory|tower|minigame|pikachu|piano|doll|dance|passcode|index|trainer_[xy]|power %|batter|amount|argent|wins|lost\b|bonus|multiplier|meters|times|traded|price|cost|spent/i
  @buf = nil
  @own = false        # this event gave a Pokémon or started an event battle: it stays this player's own
  @give = 0           # inside pbItemBall / pbReceiveItem
  @rec = false        # inside the main map interpreter (or a common event it called)
  @queue = {}         # the friend's packets waiting for a free map: n -> packet
  @badges = nil
  @sw_deny = nil
  @var_deny = nil

  class << self
    attr_accessor :rec, :give
  end

  def self.state
    s = ($PokemonGlobal.armenia_story rescue nil)
    unless s.is_a?(Hash)
      s = { "seq" => 0, "got" => 0, "log" => [] }
      $PokemonGlobal.armenia_story = s if $PokemonGlobal
    end
    s
  end

  def self.names(kind)
    list = (kind == :sw ? $data_system.switches : $data_system.variables) rescue []
    list || []
  end

  def self.sw_ok?(id)
    @sw_deny ||= begin
      deny = {}
      names(:sw).each_with_index { |n, i| deny[i] = true if n.to_s.strip.empty? || n.to_s =~ SW_DENY }
      ArmeniaRando::SWITCHES.each { |i| deny[i] = true }
      deny
    end
    !@sw_deny[id]
  end

  def self.var_ok?(id)
    @var_deny ||= begin
      deny = {}
      names(:var).each_with_index { |n, i| deny[i] = true if n.to_s.strip.empty? || n.to_s =~ VAR_DENY }
      ArmeniaRando::VARIABLES.each { |i| deny[i] = true }
      deny
    end
    !@var_deny[id]
  end

  def self.recording?
    @rec && ArmeniaRun.active? && !@applying
  end

  def self.buf
    @buf ||= { "sw" => {}, "var" => {}, "ss" => {}, "it" => [], "ev" => nil }
  end

  def self.note_event(interp)
    b = buf
    b["ev"] ||= [(interp.instance_variable_get(:@map_id) rescue 0), (interp.instance_variable_get(:@event_id) rescue 0)]
  end

  def self.switch(id, v)
    return unless recording? && id.is_a?(Integer) && sw_ok?(id)
    buf["sw"][id] = v ? true : false
  end

  def self.variable(id, v)
    return unless recording? && id.is_a?(Integer) && v.is_a?(Integer) && var_ok?(id)
    buf["var"][id] = v
  end

  def self.self_switch(key, v)
    return unless recording? && key.is_a?(Array) && key.length == 3
    buf["ss"][key] = v ? true : false
  end

  def self.item(item, qty)
    return unless recording? && @give > 0
    sym = (GameData::Item.get(item).id rescue nil)
    buf["it"] << [sym.to_s, qty.to_i] if sym && qty.to_i > 0
  end

  def self.keep_own!
    @own = true if recording?
  end

  # the event ended: send what changed to the friend
  def self.flush
    b = @buf
    @buf = nil
    own = @own
    @own = false
    return unless b && ArmeniaRun.active?
    new_badges = []
    have = (($Trainer.badges rescue []) || []).each_index.select { |i| $Trainer.badges[i] }
    @badges ||= have
    new_badges = have - @badges
    @badges = have
    if own
      echoln("[armenia] story: event #{b['ev'].inspect} gave a Pokémon or a battle: not shared") rescue nil
      return
    end
    return if b["sw"].empty? && b["var"].empty? && b["ss"].empty? && b["it"].empty? && new_badges.empty?
    s = state
    s["seq"] += 1
    pk = { "k" => "story", "n" => s["seq"], "ev" => b["ev"],
           "sw" => b["sw"].to_a, "var" => b["var"].to_a, "ss" => b["ss"].map { |k, v| k + [v] },
           "it" => b["it"], "b" => new_badges, "where" => ($game_map.name rescue "") }
    s["log"] << pk
    s["log"].shift while s["log"].length > LOG_MAX
    ArmeniaCoop.to(ArmeniaRun.partner, pk)
  end

  # the friend came back: tell them how far we got with their story, they send what we missed
  def self.hello
    ArmeniaCoop.to(ArmeniaRun.partner, { "k" => "storyHave", "got" => state["got"] })
    @badges = (($Trainer.badges rescue []) || []).each_index.select { |i| $Trainer.badges[i] }
  end

  def self.resend(got)
    state["log"].each { |pk| ArmeniaCoop.to(ArmeniaRun.partner, pk) if pk["n"].to_i > got }
  end

  def self.got(pk)
    n = pk["n"].to_i
    s = state
    return if n <= s["got"] || @queue[n]
    @queue[n] = pk
  end

  # every frame on the map with the friend around: apply their story when nothing is going on
  def self.update
    flush if @buf && !(pbMapInterpreterRunning? rescue true)
    return if @queue.empty?
    s = state
    nxt = @queue[s["got"] + 1]
    unless nxt
      # a gap (a packet got lost): ask again, now and then
      if ArmeniaNet.frame - (@asked_at || -9999) > 300
        @asked_at = ArmeniaNet.frame
        ArmeniaCoop.to(ArmeniaRun.partner, { "k" => "storyHave", "got" => s["got"] })
      end
      @queue.delete_if { |k, _| k <= s["got"] }
      return
    end
    return unless ArmeniaCoop.map_free?
    @queue.delete(s["got"] + 1)
    apply(nxt)
    s["got"] = nxt["n"].to_i
  end

  def self.apply(pk)
    @applying = true
    said = []
    Array(pk["sw"]).each do |id, v|
      id = id.to_i
      $game_switches[id] = !!v if sw_ok?(id)
    end
    Array(pk["var"]).each do |id, v|
      id = id.to_i
      next unless var_ok?(id) && v.is_a?(Integer)
      cur = $game_variables[id]
      $game_variables[id] = v if !cur.is_a?(Integer) || v > cur
    end
    Array(pk["ss"]).each do |m, e, l, v|
      $game_self_switches[[m.to_i, e.to_i, l.to_s]] = !!v
    end
    Array(pk["b"]).each do |i|
      i = i.to_i
      next if i < 0 || i > 31 || ($Trainer.badges[i] rescue true)
      $Trainer.badges[i] = true
      said << _INTL("{1} won a badge: it's yours too!", ArmeniaRun.partner_name)
    end
    @badges = (($Trainer.badges rescue []) || []).each_index.select { |i| $Trainer.badges[i] }
    Array(pk["it"]).each do |sym, q|
      item = (GameData::Item.get(sym.to_sym) rescue nil)
      next unless item && q.to_i > 0
      if $PokemonBag.pbStoreItem(item.id, q.to_i)
        said << (q.to_i > 1 ? "#{ArmeniaRun.partner_name} found #{q} #{item.name_plural}: you got them too!" : "#{ArmeniaRun.partner_name} found a #{item.name}: you got one too!")
      end
    end
    $game_map.need_refresh = true rescue nil
    ArmeniaCoop.toast(said.first(3).join("  ·  ")) unless said.empty?
    if said.empty? && !Array(pk["sw"]).empty?
      ArmeniaCoop.toast("#{ArmeniaRun.partner_name}'s story progress is in your save too.")
    end
  rescue StandardError => e
    echoln("[armenia] story apply: #{e.class} #{e.message}") rescue nil
  ensure
    @applying = false
  end
end

# record: only what the main map interpreter (and common events it calls) changes
class Interpreter
  unless method_defined?(:armenia_story_update)
    alias_method :armenia_story_update, :update
    def update(*args)
      prev = ArmeniaStory.rec
      main = @main || ((@depth || 0) > 0 && prev)
      ArmeniaStory.rec = main ? true : false
      ArmeniaStory.note_event(self) if @main && @list && ArmeniaStory.recording?
      begin
        armenia_story_update(*args)
      ensure
        ArmeniaStory.rec = prev
      end
    end
  end
end

class Game_Switches
  unless method_defined?(:armenia_story_set)
    alias_method :armenia_story_set, :[]=
    def []=(id, value)
      old = self[id]
      armenia_story_set(id, value)
      ArmeniaStory.switch(id, value) if old != (value ? true : false) && ArmeniaStory.rec
    end
  end
end

class Game_Variables
  unless method_defined?(:armenia_story_set)
    alias_method :armenia_story_set, :[]=
    def []=(id, value)
      old = self[id]
      armenia_story_set(id, value)
      ArmeniaStory.variable(id, value) if old != value && ArmeniaStory.rec
    end
  end
end

class Game_SelfSwitches
  unless method_defined?(:armenia_story_set)
    alias_method :armenia_story_set, :[]=
    def []=(key, value)
      old = self[key]
      armenia_story_set(key, value)
      ArmeniaStory.self_switch(key, value) if old != (value ? true : false) && ArmeniaStory.rec
    end
  end
end

class PokemonBag
  unless method_defined?(:armenia_story_store)
    alias_method :armenia_story_store, :pbStoreItem
    def pbStoreItem(item, qty = 1)
      r = armenia_story_store(item, qty)
      ArmeniaStory.item(item, qty) if r && ArmeniaStory.give > 0
      r
    end
  end
end

# items found or given in events: the friend gets the same item
[:pbItemBall, :pbReceiveItem].each do |m|
  next unless Object.private_method_defined?(m) || Object.method_defined?(m)
  next if Object.private_method_defined?(:"armenia_story_#{m}") || Object.method_defined?(:"armenia_story_#{m}")
  Object.class_eval do
    alias_method :"armenia_story_#{m}", m
    define_method(m) do |*a, &b|
      ArmeniaStory.give += 1
      begin
        send(:"armenia_story_#{m}", *a, &b)
      ensure
        ArmeniaStory.give -= 1
      end
    end
    private m
  end
end

# Pokémon given, traded or met in events stay each player's own (so the event isn't shared)
[:pbAddPokemon, :pbAddPokemonSilent, :pbAddToParty, :pbAddToPartySilent, :pbAddForeignPokemon, :pbGenerateEgg,
 :pbWildBattleCore, :pbWildBattleSpecific, :pbStartTrade, :obtainStarter].each do |m|
  next unless Object.private_method_defined?(m) || Object.method_defined?(m)
  next if Object.private_method_defined?(:"armenia_own_#{m}") || Object.method_defined?(:"armenia_own_#{m}")
  Object.class_eval do
    alias_method :"armenia_own_#{m}", m
    define_method(m) do |*a, &b|
      ArmeniaStory.keep_own!
      send(:"armenia_own_#{m}", *a, &b)
    end
    private m
  end
end

# ---- the same randomizer: the leader's settings and tables ----
module ArmeniaRando
  # randomizer, starters and game-mode switches (by id, from the game's Settings), and the randomizer's numbers
  SWITCHES = [36, 600, 662, 663, 664, 665, 666, 667, 668, 669, 751, 752, 753, 754, 755, 756, 757, 758, 759, 771, 772,
              773, 774, 777, 778, 780, 790, 791, 792, 793, 829, 841, 843, 855, 883, 884, 885, 886, 887, 888, 889, 890,
              921, 953, 954, 955, 956, 957, 958, 959, 973, 974, 975, 987, 1031, 1032, 1033, 1129, 1148, 1149, 1150, 1187]
  VARIABLES = [151, 195, 197, 210]
  HASHES = [:psuedoHash, :psuedoBSTHash, :randomTrainersHash, :randomGymTrainersHash, :randomItemsHash, :randomTMsHash]
  ASK_EVERY = 600
  @asked = -9999
  @digest = nil
  @digest_at = -9999

  def self.pack
    {
      "sw" => SWITCHES.map { |i| [i, $game_switches[i] ? true : false] },
      "var" => VARIABLES.map { |i| v = $game_variables[i]; [i, (v.is_a?(Integer) || v.is_a?(Array) ? v : 0)] },
      "h" => HASHES.map { |h| ($PokemonGlobal.send(h) rescue nil) },
    }
  end

  def self.digest
    now = ArmeniaNet.frame
    return @digest if @digest && now - @digest_at < 60
    @digest_at = now
    @digest = Zlib.crc32(Marshal.dump(pack)).to_s
  rescue StandardError
    @digest = Marshal.dump(pack).hash.to_s
  end

  # the friend (not the leader) asks now and then if their randomizer is the leader's
  def self.update
    return if ArmeniaRun.leader?
    now = ArmeniaNet.frame
    return if now - @asked < ASK_EVERY
    @asked = now
    ArmeniaCoop.to(ArmeniaRun.partner, { "k" => "randoAsk", "d" => digest })
  end

  def self.asked(body)
    return unless ArmeniaRun.leader?
    d = digest
    return if body["d"].to_s == d
    raw = Marshal.dump(pack)
    z = (Zlib::Deflate.deflate(raw) rescue nil)
    data = [z || raw].pack("m0")
    if data.bytesize > 240 * 1024
      echoln("[armenia] rando: too big to send (#{data.bytesize})") rescue nil
      return
    end
    ArmeniaCoop.to(ArmeniaRun.partner, { "k" => "rando", "z" => z ? 1 : 0, "data" => data, "d" => d })
  end

  def self.got(body)
    return if ArmeniaRun.leader?
    raw = body["data"].to_s.unpack1("m0")
    raw = Zlib::Inflate.inflate(raw) if body["z"].to_i == 1
    pk = Marshal.load(raw)
    return unless pk.is_a?(Hash)
    first = !($game_switches[957] rescue false) && !($game_switches[855] rescue false)
    Array(pk["sw"]).each { |i, v| $game_switches[i.to_i] = !!v if SWITCHES.include?(i.to_i) }
    Array(pk["var"]).each { |i, v| $game_variables[i.to_i] = v if VARIABLES.include?(i.to_i) }
    HASHES.each_with_index { |h, i| $PokemonGlobal.send(:"#{h}=", pk["h"][i]) rescue nil }
    @digest = nil
    $game_map.need_refresh = true rescue nil
    ArmeniaCoop.toast("You're playing #{ArmeniaRun.partner_name}'s randomizer#{first ? '' : ' (updated)'}.")
  rescue StandardError => e
    echoln("[armenia] rando: #{e.class} #{e.message}") rescue nil
  end
end

class Scene_Map
  unless method_defined?(:armenia_run_update)
    alias_method :armenia_run_update, :update
    def update(*args)
      armenia_run_update(*args)
      begin
        ArmeniaRun.update if $scene == self
      rescue StandardError => e
        echoln("[armenia] run: #{e.class} #{e.message}") rescue nil
      end
    end
  end
end
