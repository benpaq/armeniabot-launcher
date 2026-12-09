# armeniabot: things only the PC app's native port needs (the real Windows game, Game.exe, started by the app with
# $armenia_native = true in its preload). In the browser this file does nothing: the page draws these itself.
#   - the page's messages over the game: {"t":"ntoast","text":...,"hold":true|false} (achievements, "Saved", a
#     friend joining, waiting for your co-op friend) as a bar at the top of the game
#   - LINK: the L key opens the LINK menu (everyone online), a right click on a friend opens theirs (as on the web)
#   - full screen: F11 (Alt+Enter is the engine's own), and a FULL SCREEN button top left while the mouse moves
if $armenia_native
  module ArmeniaNative
    @toasts = []
    @hold = nil
    @sprite = nil
    @pill = nil
    @pill_until = 0
    @last_mouse = nil
    @frame = 0

    def self.toast(text, hold = nil)
      text = text.to_s.strip[0, 120]
      if hold.nil?
        @toasts << [text, 210] unless text.empty?
        @toasts.shift while @toasts.length > 4
      else
        @hold = hold && !text.empty? ? text : nil
      end
      @shown = nil
    end

    def self.viewport
      if !@vp || @vp.disposed?
        @vp = Viewport.new(0, 0, Graphics.width, Graphics.height)
        @vp.z = 999_999
      end
      @vp
    end

    def self.bar(text)
      s = Sprite.new(viewport)
      w = [Graphics.width - 32, 120].max
      b = Bitmap.new(w, 30)
      b.fill_rect(0, 0, w, 30, Color.new(16, 12, 30, 220))
      b.fill_rect(0, 28, w, 2, Color.new(255, 138, 198, 255))
      b.font.size = 20 rescue nil
      b.font.color = Color.new(255, 255, 255)
      b.draw_text(8, 2, w - 16, 26, text, 1)
      s.bitmap = b
      s.x = (Graphics.width - w) / 2
      s.y = 8
      s
    end

    def self.tick
      @frame += 1
      now = @hold || (@toasts[0] && @toasts[0][0])
      if now != @shown
        if @sprite && !@sprite.disposed?
          @sprite.bitmap.dispose rescue nil
          @sprite.dispose
        end
        @sprite = now ? bar(now) : nil
        @shown = now
      end
      if !@hold && @toasts[0]
        @toasts[0][1] -= 1
        @toasts.shift if @toasts[0][1] <= 0
      end
      keys
    rescue StandardError => e
      echoln("[armenia] native: #{e.class} #{e.message}") rescue nil
    end

    def self.dispatch(msg)
      hs = ArmeniaNet.instance_variable_get(:@handlers) || {}
      (hs[msg["t"]] || []).each { |h| h.call(msg) rescue nil }
    end

    def self.typing?
      (Input.text_input rescue false) ? true : false
    end

    def self.fullscreen!
      Graphics.fullscreen = !Graphics.fullscreen rescue nil
    end

    def self.keys
      return if typing?
      fullscreen! if (Input.triggerex?(:F11) rescue false)
      dispatch({ "t" => "linkMenu" }) if (Input.triggerex?(:L) rescue false)
      mx = (Input.mouse_x rescue nil)
      my = (Input.mouse_y rescue nil)
      return unless mx && my
      inside = mx >= 0 && my >= 0 && mx < Graphics.width && my < Graphics.height
      if inside && [mx, my] != @last_mouse
        @pill_until = @frame + 110
      end
      @last_mouse = [mx, my]
      show = inside && @frame < @pill_until
      if show && (!@pill || @pill.disposed?)
        @pill = Sprite.new(viewport)
        b = Bitmap.new(112, 24)
        b.fill_rect(0, 0, 112, 24, Color.new(16, 12, 30, 200))
        b.font.size = 16 rescue nil
        b.font.color = Color.new(255, 216, 106)
        b.draw_text(0, 0, 112, 24, "FULL SCREEN", 1)
        @pill.bitmap = b
        @pill.x = 6
        @pill.y = 6
      elsif !show && @pill && !@pill.disposed?
        @pill.bitmap.dispose rescue nil
        @pill.dispose
        @pill = nil
      end
      if (Input.trigger?(Input::MOUSELEFT) rescue false)
        fullscreen! if @pill && mx < 118 && my < 30
      end
      if (Input.trigger?(Input::MOUSERIGHT) rescue false) && inside
        dispatch({ "t" => "rclick", "x" => mx, "y" => my })
      end
    end
  end

  ArmeniaNet.on("ntoast") { |m| ArmeniaNative.toast(m["text"], m.key?("hold") ? m["hold"] : nil) }

  module Graphics
    class << self
      unless method_defined?(:armenia_native_update)
        alias_method :armenia_native_update, :update
        def update(*args)
          armenia_native_update(*args)
          ArmeniaNative.tick
        end
      end
    end
  end
end
