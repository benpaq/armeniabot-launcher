# armeniabot: playing together. Everyone else playing Infinite Fusion shows up in your game when you're on the
# same map: their own trainer (skin, clothes, hair, hats and colors), walking, running, biking or surfing, with
# their name over their head. Each player plays their own save; nobody can change anyone else's game.
module ArmeniaCoop
  APPEARANCE_KEYS = [:skin_tone, :hat, :clothes, :hair, :hair_color, :clothes_color, :hat_color, :hat2, :hat2_color]
  @peers = {}
  @last_sent = nil
  @last_full = -9999
  @hidden = false

  class << self
    attr_accessor :hidden
    attr_reader :peers
  end

  # ---- a remote trainer on our map ----
  # Smooth walking (like Procedural Crystal): every step the other player takes comes in as a tile; they walk that
  # exact path at their own speed. When their steps stop arriving while they're still walking (lag), they keep going
  # up to PREDICT tiles in the same direction (dead reckoning); a wrong guess walks back to the real tile.
  class RemoteChar < Game_Character
    PREDICT = 2
    attr_accessor :target_dir, :walking

    def initialize(map)
      super(map)
      @through = true
      @walk_anime = true
      @step_anime = false
      @path = []          # tiles still to walk, oldest first
      @guess = []         # tiles we walked (or will walk) on a guess
      @real = nil         # the last tile the other player really was on
      @target_dir = 2
      @walking = false    # their last message said they were mid-step
      @heard = 0          # frame of their last message
    end

    def place(x, y, dir)
      moveto(x, y)
      @direction = dir
      @target_dir = dir
      @path.clear
      @guess.clear
      @real = [x, y]
    end

    # a message from the other player: where they are now (jump: they hopped down a ledge to there)
    def heard(x, y, dir, walking, jump = false)
      @heard = ArmeniaNet.frame
      @target_dir = dir if [2, 4, 6, 8].include?(dir)
      @walking = walking
      return if @real == [x, y]
      if (gi = @guess.index([x, y]))
        @guess = @guess[(gi + 1)..-1] || []            # guessed right
        @real = [x, y]
        return
      end
      unless @guess.empty?                              # guessed wrong: forget the guesses, walk back
        @path.clear
        @guess.clear
        ArmeniaCoop.stat(:wrong)
      end
      last = @path.last || [@x, @y]
      if jump && (last[0] - x).abs + (last[1] - y).abs <= 3 && (last[0] == x || last[1] == y)
        @path << [x, y, :jump]                          # a ledge: hop over it like they did
      elsif (last[0] - x).abs + (last[1] - y).abs > 4 || (@x - x).abs + (@y - y).abs > 8
        place(x, y, @target_dir)                        # too far (a warp, a long lag): jump there
      else
        # fill in the straight steps between (messages can skip a tile)
        cx, cy = last
        while [cx, cy] != [x, y]
          if cx != x then cx += (x > cx ? 1 : -1) else cy += (y > cy ? 1 : -1) end
          @path << [cx, cy]
        end
      end
      @real = [x, y]
    end

    def free_ahead?(x, y, dir)
      nx = x + (dir == 6 ? 1 : dir == 4 ? -1 : 0)
      ny = y + (dir == 2 ? 1 : dir == 8 ? -1 : 0)
      return nil if $game_player && $game_player.x == nx && $game_player.y == ny
      @through = false
      ok = (passable?(x, y, dir) rescue false)
      @through = true
      ok ? [nx, ny] : nil
    end

    def update
      unless moving? || jumping?
        if (nxt = @path.first)
          if [@x, @y] == nxt[0, 2]
            @path.shift
          else
            step_to(nxt)
          end
        elsif @walking && @guess.length < PREDICT && ArmeniaNet.frame - @heard < 30 &&
              (n = free_ahead?(@x, @y, @target_dir))
          @guess << n                                    # keep walking on a guess
          @path << n
          step_to(n)
        elsif @real && [@x, @y] != @real && (!@walking || ArmeniaNet.frame - @heard >= 30)
          ArmeniaCoop.stat(:back) unless @guess.empty?
          @guess.clear
          step_to(@real)                                 # stopped (or went quiet): back to the real tile
        else
          @direction = @target_dir
        end
      end
      super
    end

    def step_to(t)
      dx = t[0] - @x
      dy = t[1] - @y
      if t[2] == :jump && dx.abs + dy.abs <= 3
        @path.shift if @path.first.equal?(t)
        @direction = dx > 0 ? 6 : dx < 0 ? 4 : dy > 0 ? 2 : 8 unless dx == 0 && dy == 0
        jump(dx, dy)
      elsif dx.abs + dy.abs > 1 && !@path.empty? && @path.length > 6
        moveto(t[0], t[1])
      elsif dx > 0 then move_right
      elsif dx < 0 then move_left
      elsif dy > 0 then move_down
      elsif dy < 0 then move_up
      end
    end

    def lag
      @path.length
    end
  end

  @stats = Hash.new(0)
  def self.stat(k)
    @stats[k] += 1
  end

  def self.stats
    @stats
  end

  class Peer
    attr_accessor :id, :name, :map, :x, :y, :dir, :speed, :action, :appearance, :char, :sprite, :tag, :seen, :bitmap_key, :walking, :tag_key, :char_seen, :trainer, :head, :jump, :run

    def initialize(id)
      @id = id
      @seen = 0
    end

    def dispose
      @sprite.dispose if @sprite && !@sprite.disposed?
      @tag.bitmap.dispose if @tag && !@tag.disposed? && @tag.bitmap
      @tag.dispose if @tag && !@tag.disposed?
      @sprite = nil
      @tag = nil
      @char = nil
      @bitmap_key = nil
    end
  end

  def self.appearance_of_me
    return nil unless $Trainer
    APPEARANCE_KEYS.map { |k| ($Trainer.respond_to?(k) ? $Trainer.send(k) : nil) }
  end

  def self.make_appearance(a)
    a = Array(a)
    TrainerAppearance.new(a[0] || 0, a[1], a[2] || Settings::PLAYER_TEMP_OUTFIT_FALLBACK, a[3], a[4] || 0, a[5] || 0, a[6] || 0, a[7], a[8] || 0)
  end

  @bitmaps = {}
  def self.bitmap_for(peer)
    key = [peer.appearance, peer.action].inspect
    bmp = @bitmaps[key]
    return bmp if bmp && !bmp.disposed?
    action = peer.action.to_s
    action = "walk" if action.empty? || action == "fish" || action.start_with?("dive")
    begin
      bmp = generateNPCClothedBitmapStatic(make_appearance(peer.appearance), action)
    rescue StandardError => e
      echoln("[armenia] could not draw #{peer.name}: #{e.message}") rescue nil
      bmp = (generateNPCClothedBitmapStatic(make_appearance(peer.appearance), "walk") rescue Bitmap.new(32, 48))
    end
    @bitmaps.shift.last.dispose rescue nil if @bitmaps.size > 24
    @bitmaps[key] = bmp
  end

  # ---- messages from the page ----
  ArmeniaNet.on("peer") do |m|
    id = m["id"].to_s
    p = (@peers[id] ||= Peer.new(id))
    p.trainer = m["name"].to_s[0, 24] if m["name"]
    p.name = (m["dname"] || m["name"]).to_s[0, 24] if m["dname"] || m["name"]
    p.map = m["map"].to_i
    p.x = m["x"].to_i
    p.y = m["y"].to_i
    p.dir = m["dir"].to_i
    p.speed = m["speed"] ? m["speed"].to_f : nil
    p.action = m["action"].to_s if m["action"]
    p.walking = m["mv"].to_i == 1
    p.jump = m["j"].to_i == 1
    p.appearance = m["app"] if m["app"]
    p.run = m["run"].to_s if m.key?("run")   # the co-op run save they are playing (008_run.rb)
    p.seen = ArmeniaNet.frame
  end
  ArmeniaNet.on("gone") do |m|
    p = @peers.delete(m["id"].to_s)
    p.dispose if p
  end
  ArmeniaNet.on("hide") do |m|
    @hidden = !!m["on"]
  end

  # ---- every frame on the map ----
  def self.update_map(scene)
    return unless $game_map && $game_player
    send_me
    first_card
    viewport = Spriteset_Map.viewport rescue nil
    return unless viewport
    @peers.each_value do |p|
      here = !@hidden && p.map == $game_map.map_id && p.appearance
      unless here
        p.dispose if p.sprite || p.char
        next
      end
      if p.char.nil? || p.char.map != $game_map
        p.dispose
        p.char = RemoteChar.new($game_map)
        p.char.place(p.x, p.y, p.dir)
      end
      if p.seen != p.char_seen
        p.char_seen = p.seen
        p.char.heard(p.x, p.y, p.dir, p.walking, p.jump)
      end
      # their own speed, one faster while catching up
      if p.speed && p.char.respond_to?(:move_speed=)
        p.char.move_speed = [p.speed + (p.char.lag > 1 ? 1 : 0), 6].min
      end
      p.char.update
      draw(p, viewport)
    end
    spread_tags
  end

  # two players standing close: lift the higher tag so the names never cover each other
  def self.spread_tags
    placed = []
    tags = @peers.values.map(&:tag).select { |t| t && !t.disposed? && t.bitmap && !t.bitmap.disposed? }
    tags.sort_by { |t| -t.y }.each do |t|
      w = t.bitmap.width
      h = t.bitmap.height
      6.times do
        l = t.x - t.ox
        top = t.y - t.oy
        hit = placed.find { |q| l < q[0] + q[2] && q[0] < l + w && top < q[1] + q[3] && q[1] < top + h }
        break unless hit
        t.y = hit[1] - 1 - h + t.oy
      end
      placed << [t.x - t.ox, t.y - t.oy, w, h]
    end
  end

  def self.draw(p, viewport)
    if p.sprite.nil? || p.sprite.disposed?
      p.sprite = Sprite.new(viewport)
      p.tag = Sprite.new(viewport)
      p.tag_key = nil
    end
    tkey = [p.name, ArmeniaCoop.avatar(p.id) ? 1 : 0, ArmeniaCoop.teammate?(p.id) ? 1 : 0]
    if p.tag_key != tkey
      p.tag_key = tkey
      p.tag.bitmap.dispose if p.tag.bitmap && !p.tag.bitmap.disposed?
      p.tag.bitmap = ArmeniaCoop.name_tag(p.name.to_s, ArmeniaCoop.avatar(p.id), ArmeniaCoop.teammate?(p.id))
      p.tag.ox = p.tag.bitmap.width / 2
      p.tag.oy = p.tag.bitmap.height
    end
    key = [p.appearance, p.action]
    if p.bitmap_key != key
      p.sprite.bitmap = bitmap_for(p)
      p.bitmap_key = key
      p.head = nil
    end
    bmp = p.sprite.bitmap
    return unless bmp
    cw = bmp.width / 4
    ch = bmp.height / 4
    p.head ||= head_room(bmp, cw, ch)
    row = [[(p.char.direction - 2) / 2, 0].max, 3].min
    p.sprite.src_rect.set(p.char.pattern * cw, row * ch, cw, ch)
    p.sprite.ox = cw / 2
    p.sprite.oy = ch
    p.sprite.x = p.char.screen_x
    p.sprite.y = p.char.screen_y
    p.sprite.z = p.char.screen_z(ch)
    pbDayNightTint(p.sprite) rescue nil
    p.tag.x = p.sprite.x
    p.tag.y = p.sprite.y - ch + p.head + 1   # just over their head (the frames have empty space on top)
    p.tag.z = 90_000 + p.sprite.y   # over roofs, fences and trees too
  end

  # empty rows above the head in the first frame (once per look)
  def self.head_room(bmp, cw, ch)
    ch.times do |y|
      (0...cw).step(2) { |x| return [y - 2, 0].max if bmp.get_pixel(x, y).alpha > 0 }
    end
    0
  rescue StandardError
    0
  end

  def self.send_me
    pl = $game_player
    action = pl.character_name.to_s
    state = [$game_map.map_id, pl.x, pl.y, pl.direction, action, (pl.move_speed rescue 3), (pl.moving? ? 1 : 0), (pl.jumping? ? 1 : 0)]
    now = ArmeniaNet.frame
    full = now - @last_full > 120
    return if state == @last_sent && !full
    msg = { "t" => "me", "map" => state[0], "x" => state[1], "y" => state[2], "dir" => state[3], "action" => action, "speed" => state[5], "mv" => state[6] }
    msg["j"] = 1 if state[7] == 1
    if full
      msg["app"] = appearance_of_me
      msg["name"] = ($Trainer.name rescue "")
      msg["badges"] = ($Trainer.badge_count rescue 0)
      msg["mapname"] = ($game_map.name rescue "")
      msg["run"] = ((defined?(ArmeniaRun) && ArmeniaRun.id) || "")
      @last_full = now
    end
    ArmeniaNet.send(msg)
    @last_sent = state
  end
end

class Scene_Map
  unless method_defined?(:armenia_coop_update)
    alias_method :armenia_coop_update, :update
    def update(*args)
      armenia_coop_update(*args)
      begin
        ArmeniaCoop.update_map(self) if $scene == self
      rescue StandardError => e
        echoln("[armenia] coop: #{e.class} #{e.message}") rescue nil
      end
    end
  end
end

# what the save slot card shows (sent to the page each time the game saves)
module ArmeniaCoop
  def self.save_info
    party = ($Trainer.party rescue []) || []
    secs = ($stats.play_time.to_i rescue (Graphics.frame_count / Graphics.frame_rate rescue 0)).to_i
    {
      "t" => "saveinfo",
      "player" => ($Trainer.name rescue ""),
      "badges" => ($Trainer.badge_count rescue 0),
      "map" => ($game_map.name rescue ""),
      "time" => format("%d:%02d", secs / 3600, (secs / 60) % 60),
      "file" => ($Trainer.save_slot.to_s rescue ""),
      "ngp" => (($Trainer.new_game_plus_unlocked ? true : false) rescue false),
      "coop" => (defined?(ArmeniaRun) ? ArmeniaRun.info : nil),
      "party" => party.compact.map { |pk| { "name" => (pk.name rescue "?"), "level" => (pk.level rescue 0), "species" => (pk.species.to_s rescue ""), "fusion" => (pk.isFusion? rescue false) }.merge(icons_of(pk)) },
    }
  end

  # the party icons on the save card: the game's own icon files (a path from Graphics/ on); a fusion sends its head's
  # and its body's, and the page puts them together like the game does (head on top, body from row 42 down)
  def self.icon_path(file)
    s = file.to_s
    i = s.index("Graphics/")
    return nil unless i
    r = s[i..-1]
    r += ".png" unless r =~ /\.(png|gif)\z/i
    r
  end

  # the save card's pictures: each party Pokémon's front sprite as the game draws it (custom fusion art, shiny, hat),
  # 96x96 each in one strip, next to the save file (the page keeps it with the save files, so the load page can show it)
  CARD_FILE = "armenia_card.png"
  def self.write_card(file_path)
    party = (($Trainer.party rescue []) || []).compact.first(6)
    return nil if party.empty? || !file_path
    s = 96
    out = Bitmap.new(s * party.length, s)
    party.each_with_index do |pk, i|
      ab = (GameData::Species.sprite_bitmap_from_pokemon(pk) rescue nil)
      next unless ab
      begin
        src = ab.bitmap
        hat = nil
        if (pk.hat rescue nil)
          hat = Bitmap.new(src.width, src.height)
          hat.blt(0, 0, src, src.rect)
          add_hat_to_bitmap(hat, pk.hat, pk.hat_x, pk.hat_y, 1, pk.hat_mirrored_horizontal, pk.hat_mirrored_vertical) rescue nil
          src = hat
        end
        out.stretch_blt(Rect.new(i * s, 0, s, s), src, src.rect)
        hat.dispose if hat
      ensure
        ab.dispose rescue nil
      end
    end
    # (Bitmap#to_file can't reach the save folder here, so the PNG is made in Ruby from the raw pixels)
    dest = File.join(File.dirname(file_path.to_s), CARD_FILE)
    File.open(dest, "wb") { |f| f.write(png(out)) }
    (ArmeniaNet.send("t" => "log", "text" => "[armenia] save card #{dest} #{File.size(dest) rescue -1}") rescue nil) if $DEBUG_CARD
    out.dispose
    Time.now.to_i
  rescue StandardError => e
    (ArmeniaNet.send("t" => "log", "text" => "[armenia] save card: #{e.class} #{e.message} #{(e.backtrace || [])[0, 3].join(" | ")}") rescue nil)
    nil
  end

  def self.png(bmp)
    w = bmp.width
    h = bmp.height
    raw = bmp.raw_data   # RGBA, top row first
    rows = String.new(capacity: (w * 4 + 1) * h, encoding: Encoding::BINARY)
    h.times { |y| rows << "\0".b << raw.byteslice(y * w * 4, w * 4) }
    chunk = lambda { |type, data| [data.bytesize].pack("N") + type + data + [Zlib.crc32(type + data)].pack("N") }
    "\x89PNG\r\n\x1a\n".b + chunk.call("IHDR".b, [w, h, 8, 6, 0, 0, 0].pack("NNCCCCC")) +
      chunk.call("IDAT".b, Zlib::Deflate.deflate(rows, 9)) + chunk.call("IEND".b, "".b)
  end

  # once per visit, a little after the map shows: draw the card's pictures for this save too (so a save made before
  # the pictures existed gets them without saving again)
  def self.first_card
    return if @card_done
    @card_wait = (@card_wait || 0) + 1
    return if @card_wait < 120
    @card_done = true
    dir = (System.data_directory rescue nil).to_s
    return if dir.empty?
    card = write_card(File.join(dir, "x"))
    return unless card
    info = save_info
    info["party"].each { |p| p["card"] = card }
    ArmeniaNet.send(info)
  rescue StandardError
    nil
  end

  def self.icons_of(pk)
    return { "egg" => true } if (pk.egg? rescue false)
    return {} if (pk.isTripleFusion? rescue false)
    if (pk.isFusion? rescue false)
      body_id = getBodyID(pk.species)
      head_id = getHeadID(pk.species, body_id)
      head = GameData::Species.get(head_id).species
      body = GameData::Species.get(body_id).species
      return { "head" => icon_path(GameData::Species.icon_filename(head, pk.spriteform_head)),
               "body" => icon_path(GameData::Species.icon_filename(body, pk.spriteform_body)) }
    end
    { "icon" => icon_path(GameData::Species.icon_filename(pk.species, (pk.spriteform_head rescue nil), pk.gender, (pk.shiny? rescue false))) }
  rescue StandardError
    {}
  end
end

module SaveData
  class << self
    unless method_defined?(:armenia_save_to_file)
      alias_method :armenia_save_to_file, :save_to_file
      def save_to_file(*args)
        r = armenia_save_to_file(*args)
        begin
          ArmeniaNet.send(ArmeniaCoop.save_info)
          ArmeniaNet.tick
          # then the pictures, and the card again with their version (kept on each party entry: the bot keeps
          # only the card fields it knows)
          card = ArmeniaCoop.write_card(args[0])
          if card
            info = ArmeniaCoop.save_info
            info["party"].each { |p| p["card"] = card }
            ArmeniaNet.send(info)
          end
          ArmeniaNet.tick
        rescue StandardError
        end
        r
      end
    end
  end
end

ArmeniaNet.on("peersReset") do |m|
  ArmeniaCoop.peers.each_value { |p| p.dispose }
  ArmeniaCoop.peers.clear
end
