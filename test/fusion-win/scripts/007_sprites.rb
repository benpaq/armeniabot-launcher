# armeniabot: newer custom sprites come from the bot (fusionsprites.js). The page already gets the newest sprite lists
# and sprite sheets in place of the game version's, so the game itself never downloads sprites or asks about
# a new spritepack.
[CustomSpriteExtracter, BaseSpriteExtracter].each do |k|
  k.class_eval do
    def should_update_spritesheet?(*_args)
      false
    end
  end
end

def check_for_spritepack_update(*_args)
  nil
end
