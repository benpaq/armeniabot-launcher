# armeniabot: Poképile, everyone's own Pokémon boxes outside the games (pokepile.js on the bot).
# The game makes every move itself, so the bot never edits a save:
#   into Poképile: the mon leaves the party/box, its Marshal copy waits in this save's outbox until the bot
#                  has it on disk (pile_put -> pile_ack), and the game saves at once
#   out of Poképile: the bot sends the game's own copy (or, for a Pokémon from another game, its summary and
#                  the game makes a fresh one), the game places it and saves (pile_got)
# Every mon that has been in Poképile carries a stamp (@armenia_pile = its uid). A mon that is sitting in
# Poképile but turns up in this save (an older save file or a backup, matched by stamp or by personal id)
# is a copy: the game sets it aside (pile.clones) and says so.
# Moves happen on the "Poképile" entry of the PC (the Poképile page opens over the game) or, for moves asked
# while the game was elsewhere, the next time the player stands still on the map.
class Pokemon
  attr_accessor :armenia_pile
end

class PokemonGlobalMetadata
  attr_accessor :armenia_pile
end

module ArmeniaPile
  @jobs = {}
  @slot = 0
  @hello_for = nil
  @species_sent = false
  @open = false
  @closed = false
  @last_view = nil
  @busy = false

  def self.try
    yield
  rescue StandardError
    nil
  end

  def self.say(msg)
    ArmeniaNet.send({ "t" => "pile", "m" => msg })
  end

  def self.toast(text)
    ArmeniaNet.send({ "t" => "toast", "text" => text })
  end

  def self.ready?
    $Trainer && $PokemonStorage && $PokemonGlobal && $game_map
  end

  def self.state
    s = $PokemonGlobal.armenia_pile
    unless s.is_a?(Hash)
      s = { "out" => {}, "done" => {}, "clones" => [] }
      $PokemonGlobal.armenia_pile = s
    end
    s["out"] ||= {}
    s["done"] ||= {}
    s["clones"] ||= []
    s
  end

  # ---- one Pokémon, as Poképile shows it ----
  def self.pkey(pk)
    "#{pk.personalID}:#{(pk.owner.id rescue 0)}"
  end

  def self.sig(pk)
    "#{pk.species}|#{pk.exp.to_i}|#{pk.personalID}"
  end

  def self.summary(pk)
    iv = (pk.iv || {}) rescue {}
    fusion = nil
    if try { pk.isFusion? }
      h = try { pk.get_head_species }
      b = try { pk.get_body_species }
      fusion = { "head" => h.id.to_s, "body" => b.id.to_s } if h && b
    end
    {
      "sp" => pk.species.to_s,
      "name" => (try { pk.speciesName } || pk.species.to_s),
      "nick" => (try { pk.name }),
      "lvl" => (try { pk.level } || 1),
      "egg" => !!try { pk.egg? },
      "shiny" => !!try { pk.shiny? },
      "gender" => (try { pk.male? } ? "male" : (try { pk.female? } ? "female" : nil)),
      "item" => (try { pk.item && pk.item.name }),
      "nature" => (try { pk.nature && pk.nature.name }),
      "ability" => (try { pk.ability && pk.ability.name }),
      "moves" => (try { pk.moves.map { |m| m.name } } || []),
      "moveIds" => (try { pk.moves.map { |m| m.id.to_s } } || []),
      "itemId" => (try { pk.item && pk.item.id.to_s }),
      "abilityId" => (try { pk.ability && pk.ability.id.to_s }),
      "ot" => (try { pk.owner.name }),
      "otId" => (try { pk.owner.public_id } || try { pk.owner.id & 0xFFFF }),
      "met" => (try { pk.obtain_level }),
      "happy" => (try { pk.happiness }),
      "hp" => (try { pk.hp }), "maxHp" => (try { pk.totalhp }),
      "stats" => { "hp" => (try { pk.totalhp } || 0), "atk" => (try { pk.attack } || 0), "def" => (try { pk.defense } || 0),
                   "spa" => (try { pk.spatk } || 0), "spd" => (try { pk.spdef } || 0), "spe" => (try { pk.speed } || 0) },
      "ivs" => { "hp" => iv[:HP].to_i, "atk" => iv[:ATTACK].to_i, "def" => iv[:DEFENSE].to_i,
                 "spa" => iv[:SPECIAL_ATTACK].to_i, "spd" => iv[:SPECIAL_DEFENSE].to_i, "spe" => iv[:SPEED].to_i },
      "exp" => (try { pk.exp.to_i } || 0),
      "uid" => pk.armenia_pile,
      "sig" => sig(pk), "pkey" => pkey(pk),
      "fusion" => fusion,
      "triple" => !!try { pk.isTripleFusion? },
      "shadow" => !!try { pk.shadowPokemon? },
    }
  end

  # every place a mon can be in: [where, box, index, pokemon]
  def self.each_place
    $Trainer.party.each_with_index { |pk, i| yield "party", -1, i, pk if pk }
    $PokemonStorage.maxBoxes.times do |b|
      $PokemonStorage.maxPokemon(b).times do |i|
        pk = $PokemonStorage[b, i]
        yield "box", b, i, pk if pk
      end
    end
  end

  def self.take(where, box, index)
    if where == "party"
      $Trainer.party.delete_at(index)
      $Trainer.party.compact!
    else
      $PokemonStorage[box, index] = nil
    end
  end

  # ---- what the bot is told ----
  def self.view
    boxes = []
    $PokemonStorage.maxBoxes.times do |b|
      box = $PokemonStorage[b]
      boxes << { "name" => (try { box.name } || "Box #{b + 1}"),
                 "mons" => (0...$PokemonStorage.maxPokemon(b)).map { |i| pk = $PokemonStorage[b, i]; pk ? summary(pk) : nil } }
    end
    { "type" => "pile_view", "trainer" => $Trainer.name, "tid" => (try { $Trainer.id }), "cur" => (try { $PokemonStorage.currentBox } || 0),
      "party" => $Trainer.party.compact.map { |pk| summary(pk) }, "boxes" => boxes, "savedAt" => Time.now.to_i }
  end

  def self.send_view(force = false)
    v = view
    key = [v["party"], v["boxes"], v["cur"]].hash
    return if !force && key == @last_view
    @last_view = key
    say(v)
  end

  def self.species_list
    list = []
    GameData::Species.each do |sp|
      next if sp.form != 0
      next if sp.id_number > NB_POKEMON
      list << sp.id.to_s
      list << sp.real_name.to_s
    end
    list
  rescue StandardError
    []
  end

  def self.hello
    return unless ready?
    s = state
    uids = []
    pkeys = []
    each_place { |_w, _b, _i, pk| uids << pk.armenia_pile if pk.armenia_pile; pkeys << pkey(pk) }
    out = s["out"].map { |job, o| { "job" => job, "lua" => o["lua"], "savedAt" => o["savedAt"] } }
    msg = { "type" => "pile_hello", "linked" => @open, "uids" => uids, "pkeys" => pkeys, "out" => out, "savedAt" => Time.now.to_i, "tid" => (try { $Trainer.id }) }
    unless @species_sent
      msg["species"] = species_list
      @species_sent = true
    end
    say(msg)
    send_view(true)
    @hello_for = $Trainer
  end

  # ---- the bot's answers ----
  ArmeniaNet.on("slot") { |m| @slot = m["n"].to_i }
  ArmeniaNet.on("netUp") { |_m| @hello_for = nil }
  ArmeniaNet.on("pileClosed") { |_m| @closed = true }
  ArmeniaNet.on("pile") do |m|
    msg = m["m"]
    next unless msg.is_a?(Hash)
    case msg["type"]
    when "pile_state"
      (msg["jobs"] || []).each { |j| @jobs[j["id"].to_s] = j if j.is_a?(Hash) }
      @clones = (msg["cloneKeys"] || (msg["clones"] || []).map { |u| { "uid" => u, "pkeys" => [] } })
    when "pile_jobs"
      (msg["jobs"] || []).each { |j| @jobs[j["id"].to_s] = j if j.is_a?(Hash) }
    when "pile_ack"
      state["out"].delete(msg["job"].to_s) if ready?
    end
  end

  # ---- moves ----
  def self.saved_once?
    !!(try { $Trainer.save_slot })
  end

  def self.save_now
    ok = (try { Game.save } ? true : false)
    echoln("[armenia] pokepile: save failed") rescue nil unless ok
    ok
  end

  def self.no(job, why)
    say({ "type" => "pile_no", "job" => job["id"], "why" => why })
    nil
  end

  def self.find_in(job)
    from = job["from"] || {}
    want = from["sig"].to_s
    where = from["where"] == "party" ? "party" : "box"
    pk = where == "party" ? $Trainer.party[from["index"].to_i] : (try { $PokemonStorage[from["box"].to_i, from["index"].to_i] })
    return [where, from["box"].to_i, from["index"].to_i, pk] if pk && sig(pk) == want
    found = nil
    each_place { |w, b, i, p| found ||= [w, b, i, p] if sig(p) == want }
    found
  end

  def self.do_in(job)
    hit = find_in(job)
    return no(job, "That Pokémon is not there any more.") unless hit
    where, box, index, pk = hit
    if where == "party" && $Trainer.party.compact.count { |p| !p.egg? } <= 1 && !pk.egg?
      return no(job, "One Pokémon has to stay in your party.")
    end
    take(where, box, index)
    pk.armenia_pile = job["uid"].to_s
    # our copy for Poképile: the game's own Marshal dump plus the card it shows (fusionpile.js)
    lua = ArmeniaJSON.generate({ "m" => [Marshal.dump(pk)].pack("m0"), "s" => summary(pk) })
    state["out"][job["id"].to_s] = { "lua" => lua, "uid" => pk.armenia_pile, "savedAt" => 0 }
    state["done"][job["id"].to_s] = Time.now.to_i
    [:in, job, pk]
  end

  def self.species_for(sum)
    keys = [sum["sp"], sum["name"]].compact.map { |v| v.to_s.downcase.gsub(/[^a-z0-9]/, "") }
    GameData::Species.each do |sp|
      next if sp.form != 0 || sp.id_number > NB_POKEMON
      k1 = sp.id.to_s.downcase.gsub(/[^a-z0-9]/, "")
      k2 = sp.real_name.to_s.downcase.gsub(/[^a-z0-9]/, "")
      return sp.id if keys.include?(k1) || keys.include?(k2)
    end
    nil
  end

  def self.by_name(kind, name)
    return nil if name.nil? || name.to_s.empty?
    want = name.to_s.downcase.gsub(/[^a-z0-9]/, "")
    kind.each { |d| return d.id if d.id.to_s.downcase.gsub(/[^a-z0-9]/, "") == want || d.real_name.to_s.downcase.gsub(/[^a-z0-9]/, "") == want }
    nil
  end

  # a Pokémon from another game, made fresh from what Poképile knows about it
  def self.from_summary(sum)
    sp = species_for(sum)
    return nil unless sp
    lvl = [[sum["lvl"].to_i, 1].max, Settings::MAXIMUM_LEVEL].min
    pk = Pokemon.new(sp, lvl, $Trainer)
    nick = sum["nick"].to_s
    pk.name = nick if !nick.empty? && nick.downcase != pk.speciesName.to_s.downcase && nick.length <= Pokemon::MAX_NAME_SIZE rescue nil
    pk.shiny = true if sum["shiny"]
    n = by_name(GameData::Nature, sum["nature"]); pk.nature = n if n
    a = by_name(GameData::Ability, sum["ability"]); pk.ability = a if a
    it = by_name(GameData::Item, sum["item"]); pk.item = it if it
    moves = (sum["moves"] || []).map { |mv| by_name(GameData::Move, mv) }.compact
    unless moves.empty?
      pk.moves.clear
      moves.first(4).each { |mv| pk.learn_move(mv) }
    end
    if sum["ivs"].is_a?(Hash)
      v = sum["ivs"]
      { :HP => "hp", :ATTACK => "atk", :DEFENSE => "def", :SPECIAL_ATTACK => "spa", :SPECIAL_DEFENSE => "spd", :SPEED => "spe" }.each { |k, f| pk.iv[k] = [[v[f].to_i, 0].max, 31].min }
    elsif sum["dvs"].is_a?(Hash)   # Crystal: 0-15
      d = sum["dvs"]
      dv = ->(f) { [[d[f].to_i * 2 + 1, 0].max, 31].min }
      pk.iv[:HP] = dv.call("hp"); pk.iv[:ATTACK] = dv.call("atk"); pk.iv[:DEFENSE] = dv.call("def")
      pk.iv[:SPECIAL_ATTACK] = dv.call("spc"); pk.iv[:SPECIAL_DEFENSE] = dv.call("spc"); pk.iv[:SPEED] = dv.call("spe")
    end
    pk.happiness = [[sum["happy"].to_i, 0].max, 255].min if sum["happy"]
    pk.obtain_text = "Poképile" rescue nil
    pk.calc_stats
    pk.heal rescue nil
    pk
  end

  def self.do_out(job)
    id = job["id"].to_s
    if state["done"][id]
      return [:got, job, nil]
    end
    pk = nil
    copy = (ArmeniaJSON.parse(job["native"] || job["lua"] || "") rescue nil)
    if copy.is_a?(Hash) && copy["m"].is_a?(String)
      pk = (Marshal.load(copy["m"].unpack1("m0")) rescue nil)
      pk = nil unless pk.is_a?(Pokemon)
    elsif copy.is_a?(Hash) && copy["s"].is_a?(Hash)   # never been here: made fresh from its card
      pk = (from_summary(copy["s"]) rescue nil)
    end
    return no(job, "Infinite Fusion couldn't make that Pokémon.") unless pk
    pk.armenia_pile = job["uid"].to_s
    to = job["to"] || {}
    if to["where"] == "party" && $Trainer.party.compact.length < Settings::MAX_PARTY_SIZE
      $Trainer.party.push(pk)
    else
      start = to["box"].to_i
      placed = false
      $PokemonStorage.maxBoxes.times do |k|
        b = (start + k) % $PokemonStorage.maxBoxes
        i = $PokemonStorage.pbFirstFreePos(b)
        next if i.nil? || i < 0
        $PokemonStorage[b, i] = pk
        placed = true
        break
      end
      return no(job, "Your boxes are full.") unless placed
    end
    try { $Trainer.pokedex.register(pk) }
    try { $Trainer.pokedex.set_owned(pk.species) }
    state["done"][id] = Time.now.to_i
    [:got, job, pk]
  end

  def self.drop_clones
    return if @clones.nil? || @clones.empty?
    list = @clones
    @clones = []
    gone = []
    list.each do |c|
      uid = c["uid"].to_s
      keys = Array(c["pkeys"]).map(&:to_s)
      hits = []
      each_place { |w, b, i, pk| hits << [w, b, i, pk] if (pk.armenia_pile && pk.armenia_pile == uid) || keys.include?(pkey(pk)) }
      hits.reverse_each do |w, b, i, pk|
        next if w == "party" && $Trainer.party.compact.length <= 1
        take(w, b, i)
        state["clones"] << { "uid" => uid, "native" => [Marshal.dump(pk)].pack("m0"), "at" => Time.now.to_i }
        gone << pk
      end
    end
    return if gone.empty?
    state["clones"] = state["clones"].last(50)
    save_now
    toast(gone.length == 1 ? "#{gone[0].name} is in your Poképile, so this copy was set aside." : "#{gone.length} Pokémon are in your Poképile, so their copies here were set aside.")
  end

  def self.prune
    d = state["done"]
    return if d.size < 300
    d.keys.sort_by { |k| d[k].to_i }.first(d.size - 200).each { |k| d.delete(k) }
  end

  # a job aimed at one save (multi-save Poképile): its slot, and the trainer playing it (a new game in the same slot is
  # another save). Jobs for other saves wait here: they come again when that save is open.
  def self.this_save?(j)
    return false unless j["slot"].to_i == 0 || @slot == 0 || j["slot"].to_i == @slot
    j["tid"].nil? || j["tid"].to_i == (try { $Trainer.id }).to_i
  end

  # run what the bot asked for (this save only), save once, then answer
  def self.process
    return if @busy || !ready?
    return if @jobs.empty? && (@clones.nil? || @clones.empty?)
    @busy = true
    begin
      drop_clones
      mine = @jobs.values.select { |j| this_save?(j) }
      return if mine.empty?
      unless saved_once?
        mine.each { |j| @jobs.delete(j["id"].to_s); no(j, "Save your game once first.") }
        return
      end
      results = []
      mine.each do |j|
        @jobs.delete(j["id"].to_s)
        r = begin
          j["kind"] == "in" ? do_in(j) : do_out(j)
        rescue StandardError => e
          echoln("[armenia] pokepile job: #{e.class} #{e.message}") rescue nil
          no(j, "Something went wrong in the game.")
        end
        results << r if r.is_a?(Array)
      end
      return if results.empty?
      prune
      ok = save_now
      at = Time.now.to_i
      results.each do |kind, job, _pk|
        if kind == :in
          o = state["out"][job["id"].to_s]
          next unless o
          o["savedAt"] = at
          say({ "type" => "pile_put", "job" => job["id"], "lua" => o["lua"], "savedAt" => at })
        else
          say({ "type" => "pile_got", "job" => job["id"], "savedAt" => at })
        end
      end
      toast("Saved.") unless ok
      send_view(true)
    ensure
      @busy = false
    end
  end

  def self.idle?
    return false unless $scene.is_a?(Scene_Map)
    return false if (try { $game_temp.in_battle }) || (try { $game_temp.in_menu }) || (try { $game_temp.message_window_showing })
    return false if try { $game_system.map_interpreter.running? }
    return false if try { $game_player.moving? }
    true
  end

  def self.update_map
    return unless ready?
    hello if @hello_for != $Trainer
    process if idle?
  end

  # ---- the PC entry: Poképile opens over the game; the game makes the moves while it is up ----
  def self.open_screen
    hello if @hello_for != $Trainer
    @open = true
    @closed = false
    say({ "type" => "pile_link", "on" => true })
    ArmeniaNet.send({ "t" => "pileOpen" })
    vp = Viewport.new(0, 0, Graphics.width, Graphics.height)
    vp.z = 99_999
    bg = Sprite.new(vp)
    bg.bitmap = Bitmap.new(Graphics.width, Graphics.height)
    bg.bitmap.fill_rect(0, 0, Graphics.width, Graphics.height, Color.new(0, 0, 0, 150))
    try { pbSetSystemFont(bg.bitmap) }
    bg.bitmap.font.color = Color.new(255, 255, 255)
    bg.bitmap.draw_text(0, Graphics.height / 2 - 24, Graphics.width, 32, _INTL("Poképile is open"), 1)
    bg.bitmap.font.size = 20 rescue nil
    bg.bitmap.draw_text(0, Graphics.height / 2 + 8, Graphics.width, 28, _INTL("Close it to come back here."), 1)
    frames = 0
    loop do
      Graphics.update
      Input.update
      frames += 1
      process
      break if @closed
      if frames > 20 && Input.trigger?(Input::BACK)
        ArmeniaNet.send({ "t" => "pileClose" })
        break
      end
    end
    bg.bitmap.dispose
    bg.dispose
    vp.dispose
    @open = false
    say({ "type" => "pile_link", "on" => false })
    process
  end
end

class PokepilePC
  def shouldShow?
    true
  end

  def name
    _INTL("Poképile")
  end

  def access
    pbMessage(_INTL("\\se[PC access]Connected to Poképile."))
    ArmeniaPile.open_screen
  end
end
PokemonPCList.registerPC(PokepilePC.new)

class Scene_Map
  unless method_defined?(:armenia_pile_update)
    alias_method :armenia_pile_update, :update
    def update(*args)
      armenia_pile_update(*args)
      begin
        ArmeniaPile.update_map if $scene == self
      rescue StandardError => e
        echoln("[armenia] pokepile: #{e.class} #{e.message}") rescue nil
      end
    end
  end
end

# the bot also sees the boxes after every save
module SaveData
  class << self
    unless method_defined?(:armenia_pile_save_to_file)
      alias_method :armenia_pile_save_to_file, :save_to_file
      def save_to_file(*args)
        r = armenia_pile_save_to_file(*args)
        begin
          ArmeniaPile.send_view if ArmeniaPile.ready?
        rescue StandardError
        end
        r
      end
    end
  end
end
