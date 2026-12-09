# armeniabot: achievements (library v3). The library keeps them (achv.js on the bot); the game only says when you earn
# one: {"t"=>"ach","id"=>"IF1"} goes to the page, which passes it to the bot through the relay (fusionnet.js) with your
# sign-in. Calling it again for one you have does nothing.
#   - things you do (fuse, unfuse, the closet, hatching, a duo win, the Hall of Fame, Poképile) unlock right away
#   - things your save shows (badges, money, dex, Pokémon you own) are checked now and then on the map; the first check
#     after loading a save is quiet (progress from before the achievements existed: no pop-ups)
class PokemonGlobalMetadata
  attr_accessor :armenia_fused   # the different fusions this player made (species symbols)
end

module ArmeniaAch
  SCAN_EVERY = 300
  @sent = {}
  @scanned = false
  @scan_at = -9999

  def self.unlock(id, quiet = false)
    id = id.to_s
    return if @sent[id]
    @sent[id] = true
    ArmeniaNet.send({ "t" => "ach", "id" => id, "q" => quiet ? 1 : 0 })
  rescue StandardError
    nil
  end

  def self.loud(id)
    unlock(id, false)
  end

  def self.each_pokemon
    ($Trainer.party || []).each { |pk| yield pk if pk && !pk.egg? }
    st = $PokemonStorage
    return unless st
    (st.maxBoxes rescue 0).times do |b|
      (st.maxPokemon(b) rescue 0).times do |i|
        pk = (st[b, i] rescue nil)
        yield pk if pk && !pk.egg?
      end
    end
  end

  def self.count_true(list)
    return 0 unless list.is_a?(Array)
    list.count { |v| v == true }
  end

  def self.custom_sprite?(pk)
    list = ($game_temp.custom_sprites_list rescue nil)
    return false unless list
    sym = (get_fusion_symbol(pk.species, pk.species) rescue pk.species)
    list.include?(sym)
  rescue StandardError
    false
  end

  def self.legendary_fusion?(pk)
    pk.isFusion? && is_legendary(pk.species)
  rescue StandardError
    false
  end

  def self.randomized?
    [975, 778, 987, 36, 957].any? { |i| $game_switches[i] }
  rescue StandardError
    false
  end

  def self.fused_set
    $PokemonGlobal.armenia_fused ||= []
  end

  # what the save shows
  def self.scan
    return unless $Trainer && $PokemonGlobal
    q = !@scanned
    @scanned = true
    b = ($Trainer.badge_count rescue 0)
    unlock("IF10", q) if b >= 1
    unlock("IF11", q) if b >= 8
    unlock("IF12", q) if b >= 16
    league = ($PokemonGlobal.hallOfFameLastNumber.to_i > 0 rescue false) || $game_switches[12]
    unlock("IF13", q) if league
    unlock("IF24", q) if league && randomized? && q   # (new ones come from the Hall of Fame itself)
    unlock("IF22", q) if ($Trainer.money rescue 0) >= 100_000
    dex = $Trainer.pokedex
    unlock("IF15", q) if count_true(dex.instance_variable_get(:@owned_standard)) >= 150
    owned_fusions = (dex.instance_variable_get(:@owned_fusion) || []).sum { |row| count_true(row) } rescue 0
    unlock("IF3", q) if owned_fusions >= 100
    quests = (get_completed_quests(false).length rescue 0)
    unlock("IF21", q) if quests >= 10
    fused = ($game_variables[126].to_i rescue 0)
    unlock("IF1", q) if fused > 0 && q
    unlock("IF2", q) if fused_set.length >= 10 || (q && fused >= 10 && owned_fusions >= 10)
    unlock("IF23", q) if q && ($game_variables[298].to_i rescue 0) > 0
    customs = {}
    each_pokemon do |pk|
      unlock("IF14", q) if (pk.shiny? rescue false)
      unlock("IF16", q) if pk.level >= 100
      unlock("IF5", q) if (pk.isTripleFusion? rescue false)
      next unless (pk.isFusion? rescue false)
      unlock("IF4", q) if (pk.isSelfFusion? rescue false)
      unlock("IF8", q) if legendary_fusion?(pk)
      customs[pk.species] = true if custom_sprite?(pk)
      unlock("IF23", q) if q && pk.obtain_method == 1
    end
    unlock("IF9", q) if customs.length >= 25
    party = ($Trainer.party || []).compact.reject(&:egg?)
    unlock("IF7", q) if party.length >= 6 && party.all? { |pk| (pk.isFusion? || pk.isTripleFusion?) rescue false }
  rescue StandardError => e
    echoln("[armenia] achievements: #{e.class} #{e.message}") rescue nil
  end

  def self.update
    now = ArmeniaNet.frame
    return if now - @scan_at < SCAN_EVERY
    return unless ArmeniaCoop.map_free?
    @scan_at = now
    scan
  end

  # a fusion was just made (the game's own challenge hook, after a fusion that went through)
  def self.fused(head, body)
    loud("IF1")
    sym = (get_fusion_symbol(head.species, body.species) rescue nil)
    if sym
      fused_set << sym.to_s unless fused_set.include?(sym.to_s)
      loud("IF2") if fused_set.length >= 10
    end
    loud("IF4") if head.species == body.species
    loud("IF8") if (is_legendary(head.species) || is_legendary(body.species) rescue false)
    loud("IF14") if (head.shiny? || body.shiny? rescue false)
    tid = ($Trainer.id rescue nil)
    loud("IF19") if [head, body].any? { |p| (p.owner && p.owner.id != tid) rescue false }
    @scan_at = -9999   # look at the party again soon (six fusions, custom sprites)
  end
end

# ---- what you do ----
alias armenia_ach_checkFuseChallenges checkFuseChallenges unless defined?(armenia_ach_checkFuseChallenges)
def checkFuseChallenges(head_pokemon, body_pokemon, *rest)
  begin
    ArmeniaAch.fused(head_pokemon, body_pokemon)
  rescue StandardError
  end
  armenia_ach_checkFuseChallenges(head_pokemon, body_pokemon, *rest)
end

alias armenia_ach_unfuseCore unfuseCore unless defined?(armenia_ach_unfuseCore)
def unfuseCore(*args)
  r = armenia_ach_unfuseCore(*args)
  ArmeniaAch.loud("IF6")
  r
end

alias armenia_ach_pbHatch pbHatch unless defined?(armenia_ach_pbHatch)
def pbHatch(*args)
  r = armenia_ach_pbHatch(*args)
  ArmeniaAch.loud("IF23")
  r
end

# the closet (common event 80 calls changeOutfit)
alias armenia_ach_changeOutfit changeOutfit unless defined?(armenia_ach_changeOutfit)
def changeOutfit(*args)
  before = [($Trainer.clothes rescue nil), ($Trainer.hat rescue nil), ($Trainer.hat2 rescue nil)]
  r = armenia_ach_changeOutfit(*args)
  after = [($Trainer.clothes rescue nil), ($Trainer.hat rescue nil), ($Trainer.hat2 rescue nil)]
  ArmeniaAch.loud("IF20") if before != after
  r
end

class HallOfFame_Scene
  unless method_defined?(:armenia_ach_saveHallEntry)
    alias_method :armenia_ach_saveHallEntry, :saveHallEntry
    def saveHallEntry(*args)
      r = armenia_ach_saveHallEntry(*args)
      ArmeniaAch.loud("IF13")
      ArmeniaAch.loud("IF24") if ArmeniaAch.randomized?
      r
    end
  end
end

class Scene_Map
  unless method_defined?(:armenia_ach_update)
    alias_method :armenia_ach_update, :update
    def update(*args)
      armenia_ach_update(*args)
      begin
        ArmeniaAch.update if $scene == self
      rescue StandardError => e
        echoln("[armenia] achievements: #{e.class} #{e.message}") rescue nil
      end
    end
  end
end
