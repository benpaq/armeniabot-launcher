# armeniabot: Infinite Fusion in the browser. The page runs this as an engine preload script, before any of the
# game's own scripts.
# The web build of the engine has no HTTPLite (the game uses it to download sprites and settings): every request
# answers "no connection", so the game uses the files it already has.
begin
  require 'json'
rescue LoadError, StandardError
end

unless $armenia_native   # (the real engine (the PC app's native port) has its own HTTPLite)
module HTTPLite
  def self.get(url, *args)
    { :status => 0, :body => "" }
  end

  def self.post(url, *args)
    { :status => 0, :body => "" }
  end

  def self.post_body(url, *args)
    { :status => 0, :body => "" }
  end

  # The desktop HTTPLite has a real JSON reader (string keys). Don't hand this to ::JSON: the game swaps that for a
  # tiny one whose parse is Ruby eval, which turns {"id": ...} into symbol keys, so the outfit lists (clothes, hats,
  # hairstyles) came out with one nameless entry and the closet and shops had nothing in them.
  module JSON
    # The outfit code reads the same three files (about 390 KB) again on every lookup, so parsed files are kept.
    @cache = {}
    def self.parse(text)
      text = text.to_s
      return ArmeniaJSON.parse(text) if text.bytesize < 4096
      key = text.hash
      hit = @cache[key]
      return hit[1] if hit && hit[0] == text
      v = ArmeniaJSON.parse(text)
      @cache.shift if @cache.size >= 8
      @cache[key] = [text, v]
      v
    end

    def self.stringify(obj)
      ArmeniaJSON.generate(obj)
    end
  end
end
end

# Our own JSON. The game replaces ::JSON with a tiny one of its own (generate doesn't escape strings, parse is eval),
# so the bridge, co-op and Poképile use this instead: strict, never evaluates anything.
module ArmeniaJSON
  class ParseError < StandardError; end
  ESC = { '"' => '\\"', '\\' => '\\\\', "\n" => '\\n', "\r" => '\\r', "\t" => '\\t', "\b" => '\\b', "\f" => '\\f' }

  def self.generate(obj)
    out = +""
    write(obj, out)
    out
  end

  def self.write(o, out)
    case o
    when Hash
      out << "{"
      first = true
      o.each do |k, v|
        out << "," unless first
        first = false
        write_str(k.to_s, out)
        out << ":"
        write(v, out)
      end
      out << "}"
    when Array
      out << "["
      o.each_with_index { |v, i| out << "," if i > 0; write(v, out) }
      out << "]"
    when String then write_str(o, out)
    when Symbol then write_str(o.to_s, out)
    when Integer then out << o.to_s
    when Float then out << (o.finite? ? o.to_s : "null")
    when true then out << "true"
    when false then out << "false"
    when nil then out << "null"
    else write_str(o.to_s, out)
    end
  end

  def self.write_str(s, out)
    s = s.dup.force_encoding(Encoding::UTF_8)
    s = s.encode(Encoding::UTF_8, invalid: :replace, undef: :replace, replace: "?") unless s.valid_encoding?
    out << '"'
    out << s.gsub(/["\\\x00-\x1f]/) { |c| ESC[c] || format('\\u%04x', c.ord) }
    out << '"'
  end

  # Works on the bytes: indexing a UTF-8 string that has any non-ASCII text in it walks from the start every time,
  # which made a 186 KB file take 10 seconds. Strings come out as UTF-8.
  def self.parse(text)
    s = text.to_s.b
    pos = [s.start_with?("\xEF\xBB\xBF".b) ? 3 : 0]
    v = value(s, pos)
    skip(s, pos)
    raise ParseError, "trailing text" if pos[0] < s.length
    v
  end

  def self.skip(s, pos)
    pos[0] += 1 while pos[0] < s.length && " \t\r\n".include?(s[pos[0]])
  end

  def self.value(s, pos, depth = 0)
    raise ParseError, "too deep" if depth > 64
    skip(s, pos)
    c = s[pos[0]]
    case c
    when "{"
      pos[0] += 1
      h = {}
      skip(s, pos)
      if s[pos[0]] == "}" then pos[0] += 1; return h end
      loop do
        skip(s, pos)
        raise ParseError, "key" unless s[pos[0]] == '"'
        k = string(s, pos)
        skip(s, pos)
        raise ParseError, ":" unless s[pos[0]] == ":"
        pos[0] += 1
        h[k] = value(s, pos, depth + 1)
        skip(s, pos)
        if s[pos[0]] == "," then pos[0] += 1
        elsif s[pos[0]] == "}" then pos[0] += 1; return h
        else raise ParseError, "object"
        end
      end
    when "["
      pos[0] += 1
      a = []
      skip(s, pos)
      if s[pos[0]] == "]" then pos[0] += 1; return a end
      loop do
        a << value(s, pos, depth + 1)
        skip(s, pos)
        if s[pos[0]] == "," then pos[0] += 1
        elsif s[pos[0]] == "]" then pos[0] += 1; return a
        else raise ParseError, "array"
        end
      end
    when '"' then string(s, pos)
    when "t" then lit(s, pos, "true", true)
    when "f" then lit(s, pos, "false", false)
    when "n" then lit(s, pos, "null", nil)
    else
      m = /\G-?(?:0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?/.match(s, pos[0])
      raise ParseError, "value" unless m && m.begin(0) == pos[0] && !m[0].empty?
      pos[0] = m.end(0)
      (m[1] || m[2]) ? m[0].to_f : m[0].to_i
    end
  end

  def self.lit(s, pos, word, v)
    raise ParseError, word unless s[pos[0], word.length] == word
    pos[0] += word.length
    v
  end

  def self.string(s, pos)
    pos[0] += 1
    out = "".b
    loop do
      i = s.index(/["\\]/, pos[0])
      raise ParseError, "string" unless i
      out << s[pos[0]...i]
      pos[0] = i + 1
      return out.force_encoding(Encoding::UTF_8) if s[i] == '"'
      e = s[pos[0]]
      pos[0] += 1
      case e
      when "n" then out << "\n"
      when "t" then out << "\t"
      when "r" then out << "\r"
      when "b" then out << "\b"
      when "f" then out << "\f"
      when "u"
        cp = s[pos[0], 4].to_i(16)
        pos[0] += 4
        if cp >= 0xD800 && cp < 0xDC00 && s[pos[0], 2] == "\\u"
          lo = s[pos[0] + 2, 4].to_i(16)
          pos[0] += 6
          cp = 0x10000 + ((cp - 0xD800) << 10) + (lo - 0xDC00)
        end
        out << [cp].pack("U").b
      else out << e.to_s
      end
    end
  end
end

# Keyboard keys by name (Input.triggerex?(:RETURN) etc.). The web engine's Ruby binding only understands key names
# in RGSS3 games; Infinite Fusion runs as RGSS1, so every named key read as "not pressed" (Enter didn't confirm a
# name, Backspace didn't delete). The names are turned into the engine's key numbers (SDL scancodes) here.
unless $armenia_native   # (the real engine reads key names itself)
module Input
  ARMENIA_SCANCODES = {
    A: 4, B: 5, C: 6, D: 7, E: 8, F: 9, G: 10, H: 11, I: 12, J: 13, K: 14, L: 15, M: 16, N: 17, O: 18, P: 19, Q: 20,
    R: 21, S: 22, T: 23, U: 24, V: 25, W: 26, X: 27, Y: 28, Z: 29, NUMBER_1: 30, NUMBER_2: 31, NUMBER_3: 32,
    NUMBER_4: 33, NUMBER_5: 34, NUMBER_6: 35, NUMBER_7: 36, NUMBER_8: 37, NUMBER_9: 38, NUMBER_0: 39, RETURN: 40,
    ESCAPE: 41, BACKSPACE: 42, TAB: 43, SPACE: 44, MINUS: 45, EQUALS: 46, LEFTBRACKET: 47, RIGHTBRACKET: 48,
    BACKSLASH: 49, NONUSHASH: 50, SEMICOLON: 51, APOSTROPHE: 52, GRAVE: 53, COMMA: 54, PERIOD: 55, SLASH: 56,
    CAPSLOCK: 57, F1: 58, F2: 59, F3: 60, F4: 61, F5: 62, F6: 63, F7: 64, F8: 65, F9: 66, F10: 67, F11: 68, F12: 69,
    PRINTSCREEN: 70, SCROLLLOCK: 71, PAUSE: 72, INSERT: 73, HOME: 74, PAGEUP: 75, DELETE: 76, END: 77, PAGEDOWN: 78,
    RIGHT: 79, LEFT: 80, DOWN: 81, UP: 82, NUMLOCKCLEAR: 83, KP_DIVIDE: 84, KP_MULTIPLY: 85, KP_MINUS: 86,
    KP_PLUS: 87, KP_ENTER: 88, KP_1: 89, KP_2: 90, KP_3: 91, KP_4: 92, KP_5: 93, KP_6: 94, KP_7: 95, KP_8: 96,
    KP_9: 97, KP_0: 98, KP_PERIOD: 99, NONUSBACKSLASH: 100, APPLICATION: 101, POWER: 102, KP_EQUALS: 103, F13: 104,
    F14: 105, F15: 106, F16: 107, F17: 108, F18: 109, F19: 110, F20: 111, F21: 112, F22: 113, F23: 114, F24: 115,
    EXECUTE: 116, HELP: 117, MENU: 118, SELECT: 119, STOP: 120, AGAIN: 121, UNDO: 122, CUT: 123, COPY: 124,
    PASTE: 125, FIND: 126, MUTE: 127, VOLUMEUP: 128, VOLUMEDOWN: 129, LOCKINGCAPSLOCK: 130, LOCKINGNUMLOCK: 131,
    LOCKINGSCROLLLOCK: 132, KP_COMMA: 133, KP_EQUALSAS400: 134, INTERNATIONAL1: 135, INTERNATIONAL2: 136,
    INTERNATIONAL3: 137, INTERNATIONAL4: 138, INTERNATIONAL5: 139, INTERNATIONAL6: 140, INTERNATIONAL7: 141,
    INTERNATIONAL8: 142, INTERNATIONAL9: 143, LANG1: 144, LANG2: 145, LANG3: 146, LANG4: 147, LANG5: 148, LANG6: 149,
    LANG7: 150, LANG8: 151, LANG9: 152, ALTERASE: 153, SYSREQ: 154, CANCEL: 155, CLEAR: 156, PRIOR: 157,
    RETURN2: 158, SEPARATOR: 159, OUT: 160, OPER: 161, CLEARAGAIN: 162, CRSEL: 163, EXSEL: 164, KP_00: 176,
    KP_000: 177, THOUSANDSSEPARATOR: 178, DECIMALSEPARATOR: 179, CURRENCYUNIT: 180, CURRENCYSUBUNIT: 181,
    KP_LEFTPAREN: 182, KP_RIGHTPAREN: 183, KP_LEFTBRACE: 184, KP_RIGHTBRACE: 185, KP_TAB: 186, KP_BACKSPACE: 187,
    KP_A: 188, KP_B: 189, KP_C: 190, KP_D: 191, KP_E: 192, KP_F: 193, KP_XOR: 194, KP_POWER: 195, KP_PERCENT: 196,
    KP_LESS: 197, KP_GREATER: 198, KP_AMPERSAND: 199, KP_DBLAMPERSAND: 200, KP_VERTICALBAR: 201,
    KP_DBLVERTICALBAR: 202, KP_COLON: 203, KP_HASH: 204, KP_SPACE: 205, KP_AT: 206, KP_EXCLAM: 207, KP_MEMSTORE: 208,
    KP_MEMRECALL: 209, KP_MEMCLEAR: 210, KP_MEMADD: 211, KP_MEMSUBTRACT: 212, KP_MEMMULTIPLY: 213, KP_MEMDIVIDE: 214,
    KP_PLUSMINUS: 215, KP_CLEAR: 216, KP_CLEARENTRY: 217, KP_BINARY: 218, KP_OCTAL: 219, KP_DECIMAL: 220,
    KP_HEXADECIMAL: 221, LCTRL: 224, LSHIFT: 225, LALT: 226, LGUI: 227, RCTRL: 228, RSHIFT: 229, RALT: 230,
    RGUI: 231, MODE: 257, AUDIONEXT: 258, AUDIOPREV: 259, AUDIOSTOP: 260, AUDIOPLAY: 261, AUDIOMUTE: 262,
    MEDIASELECT: 263, WWW: 264, MAIL: 265, CALCULATOR: 266, COMPUTER: 267, AC_SEARCH: 268, AC_HOME: 269,
    AC_BACK: 270, AC_FORWARD: 271, AC_STOP: 272, AC_REFRESH: 273, AC_BOOKMARKS: 274, BRIGHTNESSDOWN: 275,
    BRIGHTNESSUP: 276, DISPLAYSWITCH: 277, KBDILLUMTOGGLE: 278, KBDILLUMDOWN: 279, KBDILLUMUP: 280, EJECT: 281,
    SLEEP: 282
  }.freeze
  class << self
    %i[triggerex? pressex? repeatex? releaseex? repeatcount timeex?].each do |m|
      next unless method_defined?(m)
      old = :"armenia_{m.to_s.delete('?')}_named"
      next if method_defined?(old)
      alias_method old, m
      define_method(m) do |code, *rest|
        code = ARMENIA_SCANCODES[code] || 0 if code.is_a?(Symbol)
        send(old, code, *rest)
      end
    end
  end
end
end

# The game is written for Ruby 3.1 (its Windows engine); the web engine runs Ruby 3.3, which dropped these.
unless $armenia_native   # (the real engine is the Ruby 3.1 the game is made for)
File.define_singleton_method(:exists?) { |f| File.exist?(f) } unless File.respond_to?(:exists?)
Dir.define_singleton_method(:exists?) { |f| Dir.exist?(f) } unless Dir.respond_to?(:exists?)
class Object
  def taint; self; end unless method_defined?(:taint)
  def untaint; self; end unless method_defined?(:untaint)
  def tainted?; false; end unless method_defined?(:tainted?)
  def trust; self; end unless method_defined?(:trust)
  def untrust; self; end unless method_defined?(:untrust)
  def untrusted?; false; end unless method_defined?(:untrusted?)
  def =~(_other); nil; end unless method_defined?(:=~)
end
# The engine swaps Kernel#caller for one that takes no arguments; the game calls caller(1..1) and caller(n).
if Kernel.respond_to?(:_mkxp_kernel_caller_alias)
  module Kernel
    def caller(start = 1, length = nil)
      full = Kernel._mkxp_kernel_caller_alias(0) || []   # [this method, the method that asked, ...]
      list = if start.is_a?(Range)
               b = start.begin.to_i + 1
               e = start.end.nil? ? -1 : start.end.to_i + 1
               full[b..e]
             elsif length
               full[start.to_i + 1, length.to_i]
             else
               full[(start.to_i + 1)..-1]
             end
      list || []
    end
    module_function :caller
    public :caller
  end
end
end
$stderr.puts("[armenia] web preload ready") rescue nil
