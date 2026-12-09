# armeniabot: the game <-> page bridge.
# The page (play.js / bridge.js) and the game talk through two little files in the save folder:
#   _net_out  the game appends one JSON message per line; the page takes the file after every frame
#   _net_in   the page writes messages for the game (one JSON per line) before a frame; the game reads and deletes it
# ArmeniaNet.on("type") { |msg| ... } handles a message; ArmeniaNet.send(hash) sends one.
module ArmeniaNet
  @handlers = {}
  @out = []
  @frame = 0
  @dir = nil

  def self.dir
    @dir ||= (System.data_directory rescue ".")
  end

  def self.on(type, &block)
    (@handlers[type.to_s] ||= []) << block
  end

  def self.send(msg)
    @out << msg
  end

  def self.frame
    @frame
  end

  def self.encode(obj)
    ArmeniaJSON.generate(obj)
  rescue StandardError
    nil
  end

  def self.tick
    @frame += 1
    begin
      inbox = self.dir + "/_net_in"
      if File.exist?(inbox)
        text = File.open(inbox, "rb") { |f| f.read }
        File.delete(inbox) rescue nil
        text.to_s.each_line do |line|
          line = line.strip
          next if line.empty?
          msg = (ArmeniaJSON.parse(line) rescue nil)
          next unless msg.is_a?(Hash)
          (@handlers[msg["t"].to_s] || []).each do |h|
            begin
              h.call(msg)
            rescue StandardError => e
              echoln("[armenia] #{msg["t"]}: #{e.class} #{e.message}") rescue nil
            end
          end
        end
      end
    rescue StandardError => e
      echoln("[armenia] inbox: #{e.message}") rescue nil
    end
    return if @out.empty?
    begin
      lines = @out.map { |m| encode(m) }.compact
      @out = []
      File.open(self.dir + "/_net_out", "ab") { |f| f.write(lines.join("\n") + "\n") } unless lines.empty?
    rescue StandardError => e
      echoln("[armenia] outbox: #{e.message}") rescue nil
    end
  end
end

module Graphics
  class << self
    unless method_defined?(:armenia_update_before)
      alias_method :armenia_update_before, :update
      def update(*args)
        armenia_update_before(*args)
        ArmeniaNet.tick
      end
    end
  end
end

# Typing (a name, a nickname): the page sends the characters typed while the game asks for text. The web engine has no
# text events of its own, so Input.gets hands out what the page sent.
module ArmeniaText
  @buf = +""
  def self.add(s); @buf << s.to_s[0, 64] if @buf.length < 256; end
  def self.take; t = @buf; @buf = +""; t; end
  def self.clear; @buf = +""; end
end
ArmeniaNet.on("text") { |m| ArmeniaText.add(m["s"]) }

module Input
  class << self
    unless method_defined?(:armenia_gets)
      alias_method :armenia_gets, :gets
      def gets
        t = ArmeniaText.take
        return t unless t.empty?
        (armenia_gets rescue "").to_s
      end
    end
    if method_defined?(:text_input=) && !method_defined?(:armenia_set_text_input)
      alias_method :armenia_set_text_input, :text_input=
      def text_input=(v)
        ArmeniaText.clear
        ArmeniaNet.send({ "t" => "textInput", "on" => v ? true : false })
        ArmeniaNet.tick
        armenia_set_text_input(v)
      end
    end
  end
end
