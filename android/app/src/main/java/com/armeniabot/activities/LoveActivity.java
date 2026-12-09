package com.armeniabot.activities;

import android.content.ComponentName;
import android.content.Intent;
import android.content.ServiceConnection;
import android.os.Bundle;
import android.os.IBinder;
import android.system.Os;
import android.util.Log;

import org.love2d.android.GameActivity;

/**
 * A native game in the Android app (2026-12-09, Procedural Crystal first): LÖVE 11.5 itself (love-android, built in
 * android.yml), running the game's own files that the app got from the bot (nat.GameFiles). It runs in a process of its
 * own (":love", AndroidManifest.xml) and a task of its own, like the PC app's game window: the library stays as it was
 * behind it, and a crash in the engine can't take the library down. NativeGames (the app's main process) does the
 * talking to the bot; the game reaches it over the local line (native/common/native/bridge.lua), whose port and key come
 * in this activity's intent and go to the game as environment variables, the way the PC app hands them over.
 */
public class LoveActivity extends GameActivity {
  static final String EXTRA_PORT = "bridgePort", EXTRA_KEY = "bridgeKey", EXTRA_IDENTITY = "identity", EXTRA_GAME = "game";
  private static final String TAG = "armeniabot-love";
  private boolean bound, refused;
  // (bound to the app's main process while the game runs: Android keeps that process up as long as the game is up)
  private final ServiceConnection keep = new ServiceConnection() {
    @Override public void onServiceConnected(ComponentName n, IBinder b) { }
    @Override public void onServiceDisconnected(ComponentName n) { }
  };

  @Override
  protected void onCreate(Bundle saved) {
    Intent i = getIntent();
    int port = i.getIntExtra(EXTRA_PORT, 0);
    String key = i.getStringExtra(EXTRA_KEY), identity = i.getStringExtra(EXTRA_IDENTITY);
    // (Android brought back a game it had ended in the background, or something else started this: the line it was
    // started with is gone, so it would play without the bot. Back to the library instead; PLAY starts it again.)
    refused = saved != null || port <= 0 || key == null || identity == null || i.getData() == null;
    if (!refused) {
      try {
        Os.setenv("ARMENIABOT_BRIDGE_PORT", String.valueOf(port), true);
        Os.setenv("ARMENIABOT_BRIDGE_KEY", key, true);
        Os.setenv("ARMENIABOT_CRYSTAL_IDENTITY", identity, true);
        Os.setenv("ARMENIABOT_GAME_IDENTITY", identity, true);
      } catch (Exception e) {
        Log.e(TAG, "setenv", e);
        refused = true;
      }
    }
    if (refused) {
      i.setData(null);
      super.onCreate(null);
      finish();
      return;
    }
    String game = String.valueOf(i.getData());
    super.onCreate(saved);
    bound = bindService(new Intent(this, NativeService.class), keep, BIND_AUTO_CREATE | BIND_IMPORTANT);
    Log.i(TAG, "game started: " + game);
  }

  /** The game's files are the app's own (no storage permission to ask for). */
  @Override
  public boolean hasExternalStoragePermission() { return true; }

  /** PLAYING in the library while the game runs: just to the front (LÖVE's own would start the game again). */
  @Override
  protected void onNewIntent(Intent intent) { }

  /** Back is the game's (LÖVE hears it as escape); leaving is START > LIBRARY or QUIT, or the phone's home. */
  @Override
  public void onBackPressed() { }

  @Override
  protected void onDestroy() {
    super.onDestroy();
    if (bound) { try { unbindService(keep); } catch (Exception ignored) { /* gone */ } }
    // (SDL and LÖVE start once per process: the next game gets a fresh one)
    Log.i(TAG, "game process ends");
    android.os.Process.killProcess(android.os.Process.myPid());
  }
}
