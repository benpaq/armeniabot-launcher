# armeniabot: DUO battles. Two teammates (LINK > TEAM UP) on the same map, near each other, fight together:
#   - wild Pokémon come in pairs (double battle) and static ones become 2-vs-1
#   - trainers, gym leaders, rivals: the teammate joins as the second trainer on your side
# How it stays the same on both screens (lockstep):
#   - the player who started the battle is the HOST. The host asks the teammate ("ask"), the teammate answers with a copy
#     of their party ("ready"), the host builds the battle with them as its ally and sends everything the other game needs
#     to build the same battle ("start": foes, rules, field, a random seed).
#   - each round, each player picks for their own Pokémon on their own screen; the host also picks for the foes (AI).
#     The picks are swapped ("cmd"), then both games play the round with the same random numbers (a new seed each round).
#   - every other choice in the middle of a round (who comes in after a faint, a U-turn, a Poké Ball's shakes) is made
#     by the player it belongs to and sent ("d").
#   - the host's HP/status/stat stages ride along with each round and fix any small difference on the other screen.
#   - if the teammate disconnects (or stops answering for 20 s), the game carries on alone and the AI plays their Pokémon.
# Each player keeps what happens to their own Pokémon (EXP, levels, items used, Pokémon caught, money won).
module ArmeniaDuo
  WAIT_ASK = 300        # frames the host waits for the teammate (about 5 s; a busy teammate is asked again until then)
  WAIT_START = 600      # frames the teammate waits for the battle after saying yes
  LOST_AFTER = 1200     # frames without a word from the teammate in battle -> carry on alone

  @inbox = {}           # [tok, key] -> message
  @replies = {}         # tok -> ready/busy
  @starts = {}          # tok -> start
  @cancels = {}
  @gone = {}            # id -> frame they went offline
  @heard = {}           # id -> frame of their last message
  @later = []           # [pkmn, move] to learn after the battle
  @battle = nil
  @joining = nil
  @asking = false
  @in_core = false
  @pending = nil
  @cap = nil
  @last_foe_types = []

  class << self
    attr_accessor :battle, :cap
    attr_reader :pending, :in_core, :later
  end

  def self.log(text)
    echoln("[armenia] duo: #{text}") rescue nil
    ArmeniaNet.send({ "t" => "log", "text" => "duo: #{text}" })
  end

  def self.b64(obj)
    [Marshal.dump(obj)].pack("m0")
  end

  def self.unb64(s)
    Marshal.load(s.to_s.unpack1("m0"))
  end

  def self.sym(v)
    (v.nil? || v.to_s.empty?) ? nil : v.to_s.to_sym
  end

  def self.mate
    ArmeniaCoop.team
  end

  def self.to_mate(msg, id = nil)
    id ||= mate
    ArmeniaCoop.to(id, msg) if id
  end

  def self.heard(id)
    @heard[id.to_s] || -99_999
  end

  def self.lost?(id)
    id = id.to_s
    return true if @gone[id] && @gone[id] > heard(id)
    ArmeniaNet.frame - heard(id) > LOST_AFTER
  end

  def self.take(tok, key)
    @inbox.delete([tok, key])
  end

  # ---- what this player brings to a duo (sent to the other game) ----
  def self.profile
    cap = nil
    begin
      cap = $Trainer.badge_count >= Settings::NB_BADGES ? nil : getCurrentLevelCap
    rescue StandardError
      cap = nil
    end
    expall = false
    begin
      expall = (GameData::Item.exists?(:EXPALL) && $PokemonBag.pbHasItem?(:EXPALL)) ||
               ($game_switches[SWITCH_GAME_DIFFICULTY_EASY] && Settings::KANTO) ? true : false
    rescue StandardError
      expall = false
    end
    {
      "name" => $Trainer.name.to_s, "tt" => $Trainer.trainer_type.to_s, "id" => $Trainer.id.to_i,
      "lang" => ($Trainer.language.to_i rescue 0), "badges" => (($Trainer.badges || []).map { |b| b ? 1 : 0 } rescue []),
      "app" => (ArmeniaCoop.appearance_of_me rescue nil), "expall" => expall,
      "caps" => ($PokemonSystem.level_caps.to_i rescue 0), "cap" => cap
    }
  end

  # the other player, as a trainer in this game's battle
  def self.make_rep(prof, party)
    tt = sym(prof["tt"])
    tt = $Trainer.trainer_type unless tt && (GameData::TrainerType.exists?(tt) rescue false)
    r = Player.new(prof["name"].to_s, tt)
    r.id = prof["id"].to_i
    r.language = prof["lang"].to_i
    r.badges = Array(prof["badges"]).map { |b| b.to_i == 1 }
    r.badges += [false] * (8 - r.badges.length) if r.badges.length < 8
    r.party = party
    r.instance_variable_set(:@armenia_app, prof["app"])
    r
  end

  # ---- messages from the teammate ----
  def self.message(from, b)
    from = from.to_s
    return unless ArmeniaCoop.teammate?(from)
    @heard[from] = ArmeniaNet.frame
    @gone.delete(from)
    tok = b["tok"].to_s
    case b["k"]
    when "ask" then answer_ask(from, b)
    when "ready", "busy" then @replies[tok] = b
    when "start" then @starts[tok] = b
    when "cancel" then @cancels[tok] = true
    when "cmd", "d" then @inbox[[tok, b["key"].to_s]] = b
    when "end" then @inbox[[tok, "end"]] = b
    when "beat" then beaten(b)
    when "ping" then nil
    end
  end

  ArmeniaNet.on("gone") { |m| @gone[m["id"].to_s] = ArmeniaNet.frame }

  # ---- the teammate's side: say yes (or busy), then wait for the battle ----
  def self.free_to_join?
    return false if @battle || @joining || @asking || @in_core
    return false unless $scene.is_a?(Scene_Map) && $Trainer && $game_map
    return false if ($game_temp.message_window_showing rescue false)
    return false if (pbMapInterpreterRunning? rescue false)
    return false if ($game_temp.in_menu rescue false)
    return false if $PokemonGlobal.partner
    return false if $Trainer.able_pokemon_count == 0
    true
  end

  def self.answer_ask(from, b)
    ok = free_to_join? && b["map"].to_i == $game_map.map_id
    party = nil
    if ok
      begin
        party = b64($Trainer.party)
      rescue StandardError => e
        log("party copy: #{e.class} #{e.message}")
        ok = false
      end
    end
    if ok
      @joining = { tok: b["tok"].to_s, from: from, at: ArmeniaNet.frame }
      to_mate({ "k" => "ready", "tok" => b["tok"].to_s, "party" => party, "me" => profile }, from)
    else
      to_mate({ "k" => "busy", "tok" => b["tok"].to_s }, from)
    end
  end

  # called first in every map frame: while we said yes, hold here until the battle comes
  def self.partner_step(scene)
    j = @joining
    return false unless j
    return false if $game_player.moving?
    name = ArmeniaCoop.name_of(j[:from])
    ArmeniaCoop.toast("Joining #{name}'s battle!")
    loop do
      s = @starts.delete(j[:tok])
      if s
        @joining = nil
        partner_battle(j[:from], s)
        return true
      end
      if @cancels.delete(j[:tok]) || ArmeniaNet.frame - j[:at] > WAIT_START || lost?(j[:from])
        @joining = nil
        return false
      end
      Graphics.update
      Input.update
      (scene.updateSpritesets rescue nil)
    end
  end

  def self.partner_battle(from, s)
    decision = 0
    battle = nil
    begin
      host_prof = s["me"] || {}
      host_party = unb64(s["hp"])
      opp, foe, items = unb64(s["foe"])
      raise "bad parties" unless host_party.is_a?(Array) && foe.is_a?(Array) && !foe.empty?
      Events.onStartBattle.trigger(nil)
      rep = make_rep(host_prof, host_party)
      battle = PokeBattle_Battle.new(pbNewBattleScene, host_party + $Trainer.party, foe, [rep, $Trainer], opp)
      battle.party1starts = [0, host_party.length]
      if opp
        battle.party2starts = Array(s["p2s"]).map(&:to_i)
        battle.items = items || []
        battle.endSpeeches = Array(s["speech"])
      end
      battle.instance_variable_set(:@sideSizes, Array(s["ss"]).map(&:to_i))
      battle.canRun = s["canRun"] ? true : false
      battle.canLose = s["canLose"] ? true : false
      battle.expGain = s["expGain"] != false
      battle.moneyGain = s["moneyGain"] != false
      battle.showAnims = ($PokemonSystem.battlescene == 0) rescue true
      battle.environment = sym(s["env"]) || :None
      battle.backdrop = s["bd"].to_s
      battle.backdropBase = s["bdb"] if s["bdb"]
      battle.time = s["time"].to_i
      battle.defaultWeather = sym(s["weather"]) if s["weather"]
      battle.defaultTerrain = sym(s["terrain"]) if s["terrain"]
      battle.caughtOffGuard = s["cog"] ? true : false
      battle.rules["alwaysflee"] = s["flee"]
      battle.favored_moves = Array(s["fav"]).map { |m| m.to_s.to_sym }
      battle.wind_side = s["wind"]
      battle.duo_setup(1, s["tok"].to_s, s["seed"].to_i, [host_prof, profile], from, host_prof["name"].to_s)
      can_lose = s["canLose"] ? true : false
      ss = Array(s["ss"]).map(&:to_i)
      bgm = opp ? pbGetTrainerBattleBGM(opp) : pbGetWildBattleBGM(foe)
      type = opp ? (ss == [1, 1] ? 1 : 3) : (foe.length == 1 ? 0 : 2)
      @in_core = true
      pbBattleAnimation(bgm, type, opp || foe) {
        pbSceneStandby { decision = battle.pbStartBattle }
        pbAfterBattle(decision, can_lose)
      }
      Input.update
      if opp
        (pbAfterTrainerBattle(decision, battle) rescue nil)
      else
        foe.each { |p| (Events.onWildBattleEnd.trigger(nil, p.species, p.level, decision) rescue nil) }
      end
    rescue StandardError => e
      log("could not join: #{e.class} #{e.message} #{(e.backtrace || [])[0, 3].join(' | ')}")
      to_mate({ "k" => "end", "tok" => s["tok"].to_s, "dec" => 0 }, from)
    ensure
      @in_core = false
    end
    after_battle(decision)
  end

  # ---- the host's side ----
  # (update 3: anywhere on the same map, like Platinum; it used to be "near each other")
  def self.mate_near?
    id = mate
    return false unless id && $game_map && $game_player
    p = ArmeniaCoop.peer(id)
    return false unless p && p.map == $game_map.map_id
    return false if lost?(id) && ArmeniaNet.frame - p.seen.to_i > 600
    true
  end

  def self.can_host?
    return false if @battle || @in_core || @asking || @joining
    return false if $PokemonGlobal.partner
    return false if $PokemonTemp.battleRules["noPartner"]
    return false if (pbInSafari? rescue false) || (pbInBugContest? rescue false)
    return false unless $Trainer && $Trainer.able_pokemon_count > 0
    mate_near?
  end

  def self.ask_mate(kind)
    tok = "#{ArmeniaNet.frame}-#{rand(1 << 30)}"
    @asking = true
    to_mate({ "k" => "ask", "tok" => tok, "kind" => kind.to_s, "map" => $game_map.map_id })
    t0 = ArmeniaNet.frame
    asked = t0
    busy = false
    begin
      while ArmeniaNet.frame - t0 < WAIT_ASK
        Graphics.update
        r = @replies.delete(tok)
        if r && r["k"] == "ready"
          return [tok, r]
        elsif r
          busy = true          # in a menu, a message or another battle: ask again in half a second
          asked = ArmeniaNet.frame
        elsif busy && ArmeniaNet.frame - asked >= 30
          busy = false
          to_mate({ "k" => "ask", "tok" => tok, "kind" => kind.to_s, "map" => $game_map.map_id })
        end
      end
    ensure
      @asking = false
    end
    log("#{ArmeniaCoop.team_name} #{busy ? 'is busy' : "didn't answer in time"}, fighting alone")
    nil
  end

  SIZE_FOR_DUO = { "" => "double", "single" => "double", "1v1" => "double", "1v2" => "double", "1v3" => "2v3" }

  def self.host_battle(kind)
    unless can_host?
      log("#{ArmeniaCoop.team_name} isn't close by, fighting alone") if mate && !@battle && !@in_core
      return yield
    end
    got = ask_mate(kind)
    return yield unless got
    tok, r = got
    party = (unb64(r["party"]) rescue nil)
    unless party.is_a?(Array) && !party.empty?
      to_mate({ "k" => "cancel", "tok" => tok })
      return yield
    end
    prof = r["me"] || {}
    tt = sym(prof["tt"])
    tt = $Trainer.trainer_type unless tt && (GameData::TrainerType.exists?(tt) rescue false)
    rules = $PokemonTemp.battleRules
    size = rules["size"].to_s
    rules["size"] = SIZE_FOR_DUO[size] if SIZE_FOR_DUO.key?(size)
    old = $PokemonGlobal.partner
    @pending = { tok: tok, prof: prof, kind: kind, mate: mate, name: ArmeniaCoop.team_name.to_s }
    $PokemonGlobal.partner = [tt, prof["name"].to_s, prof["id"].to_i, party]
    @in_core = true
    @last_foe_types = []
    dec = 0
    begin
      dec = yield
    ensure
      $PokemonGlobal.partner = old
      @in_core = false
      if @pending
        to_mate({ "k" => "cancel", "tok" => tok })
        @pending = nil
      end
    end
    share_beaten(dec) if kind == :trainer
    after_battle(dec)
    dec
  end

  # right after the game set up the battle (before it starts): make it a duo and send it to the teammate
  def self.host_prepare(battle)
    pend = @pending
    @pending = nil
    players = battle.player
    unless players && players.length >= 2
      to_mate({ "k" => "cancel", "tok" => pend[:tok] })
      return
    end
    ss = battle.sideSizes.dup
    foe_able = battle.pbParty(1).count { |p| p && p.able? }
    if battle.opponent.nil? || battle.opponent.length == 1
      ss[1] = [[ss[1], foe_able].min, 1].max
    end
    ss[0] = 2 if ss[0] < 2
    battle.instance_variable_set(:@sideSizes, ss)
    battle.switchStyle = false
    battle.wind_side = rand(2) if battle.wind_side.nil?
    n = battle.party1starts[1] || $Trainer.party.length
    host_party = battle.pbParty(0)[0, n]
    players[1] = make_rep(pend[:prof], players[1].party)
    seed = rand(0x3fffffff)
    me = profile
    battle.duo_setup(0, pend[:tok], seed, [me, pend[:prof]], pend[:mate], pend[:name])
    @last_foe_types = (battle.opponent || []).map { |t| t.trainer_type.to_s }
    f = battle.field
    msg = {
      "k" => "start", "tok" => pend[:tok], "kind" => pend[:kind].to_s, "seed" => seed, "me" => me,
      "hp" => b64(host_party), "foe" => b64([battle.opponent, battle.pbParty(1), battle.items]),
      "p2s" => battle.party2starts, "speech" => (battle.endSpeeches || []).map(&:to_s), "ss" => ss,
      "canRun" => battle.canRun, "canLose" => battle.canLose, "expGain" => battle.expGain, "moneyGain" => battle.moneyGain,
      "env" => battle.environment.to_s, "bd" => battle.backdrop.to_s, "bdb" => battle.backdropBase,
      "time" => battle.time.to_i, "weather" => (f.defaultWeather && f.defaultWeather.to_s),
      "terrain" => (f.defaultTerrain && f.defaultTerrain.to_s), "cog" => battle.caughtOffGuard,
      "flee" => battle.rules["alwaysflee"], "fav" => Array(battle.favored_moves).map(&:to_s), "wind" => battle.wind_side
    }
    to_mate(msg, pend[:mate])
  rescue StandardError => e
    log("could not start the duo: #{e.class} #{e.message}")
    to_mate({ "k" => "cancel", "tok" => pend[:tok] }) if pend
  end

  # a trainer we beat together stays beaten in the teammate's game too (not gym leaders, Elite Four or champions)
  def self.share_beaten(dec)
    return unless dec == 1
    return if @last_foe_types.any? { |t| t =~ /LEADER|ELITE|CHAMPION|GIOVANNI/i }
    ids = []
    begin
      ev = pbMapInterpreter.get_character(0) if pbMapInterpreterRunning?
      ids << ev.id if ev && ev.respond_to?(:name) && ev.name.to_s =~ /\ATrainer\(\d+\)/i
    rescue StandardError
      nil
    end
    ids.each { |id| to_mate({ "k" => "beat", "map" => $game_map.map_id, "ev" => id }) }
  end

  def self.beaten(b)
    map = b["map"].to_i
    ev = b["ev"].to_i
    return unless map > 0 && ev > 0
    $game_self_switches[[map, ev, "A"]] = true
    $game_map.need_refresh = true if $game_map && $game_map.map_id == map
  end

  # after any duo battle, on this player's own game
  def self.after_battle(decision)
    later = @later
    @later = []
    later.each do |pk, mv|
      next unless $Trainer.party.include?(pk) && !pk.egg?
      (pbLearnMove(pk, mv) rescue nil)
    end
    if [1, 3, 4].include?(decision) && $Trainer.able_pokemon_count == 0
      pbMessage(_INTL("Your Pokémon are all worn out!"))
      (pbStartOver rescue nil)
    end
  end

  # pings while in a duo battle, so a quiet teammate isn't taken for gone
  def self.tick
    b = @battle
    return unless b && b.duo_live?
    return unless ArmeniaNet.frame % 60 == 0
    to_mate({ "k" => "ping", "tok" => b.duo_tok }, b.duo_mate)
  end
end

# ---- the battle itself ----
module ArmeniaDuoBattle
  attr_reader :duo_me, :duo_tok, :duo_mate

  def duo?; @duo ? true : false; end
  def duo_live?; @duo && !@duo_solo; end
  def duo_mech?; @duo && @duo_mech; end

  def duo_setup(me, tok, seed, profs, mate, mate_name)
    @duo = true
    @duo_me = me
    @duo_tok = tok
    @duo_seed = seed
    @duo_rng = Random.new(seed)
    @duo_prof = profs
    @duo_mate = mate.to_s
    @duo_mate_name = mate_name.to_s
    @duo_solo = false
    @duo_n = 0
    @duo_caught = {}
    @duo_fixed = 0
    @switchStyle = false
  end

  def armenia_duo_rng
    (@duo && !@duo_free) ? @duo_rng : nil
  end

  def duo_owner(idx); pbGetOwnerIndexFromBattlerIndex(idx); end
  def duo_mine?(idx); !opposes?(idx) && duo_owner(idx) == @duo_me; end

  # whose game decides for this battler
  def duo_local_ctrl?(idx)
    return true if @duo_solo
    return duo_mine?(idx) unless opposes?(idx)
    @duo_me == 0
  end

  def pbPlayer
    @duo_pp || super
  end

  def pbRandom(x)
    r = armenia_duo_rng
    return super unless r
    (x.nil? || x == 0) ? r.rand : r.rand(x)
  rescue ArgumentError
    super
  end

  def pbStartBattle
    return super unless @duo
    srand(@duo_seed)
    @duo_rng = Random.new(@duo_seed)
    ArmeniaDuo.battle = self
    ArmeniaDuo.heard_now(@duo_mate)
    ArmeniaDuo.log("#{@duo_me == 0 ? 'hosting' : 'joined'} #{trainerBattle? ? 'a trainer' : 'a wild'} battle with #{@duo_mate_name}, #{@sideSizes.join('v')}")
    begin
      super
    ensure
      ArmeniaDuo.battle = nil
      duo_dispose_wait
      ArmeniaDuo.log("battle over (#{@decision}), #{@duo_fixed} values fixed from the host#{@duo_lost ? ", went on alone (#{@duo_lost})" : ''}")
      ArmeniaAch.loud("IF17") if @decision == 1 && !@duo_lost && defined?(ArmeniaAch)   # Partners: a duo battle won together
    end
  end

  # ---- waiting for the teammate ----
  def duo_show_wait
    if @duo_wait.nil? || @duo_wait.disposed?
      vp = @scene.instance_variable_get(:@viewport)
      s = Sprite.new(vp)
      w = Graphics.width
      b = Bitmap.new(w, 28)
      pbSetSystemFont(b) rescue nil
      b.fill_rect(0, 0, w, 28, Color.new(8, 10, 20, 170))
      b.font.color = Color.new(255, 255, 255)
      b.draw_text(0, 0, w, 28, _INTL("Waiting for {1}...", @duo_mate_name), 1)
      s.bitmap = b
      s.z = 999_999
      @duo_wait = s
    end
    @duo_wait.visible = true
  end

  def duo_hide_wait
    @duo_wait.visible = false if @duo_wait && !@duo_wait.disposed?
  end

  def duo_dispose_wait
    return unless @duo_wait && !@duo_wait.disposed?
    @duo_wait.bitmap.dispose if @duo_wait.bitmap
    @duo_wait.dispose
    @duo_wait = nil
  end

  def duo_go_solo(why)
    return if @duo_solo
    @duo_solo = true
    @duo_lost = why
    ArmeniaDuo.log("carrying on alone: #{why}")
    ArmeniaCoop.toast("#{@duo_mate_name} lost connection. The battle goes on, and their Pokémon follow the AI.") if why != :ended
  end

  # wait for the teammate's message with this key; nil if they're gone or the battle ended for them
  def duo_wait(key)
    return nil if @duo_solo
    t0 = ArmeniaNet.frame
    shown = false
    begin
      loop do
        v = ArmeniaDuo.take(@duo_tok, key)
        return v if v
        e = ArmeniaDuo.take(@duo_tok, "end")
        if e
          if @duo_me == 1 && e["dec"].to_i > 0
            @decision = e["dec"].to_i
            duo_go_solo(:ended)
          else
            duo_go_solo(:left)
          end
          return nil
        end
        if ArmeniaDuo.lost?(@duo_mate)
          duo_go_solo(:lost)
          return nil
        end
        if !shown && ArmeniaNet.frame - t0 > 20
          duo_show_wait
          shown = true
        end
        if @scene.respond_to?(:pbUpdate)
          @scene.pbUpdate
        else
          Graphics.update
          Input.update
        end
      end
    ensure
      duo_hide_wait if shown
    end
  end

  # a choice made in the middle of a round: the game it belongs to makes it and sends it; the other waits for it
  def duo_decide(tag, local, ai)
    @duo_n += 1
    key = "d#{@duo_n}"
    if local || @duo_solo
      @duo_free = true
      v = begin
        (local ? yield : ai.call)
      ensure
        @duo_free = false
      end
      ArmeniaDuo.to_mate({ "k" => "d", "tok" => @duo_tok, "key" => key, "tag" => tag, "v" => v }, @duo_mate) unless @duo_solo
      return v
    end
    got = duo_wait(key)
    if got
      ArmeniaDuo.log("round #{@turnCount}: expected #{tag}, got #{got['tag']}") if got["tag"].to_s != tag
      return got["v"]
    end
    @duo_free = true
    begin
      ai.call
    ensure
      @duo_free = false
    end
  end

  # ---- choosing actions ----
  def duo_enc(i)
    c = @choices[i]
    v = case c[0]
        when :UseMove then ["UseMove", c[1].to_i, nil, c[3].to_i]
        when :UseItem then ["UseItem", c[1].to_s, c[2], c[3]]
        when :SwitchOut then ["SwitchOut", c[1].to_i, nil, -1]
        else [c[0].to_s, 0, nil, -1]
        end
    v << (pbRegisteredMegaEvolution?(i) ? 1 : 0)
    v
  end

  def duo_dec(i, v)
    return unless @battlers[i] && v.is_a?(Array)
    pbClearChoice(i)
    c = @choices[i]
    case v[0].to_s
    when "UseMove"
      n = v[1].to_i
      mv = n >= 0 ? @battlers[i].moves[n] : nil
      mv = @struggle if mv.nil?
      n = -1 if mv == @struggle
      c[0] = :UseMove; c[1] = n; c[2] = mv; c[3] = v[3].to_i
    when "UseItem"
      c[0] = :UseItem; c[1] = v[1].to_s.to_sym; c[2] = v[2]; c[3] = v[3]
    when "SwitchOut"
      c[0] = :SwitchOut; c[1] = v[1].to_i
    when "Run", "Shift", "Call"
      c[0] = v[0].to_s.to_sym
    end
    pbRegisterMegaEvolution(i) if v[4].to_i == 1 && c[0] == :UseMove
  end

  # the local player's menus for their own Pokémon (like the game's own loop; Run is only noted here)
  def duo_choose_local(list)
    pos = 0
    while pos < list.length
      break if @decision != 0
      idx = list[pos]
      back = false
      ends = false
      loop do
        cmd = pbCommandMenu(idx, pos == 0)
        if cmd > 0 && @battlers[idx].effects[PBEffects::SkyDrop] >= 0
          pbDisplay(_INTL("Sky Drop won't let {1} go!", @battlers[idx].pbThis(true)))
          next
        end
        case cmd
        when 0
          break if pbFightMenu(idx)
        when 1
          if pbItemMenu(idx, pos == 0)
            ends = true if pbItemUsesAllActions?(@choices[idx][1])
            break
          end
        when 2
          if pbPartyMenu(idx)
            @scene.setLastCommandIndex(idx, 0)
            break
          end
        when 3
          if trainerBattle?
            pbDisplay(_INTL("No! There's no running from a Trainer battle!"))
          elsif !@canRun
            pbDisplay(_INTL("You can't escape!"))
          else
            c = @choices[idx]
            c[0] = :Run; c[1] = 0; c[2] = nil; c[3] = -1
            ends = true
            break
          end
        when 4
          break if pbCallMenu(idx)
        when -1
          if pos > 0
            back = true
            break
          end
          next
        end
        pbCancelChoice(idx)
      end
      if back
        pos -= 1
        pbCancelChoice(list[pos])
        next
      end
      break if ends
      pos += 1
    end
  end

  def duo_ai_choose(list)
    @duo_free = true
    list.each do |i|
      next unless @battlers[i] && @choices[i][0] == :None
      @battleAI.pbDefaultChooseEnemyCommand(i)
    end
  ensure
    @duo_free = false
  end

  def pbCommandPhase
    return super unless @duo
    @scene.pbBeginCommandPhase
    @battlers.each_with_index do |b, i|
      next if !b
      pbClearChoice(i) if pbCanShowCommands?(i)
    end
    for side in 0...2
      @megaEvolution[side].each_with_index do |m, i|
        @megaEvolution[side][i] = -1 if m >= 0
      end
    end
    open = []
    @battlers.each_with_index do |b, i|
      next unless b && @choices[i][0] == :None && pbCanShowCommands?(i)
      open << i
    end
    sum = (@duo_me == 0 && !@duo_solo) ? duo_summary : nil
    mine = open.select { |i| duo_mine?(i) }
    ai = open.select { |i| !duo_mine?(i) && duo_local_ctrl?(i) }
    @duo_pp = $Trainer
    @duo_free = true
    begin
      duo_choose_local(mine)
    ensure
      @duo_pp = nil
      @duo_free = false
    end
    return if @decision != 0
    duo_ai_choose(ai)
    seed = rand(0x3fffffff)
    unless @duo_solo
      sent = {}
      (mine + ai).each { |i| sent[i.to_s] = duo_enc(i) }
      key = "c#{@turnCount}"
      msg = { "k" => "cmd", "tok" => @duo_tok, "key" => key, "c" => sent }
      msg["seed"] = seed if @duo_me == 0
      msg["sum"] = sum if sum
      ArmeniaDuo.to_mate(msg, @duo_mate)
      got = duo_wait(key)
      if got
        (got["c"] || {}).each do |k, v|
          i = k.to_i
          next if duo_local_ctrl?(i) && !@duo_solo
          duo_dec(i, v)
        end
        if @duo_me == 1
          seed = got["seed"].to_i if got["seed"]
          duo_apply_summary(got["sum"]) if got["sum"]
        end
      end
    end
    return if @decision != 0
    # (gone mid-way: the AI picks for their Pokémon, and on the teammate's side for the foes too)
    duo_ai_choose(open.select { |i| @choices[i][0] == :None && !duo_mine?(i) }) if @duo_solo
    srand(seed)
    @duo_rng = Random.new(seed)
    # running away: tried in order, with this round's numbers
    @duo_mech = true
    begin
      @battlers.each_with_index do |b, i|
        next unless b && !opposes?(i) && @choices[i][0] == :Run
        r = pbRun(i)
        break if @decision > 0
        pbClearChoice(i) if r == 0
      end
    ensure
      @duo_mech = false
    end
  end

  # ---- the host's numbers each round (HP, status, stat stages) ----
  def duo_summary
    {
      "b" => @battlers.map { |b| b ? [b.pokemonIndex, b.hp, b.status.to_s, b.statusCount.to_i, b.stages.map { |k, v| [k.to_s, v] }.to_h, b.fainted? ? 1 : 0] : nil },
      "p" => [0, 1].map { |s| pbParty(s).map { |p| p ? [p.hp, p.status.to_s] : nil } }
    }
  end

  def duo_apply_summary(sum)
    fixed = 0
    (sum["b"] || []).each_with_index do |v, i|
      b = @battlers[i]
      next unless v && b
      if b.pokemonIndex != v[0].to_i || (b.fainted? ? 1 : 0) != v[5].to_i
        ArmeniaDuo.log("round #{@turnCount}: battler #{i} differs from the host (#{b.pokemonIndex}/#{b.fainted?} vs #{v[0]}/#{v[5]})")
        next
      end
      next if b.fainted?
      hp = v[1].to_i
      if hp > 0 && b.hp != hp
        b.hp = hp
        fixed += 1
      end
      st = v[2].to_s.to_sym
      if b.status != st
        b.status = st
        b.statusCount = v[3].to_i
        fixed += 1
      end
      (v[4] || {}).each do |k, n|
        ks = k.to_sym
        next unless b.stages.key?(ks) && b.stages[ks] != n.to_i
        b.stages[ks] = n.to_i
        fixed += 1
      end
    end
    (sum["p"] || []).each_with_index do |list, side|
      pbParty(side).each_with_index do |pk, j|
        v = list[j]
        next unless pk && v
        next if @battlers.any? { |b| b && b.pokemon == pk }
        if pk.hp != v[0].to_i
          pk.hp = v[0].to_i
          fixed += 1
        end
        st = v[1].to_s.to_sym
        if pk.status != st
          pk.status = st
          fixed += 1
        end
      end
    end
    return if fixed == 0
    @duo_fixed += fixed
    ArmeniaDuo.log("round #{@turnCount}: #{fixed} values fixed from the host")
    (@scene.pbRefresh rescue nil)
  end

  # ---- choices in the middle of a round ----
  def pbSwitchInBetween(idxBattler, checkLaxOnly = false, canCancel = false)
    return super unless @duo
    ai = proc { @battleAI.pbDefaultChooseNewEnemy(idxBattler, pbParty(idxBattler)) }
    v = duo_decide("sw#{idxBattler}", duo_local_ctrl?(idxBattler), ai) do
      if duo_mine?(idxBattler)
        @duo_pp = $Trainer
        begin
          pbPartyScreen(idxBattler, checkLaxOnly, canCancel)
        ensure
          @duo_pp = nil
        end
      else
        ai.call
      end
    end
    v.to_i
  end

  # after a faint: each side's owner picks who comes in (no "Use next Pokémon?" or "Will you switch?" questions)
  def pbEORSwitch(favorDraws = false)
    return super unless @duo
    return if @decision > 0 && !favorDraws
    return if @decision == 5 && favorDraws
    pbJudge
    return if @decision > 0
    switched = []
    loop do
      switched.clear
      @battlers.each do |b|
        next if !b || !b.fainted?
        idx = b.index
        next if !pbCanChooseNonActive?(idx)
        next if wildBattle? && opposes?(idx)
        n = opposes?(idx) ? pbSwitchInBetween(idx) : pbSwitchInBetween(idx, true)
        next if n < 0
        pbRecallAndReplace(idx, n)
        switched.push(idx)
      end
      break if switched.empty?
      pbPriority(true).each do |b|
        b.pbEffectsOnSwitchIn(true) if switched.include?(b.index)
      end
    end
  end

  # ---- items: each player's own Bag ----
  def duo_bag_item?(item)
    return false if !item
    use = GameData::Item.get(item).battle_use
    !(use == 0 || (use >= 6 && use <= 10))
  end

  def pbConsumeItemInBag(item, idxBattler)
    return super unless @duo && !opposes?(idxBattler)
    return unless duo_bag_item?(item)
    $PokemonBag.pbDeleteItem(item) if duo_mine?(idxBattler)
  end

  def pbReturnUnusedItemToBag(item, idxBattler)
    return super unless @duo && !opposes?(idxBattler)
    return unless duo_bag_item?(item)
    $PokemonBag.pbStoreItem(item) if duo_mine?(idxBattler) && $PokemonBag.pbCanStore?(item)
  end

  def pbHasMegaRing?(idxBattler)
    return super unless @duo && !opposes?(idxBattler)
    return true unless duo_mine?(idxBattler)
    Settings::MEGA_RINGS.any? { |i| $PokemonBag.pbHasItem?(i) }
  end

  # ---- Poké Balls: the thrower's game works out the shakes ----
  # Like Procedural Crystal: both of you throwing at the same Pokémon in the same round = the Balls bump and nobody gets it.
  def duo_ball_target(i)
    c = @choices[i]
    return nil unless c && c[0] == :UseItem && c[1]
    return nil unless [4, 9].include?((GameData::Item.get(c[1]).battle_use rescue 0))
    t = c[2].to_i
    b = @battlers[t]
    b = @battlers[i].pbDirectOpposing(true) if !b || !opposes?(t)
    b ? b.index : nil
  end

  def duo_find_clashes
    @duo_clash = {}
    return unless wildBattle? && !@duo_solo
    by = {}
    @battlers.each_with_index do |b, i|
      next unless b && !opposes?(i)
      t = duo_ball_target(i)
      next unless t
      (by[t] ||= []) << i
    end
    by.each do |t, list|
      owners = list.map { |i| duo_owner(i) }.uniq
      next unless owners.length > 1
      list.each { |i| @duo_clash[i] = t }
    end
  end

  def pbAttackPhaseItems
    duo_find_clashes if @duo
    super
  end

  def pbUsePokeBallInBattle(item, idxBattler, userBattler)
    return super unless @duo
    if @duo_clash && (t = @duo_clash.delete(userBattler.index))
      target = @battlers[t]
      owner = @player[duo_owner(userBattler.index)]
      name = GameData::Item.get(item).name
      pbDisplayBrief(_INTL("{1} threw {2} {3}!", owner ? owner.name : "?", name.starts_with_vowel? ? "an" : "a", name))
      (@scene.pbThrowAndDeflect(item, t) rescue nil)
      if @duo_clash.values.include?(t)
        pbDisplay(_INTL("The Balls bumped into each other!"))
      else
        pbDisplay(_INTL("You both threw at {1} at once! Nobody caught it!", target ? target.pbThis(true) : "it"))
      end
      @choices[userBattler.index][1] = nil
      return
    end
    @duo_thrower = userBattler.index
    old = @duo_pp
    @duo_pp = @player[duo_owner(userBattler.index)]
    begin
      super
    ensure
      @duo_pp = old
      @duo_thrower = nil
    end
  end

  def pbThrowPokeBall(idxBattler, ball, catch_rate = nil, showPlayer = false)
    return super unless @duo
    before = @caughtPokemon.length
    t_own = @duo_thrower ? duo_owner(@duo_thrower) : @duo_me
    @duo_other_catch = (t_own != @duo_me) ? (@player[t_own] ? @player[t_own].name.to_s : "?") : nil
    begin
      super
    ensure
      @duo_other_catch = nil
    end
    if @caughtPokemon.length > before
      t = @duo_thrower ? duo_owner(@duo_thrower) : 0
      @caughtPokemon[before..-1].each { |p| @duo_caught[p.object_id] = t }
    end
  end

  # your friend's catch on your screen: "<friend> caught it!" instead of "Gotcha!"
  def duo_catch_text(msg)
    return msg unless @duo_other_catch && msg.is_a?(String)
    m = /\AGotcha! (.+) was caught!\z/.match(msg)
    m ? _INTL("{1} caught {2}!", @duo_other_catch, m[1]) : msg
  end

  def pbDisplay(msg, &block)
    super(duo_catch_text(msg), &block)
  end

  def pbDisplayBrief(msg)
    super(duo_catch_text(msg))
  end

  def pbDisplayPaused(msg, &block)
    super(duo_catch_text(msg), &block)
  end

  def pbCaptureCalc(pkmn, battler, catch_rate, ball)
    return super unless @duo && @duo_thrower
    t = @duo_thrower
    mine = duo_mine?(t)
    calc = proc do
      old = @duo_pp
      @duo_pp = mine ? $Trainer : @player[duo_owner(t)]
      @criticalCapture = false
      begin
        n = super(pkmn, battler, catch_rate, ball)
        [n, @criticalCapture ? 1 : 0]
      ensure
        @duo_pp = old
      end
    end
    r = duo_decide("ball", mine, calc) { calc.call }
    r = [0, 0] unless r.is_a?(Array)
    @criticalCapture = r[1].to_i == 1
    r[0].to_i
  end

  def pbRecordAndStoreCaughtPokemon
    return super unless @duo
    @caughtPokemon.select! { |p| @duo_caught[p.object_id] == @duo_me }
    @duo_pp = $Trainer
    begin
      super
    ensure
      @duo_pp = nil
    end
  end

  # ---- EXP: both teams, each with its own player's settings (Exp. All, level caps) ----
  def duo_with_profile(t)
    prof = (@duo_prof && @duo_prof[t]) || {}
    old_pp = @duo_pp
    old_caps = ($PokemonSystem.level_caps rescue nil)
    @duo_pp = @player[t]
    ($PokemonSystem.level_caps = prof["caps"].to_i) if prof.key?("caps") rescue nil
    ArmeniaDuo.cap = [prof["cap"]]
    yield prof
  ensure
    @duo_pp = old_pp
    ($PokemonSystem.level_caps = old_caps) rescue nil
    ArmeniaDuo.cap = nil
  end

  def pbGainExp
    return super unless @duo
    @scene.pbWildBattleSuccess if wildBattle? && pbAllFainted?(1) && !pbAllFainted?(0)
    return if !@internalBattle || !@expGain
    p1 = pbParty(0)
    @battlers.each do |b|
      next unless b && b.opposes?
      next if b.participants.length == 0
      next unless b.fainted? || b.captured
      @player.each_index do |t|
        duo_with_profile(t) do |prof|
          expAll = prof["expall"] ? true : false
          numPartic = 0
          b.participants.each do |partic|
            next unless p1[partic] && p1[partic].able? && pbGetOwnerIndexFromPartyIndex(0, partic) == t
            numPartic += 1
          end
          expShare = []
          unless expAll
            eachInTeam(0, t) do |pkmn, i|
              next if !pkmn.able?
              next if !pkmn.hasItem?(:EXPSHARE) && GameData::Item.try_get(@initialItems[0][i]) != :EXPSHARE
              expShare.push(i)
            end
          end
          if numPartic > 0 || expShare.length > 0 || expAll
            eachInTeam(0, t) do |pkmn, i|
              next if !pkmn.able?
              next unless b.participants.include?(i) || expShare.include?(i)
              pbGainEVsOne(i, b)
              pbGainExpOne(i, b, numPartic, expShare, expAll)
            end
            if expAll
              eachInTeam(0, t) do |pkmn, i|
                next if !pkmn.able?
                next if b.participants.include?(i) || expShare.include?(i)
                pbGainEVsOne(i, b)
                pbGainExpOne(i, b, numPartic, expShare, expAll, false)
              end
            end
          end
        end
      end
      b.participants = []
    end
  end

  # a move that needs a choice ("forget which move?") waits for the end of the battle, on its owner's game
  def pbLearnMove(idxParty, newMove)
    return super unless @duo
    pkmn = pbParty(0)[idxParty]
    return if !pkmn
    return if pkmn.moves.any? { |m| m && m.id == newMove }
    return super if pkmn.moves.length < Pokemon::MAX_MOVES
    ArmeniaDuo.later << [pkmn, newMove] if pbGetOwnerIndexFromPartyIndex(0, idxParty) == @duo_me
    pbDisplayPaused(_INTL("{1} wants to learn {2}! That can wait until after the battle.", pkmn.name, GameData::Move.get(newMove).name))
  end

  # the end: money, catches and messages are this player's own
  def pbEndOfBattle
    return super unless @duo
    ArmeniaDuo.to_mate({ "k" => "end", "tok" => @duo_tok, "dec" => @decision }, @duo_mate) unless @duo_solo
    @duo_solo = true
    @duo_pp = $Trainer
    begin
      super
    ensure
      @duo_pp = nil
    end
  end
end

module ArmeniaDuoRand
  def armenia_duo_rng_of
    b = is_a?(PokeBattle_Battle) ? self : @battle
    (b && b.respond_to?(:armenia_duo_rng)) ? b.armenia_duo_rng : nil
  end

  def rand(*a)
    r = armenia_duo_rng_of
    return super unless r
    x = a[0]
    (x.nil? || x == 0) ? r.rand : r.rand(x)
  rescue ArgumentError
    super
  end
end

module ArmeniaDuoAI
  def pbAIRandom(x)
    b = @battle
    return b.pbRandom(x) if b && b.respond_to?(:duo_mech?) && b.duo_mech?
    super
  end
end

module ArmeniaDuoBattler
  # "Ben's Pikachu" for the teammate's Pokémon, plain name for yours
  def pbThis(lowerCase = false)
    b = @battle
    if b.respond_to?(:duo?) && b.duo? && !opposes?
      owner = b.pbGetOwnerIndexFromBattlerIndex(@index)
      return name if owner == b.duo_me
      tr = b.player[owner]
      return _INTL("{1}'s {2}", tr.name, name) if tr
    end
    super
  end
end

module ArmeniaDuoScene
  # both players drawn in their own clothes on your side of the field
  def pbCreateTrainerBackSprite(idxTrainer, trainerType, numTrainers = 1)
    super
    b = @battle
    return unless b && b.respond_to?(:duo?) && b.duo?
    spr = @sprites["player_#{idxTrainer + 1}"]
    return unless spr
    tr = b.player[idxTrainer]
    bmp = nil
    begin
      if idxTrainer == b.duo_me
        return if idxTrainer == 0
        bmp = generate_front_trainer_sprite_bitmap(false)
      else
        app = tr && tr.instance_variable_get(:@armenia_app)
        return unless app
        bmp = generate_front_trainer_sprite_bitmap_from_appearance(ArmeniaCoop.make_appearance(app))
      end
    rescue StandardError => e
      ArmeniaDuo.log("trainer picture: #{e.class} #{e.message}")
      return
    end
    return unless bmp
    if spr.respond_to?(:setBitmapDirectly)
      spr.setBitmapDirectly(bmp)
    else
      spr.bitmap = bmp
    end
    spr.src_rect.set(0, 0, bmp.width, bmp.height)
    if idxTrainer != 0
      spr.ox = bmp.width / 2
      spr.oy = bmp.height
    end
  end
end

class PokeBattle_Battle
  prepend ArmeniaDuoBattle unless ancestors.include?(ArmeniaDuoBattle)
  prepend ArmeniaDuoRand unless ancestors.include?(ArmeniaDuoRand)
end
class PokeBattle_Battler
  prepend ArmeniaDuoRand unless ancestors.include?(ArmeniaDuoRand)
  prepend ArmeniaDuoBattler unless ancestors.include?(ArmeniaDuoBattler)
end
class PokeBattle_Move
  prepend ArmeniaDuoRand unless ancestors.include?(ArmeniaDuoRand)
end
class PokeBattle_AI
  prepend ArmeniaDuoAI unless ancestors.include?(ArmeniaDuoAI)
end
class PokeBattle_Scene
  prepend ArmeniaDuoScene unless ancestors.include?(ArmeniaDuoScene)
end

module ArmeniaDuo
  def self.heard_now(id)
    @heard[id.to_s] = ArmeniaNet.frame if id
  end
end

# ---- where battles start ----
# teamed up on the same map, both games roll encounters for both of you: each rolls half as often
class PokemonEncounters
  unless method_defined?(:armenia_duo_triggered)
    alias_method :armenia_duo_triggered, :encounter_triggered?
    def encounter_triggered?(*args)
      r = armenia_duo_triggered(*args)
      return r unless r && args[2] != false
      return false if (ArmeniaDuo.mate_near? rescue false) && rand(2) == 0
      r
    end
  end
end

class PokemonEncounters
  unless method_defined?(:armenia_duo_have_double)
    alias_method :armenia_duo_have_double, :have_double_wild_battle?
    def have_double_wild_battle?
      return true if !$PokemonTemp.forceSingleBattle && !(pbInSafari? rescue false) && (ArmeniaDuo.can_host? rescue false)
      armenia_duo_have_double
    end
  end
end

unless defined?(armenia_duo_pbWildBattleCore)
  alias armenia_duo_pbWildBattleCore pbWildBattleCore
  alias armenia_duo_pbTrainerBattleCore pbTrainerBattleCore
  alias armenia_duo_pbPrepareBattle pbPrepareBattle
  alias armenia_duo_pbAfterBattle pbAfterBattle
  alias armenia_duo_pokemonExceedsLevelCap pokemonExceedsLevelCap
end

def pbWildBattleCore(*args)
  ArmeniaDuo.host_battle(:wild) { armenia_duo_pbWildBattleCore(*args) }
end

def pbTrainerBattleCore(*args)
  ArmeniaDuo.host_battle(:trainer) { armenia_duo_pbTrainerBattleCore(*args) }
end

def pbPrepareBattle(battle)
  armenia_duo_pbPrepareBattle(battle)
  ArmeniaDuo.host_prepare(battle) if ArmeniaDuo.pending
end

# (the game heals the whole party after a battle with an NPC partner; not after a duo)
def pbAfterBattle(decision, canLose)
  return armenia_duo_pbAfterBattle(decision, canLose) unless ArmeniaDuo.in_core
  old = $PokemonGlobal.partner
  $PokemonGlobal.partner = nil
  begin
    armenia_duo_pbAfterBattle(decision, canLose)
  ensure
    $PokemonGlobal.partner = old
  end
end

def pokemonExceedsLevelCap(pokemon)
  c = ArmeniaDuo.cap
  return armenia_duo_pokemonExceedsLevelCap(pokemon) unless c
  return false if c[0].nil?
  pokemon.level >= c[0].to_i
end

module Graphics
  class << self
    unless method_defined?(:armenia_duo_update)
      alias_method :armenia_duo_update, :update
      def update(*args)
        armenia_duo_update(*args)
        ArmeniaDuo.tick rescue nil
      end
    end
  end
end

class Scene_Map
  unless method_defined?(:armenia_duo_map_update)
    alias_method :armenia_duo_map_update, :update
    def update(*args)
      begin
        return if ArmeniaDuo.partner_step(self)
      rescue StandardError => e
        ArmeniaDuo.log("join: #{e.class} #{e.message}")
      end
      armenia_duo_map_update(*args)
    end
  end
end
