# armeniabot: LINK, the menu for the other players (like Procedural Crystal's).
#   - talk to another player (face them and press the A button), right-click them, or press L for everyone online
#   - TEAM UP: two teammates on the same map fight wild Pokémon, trainers and gym leaders together in double battles
#     (006_duo.rb); LEAVE THE TEAM; JOIN (go to your teammate); WAVE
# Name tags show the player's Discord picture (the page sends it, scaled down) and turn gold for your teammate.
module ArmeniaCoop
  @avatars = {}
  @team = nil          # the teammate's Discord id
  @team_name = nil
  @asks = []           # things to show when the map is free: [:invite, id, name], [:menu, id], [:list]
  @invited = {}        # id -> frame we asked them
  @waves = {}          # id -> frame they waved

  class << self
    attr_reader :team, :team_name
  end

  def self.avatar(id)
    b = @avatars[id.to_s]
    b && !b.disposed? ? b : nil
  end

  def self.peer(id)
    @peers[id.to_s]
  end

  def self.teammate?(id)
    @team && @team == id.to_s
  end

  def self.name_of(id)
    p = @peers[id.to_s]
    p ? p.name.to_s : "?"
  end

  TEXT_DROP = 5   # the small font sits high in its line: move it down to the middle of the box

  # a name tag: [picture] name, on a dark rounded box (gold edge for the teammate)
  def self.name_tag(name, pic, mate)
    probe = Bitmap.new(8, 8)
    pbSetSmallFont(probe) rescue nil
    probe.font.size = 18 rescue nil
    tw = (probe.text_size(name).width rescue name.length * 8)
    probe.dispose
    ph = 20
    w = tw + 12 + (pic ? ph + 4 : 0)
    h = 24
    b = Bitmap.new(w, h)
    pbSetSmallFont(b) rescue nil
    b.font.size = 18 rescue nil
    edge = mate ? Color.new(255, 210, 80, 230) : Color.new(0, 0, 0, 0)
    bg = Color.new(10, 12, 24, 170)
    b.fill_rect(2, 0, w - 4, h, edge)
    b.fill_rect(0, 2, w, h - 4, edge)
    b.fill_rect(3, 1, w - 6, h - 2, bg)
    b.fill_rect(1, 3, w - 2, h - 6, bg)
    x = 6
    if pic
      b.stretch_blt(Rect.new(4, 2, ph, ph), pic, Rect.new(0, 0, pic.width, pic.height))
      x = 4 + ph + 4
    end
    ty = TEXT_DROP
    b.font.color = Color.new(0, 0, 0, 160)
    b.draw_text(x + 1, ty + 1, tw + 4, h, name, 0)
    b.font.color = mate ? Color.new(255, 226, 120) : Color.new(255, 255, 255)
    b.draw_text(x, ty, tw + 4, h, name, 0)
    b
  end

  # ---- the page sends each player's picture once (RGBA, already round) ----
  ArmeniaNet.on("avatar") do |m|
    id = m["id"].to_s
    w = m["w"].to_i
    h = m["h"].to_i
    next if w <= 0 || h <= 0 || w > 64 || h > 64
    data = (m["rgba"].to_s.unpack1("m0") rescue "")
    next if data.bytesize != w * h * 4
    b = Bitmap.new(w, h)
    bytes = data.bytes
    i = 0
    h.times do |y|
      w.times do |x|
        a = bytes[i + 3]
        b.set_pixel(x, y, Color.new(bytes[i], bytes[i + 1], bytes[i + 2], a)) if a > 0
        i += 4
      end
    end
    old = @avatars[id]
    @avatars[id] = b
    old.dispose if old && !old.disposed?
  end

  # ---- talking to other players (messages from them come through the page as {t:'duo', from, name, m}) ----
  def self.to(id, msg)
    ArmeniaNet.send({ "t" => "to", "id" => id.to_s, "msg" => msg.merge("t" => "duo") })
  end

  def self.toast(text)
    ArmeniaNet.send({ "t" => "toast", "text" => text.to_s })
  end

  def self.set_team(id, name)
    @team = id ? id.to_s : nil
    @team_name = name
    ArmeniaNet.send({ "t" => "team", "id" => @team, "name" => name })
  end

  ArmeniaNet.on("duo") do |m|
    from = m["from"].to_s
    body = m["m"] || {}
    name = (m["name"] || name_of(from)).to_s
    case body["k"]
    when "invite"
      if teammate?(from)
        to(from, { "k" => "accept" })
      else
        @asks << [:invite, from, name]
      end
    when "accept"
      if @invited[from]
        @invited.delete(from)
        set_team(from, name)
        toast("You and #{name} are a team! Wild Pokémon and trainers near you both become double battles.")
      end
    when "decline"
      @invited.delete(from)
      toast("#{name} can't team up right now.")
    when "leave"
      if teammate?(from)
        set_team(nil, nil)
        toast("#{name} left the team.")
      end
    when "wave"
      @waves[from] = ArmeniaNet.frame
      toast("#{name} waves at you!")
    when "story", "storyHave", "rando", "randoAsk"   # co-op runs (008_run.rb)
      ArmeniaRun.message(from, body) if defined?(ArmeniaRun)
    else
      ArmeniaDuo.message(from, body) if defined?(ArmeniaDuo)
    end
  end

  ArmeniaNet.on("gone") do |m|
    id = m["id"].to_s
    if teammate?(id)
      toast("#{@team_name} went offline. You're still a team when they're back.")
    end
  end

  # right click on the game picture (game pixels)
  ArmeniaNet.on("rclick") do |m|
    x = m["x"].to_i
    y = m["y"].to_i
    hit = nil
    @peers.each_value do |p|
      s = p.sprite
      next unless s && !s.disposed? && s.bitmap && p.char
      w = s.src_rect.width
      h = s.src_rect.height
      next unless x >= s.x - w / 2 && x < s.x + w / 2 && y >= s.y - h && y < s.y + 4
      hit = p
    end
    @asks << (hit ? [:menu, hit.id] : [:list])   # nobody under the pointer: everyone online
  end
  ArmeniaNet.on("linkMenu") { |_m| @asks << [:list] }

  def self.map_free?
    return false unless $scene.is_a?(Scene_Map)
    return false if $game_temp.message_window_showing rescue false
    return false if (pbMapInterpreterRunning? rescue false)
    return false if $game_player.moving? || ($game_player.move_route_forcing rescue false)
    return false if ($game_temp.in_menu rescue false)
    true
  end

  # every frame on the map, after the game: open what's waiting
  def self.update_link
    return unless map_free?
    # the A button facing another player
    if Input.trigger?(Input::USE)
      d = $game_player.direction
      fx = $game_player.x + (d == 6 ? 1 : d == 4 ? -1 : 0)
      fy = $game_player.y + (d == 2 ? 1 : d == 8 ? -1 : 0)
      @peers.each_value do |p|
        next unless p.char && p.char.x == fx && p.char.y == fy
        @asks << [:menu, p.id]
        break
      end
    end
    ask = @asks.shift
    return unless ask
    case ask[0]
    when :invite then answer_invite(ask[1], ask[2])
    when :menu then player_menu(ask[1])
    when :list then online_list
    end
    Input.update
  end

  def self.answer_invite(id, name)
    if ArmeniaNet.frame - (@last_prompt || -9999) < 2 && @asks.any?
      return
    end
    if pbConfirmMessage(_INTL("{1} wants to team up! When you're near each other, you fight together in double battles. Team up?", name))
      to(@team, { "k" => "leave" }) if @team && @team != id
      set_team(id, name)
      to(id, { "k" => "accept" })
      toast("You and #{name} are a team!")
    else
      to(id, { "k" => "decline" })
    end
  end

  def self.player_menu(id)
    p = @peers[id.to_s]
    return unless p
    name = p.name.to_s
    cmds = []
    acts = []
    if teammate?(id)
      cmds << _INTL("LEAVE THE TEAM"); acts << :leave
    else
      cmds << _INTL("TEAM UP"); acts << :invite
    end
    cmds << _INTL("WAVE"); acts << :wave
    cmds << _INTL("CANCEL"); acts << :cancel
    c = pbMessage(_INTL("What will you do with {1}?", name), cmds, cmds.length)
    act(acts[c] || :cancel, id, name)
  end

  def self.online_list
    list = @peers.values.select { |p| p.name }
    if list.empty?
      pbMessage(_INTL("Nobody else is playing Infinite Fusion right now."))
      return
    end
    cmds = list.map do |p|
      where = p.map == $game_map.map_id ? _INTL("here") : (pbGetMapNameFromId(p.map) rescue "")
      (teammate?(p.id) ? "★ " : "") + "#{p.name} (#{where})"
    end
    cmds << _INTL("CANCEL")
    c = pbMessage(_INTL("LINK: who?"), cmds, cmds.length)
    p = list[c]
    return unless p
    acts = []
    names = []
    if teammate?(p.id)
      names << _INTL("JOIN"); acts << :join
      names << _INTL("LEAVE THE TEAM"); acts << :leave
    else
      names << _INTL("TEAM UP"); acts << :invite
    end
    names << _INTL("WAVE"); acts << :wave
    names << _INTL("CANCEL"); acts << :cancel
    c2 = pbMessage(_INTL("What will you do with {1}?", p.name), names, names.length)
    act(acts[c2] || :cancel, p.id, p.name)
  end

  def self.act(what, id, name)
    case what
    when :invite
      @invited[id.to_s] = ArmeniaNet.frame
      to(id, { "k" => "invite" })
      pbMessage(_INTL("You asked {1} to team up.", name))
    when :leave
      to(id, { "k" => "leave" })
      set_team(nil, nil)
      pbMessage(_INTL("You left the team."))
    when :wave
      to(id, { "k" => "wave" })
      $game_player.animation_id = 3 rescue nil
    when :join
      join(id)
    end
  end

  # go to the teammate (outside, on foot)
  def self.join(id)
    p = @peers[id.to_s]
    return pbMessage(_INTL("{1} isn't in the game right now.", name_of(id))) unless p && p.map && p.map > 0
    if p.map == $game_map.map_id && ($game_player.x - p.x).abs + ($game_player.y - p.y).abs < 3
      return pbMessage(_INTL("You're already together!"))
    end
    unless pbConfirmMessage(_INTL("Go to {1}?", p.name))
      return
    end
    pbFadeOutIn do
      $game_temp.player_new_map_id = p.map
      $game_temp.player_new_x = p.x
      $game_temp.player_new_y = p.y
      $game_temp.player_new_direction = p.dir.to_i > 0 ? p.dir : 2
      $scene.transfer_player
      $game_map.autoplay
      $game_map.refresh
    end
  end

  # a wave: a little heart over them on your screen
  def self.wave_over(p)
    at = @waves[p.id]
    return nil unless at && ArmeniaNet.frame - at < 90
    true
  end
end

class Scene_Map
  unless method_defined?(:armenia_link_update)
    alias_method :armenia_link_update, :update
    def update(*args)
      armenia_link_update(*args)
      begin
        ArmeniaCoop.update_link if $scene == self
      rescue StandardError => e
        echoln("[armenia] link: #{e.class} #{e.message}") rescue nil
      end
    end
  end
end
