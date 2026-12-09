package com.armeniabot.activities;

import android.app.Service;
import android.content.Intent;
import android.os.Binder;
import android.os.IBinder;

/**
 * Held by a running native game (LoveActivity, in its own process): while it is bound, Android treats the app's main
 * process (where NativeGames talks to the bot for the game) as important as the game itself. When the game's process
 * goes, for any reason, the binding goes too: that's how the app knows the game ended.
 */
public class NativeService extends Service {
  private final Binder binder = new Binder();

  @Override public IBinder onBind(Intent intent) { return binder; }

  @Override
  public boolean onUnbind(Intent intent) {
    NativeGames.get(this).gameGone("the game closed");
    stopSelf();
    return false;
  }
}
