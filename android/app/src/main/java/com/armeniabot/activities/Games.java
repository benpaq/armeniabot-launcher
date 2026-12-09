package com.armeniabot.activities;

import android.content.Context;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;

/**
 * The games ready in the Android app: assets/ported.json, and the live list android.json on the releases repo's main
 * branch (kept from the last start, so it works offline too). Every game here plays straight from the bot.
 */
final class Games {
  static final String LIVE = "https://raw.githubusercontent.com/" + BuildConfig.RELEASES_REPO + "/main/android.json";

  private Games() {}

  static String read(InputStream in) throws Exception {
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    byte[] buf = new byte[8192];
    for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
    return out.toString(StandardCharsets.UTF_8.name());
  }

  /**
   * The built-in list with the live one on top (2026-12-09: the live list used to replace the built-in one, so a game
   * a new build made ready stayed "Not available yet" until android.json listed it too). A live entry with
   * "off": true takes a game out again.
   */
  private static JSONObject list(Context c) {
    JSONObject out;
    try (InputStream in = c.getAssets().open("ported.json")) {
      out = new JSONObject(read(in)).getJSONObject("games");
    } catch (Exception e) {
      out = new JSONObject();
    }
    String cached = c.getSharedPreferences("games", Context.MODE_PRIVATE).getString("live", null);
    if (cached != null) {
      try {
        JSONObject live = new JSONObject(cached).getJSONObject("games");
        for (Iterator<String> it = live.keys(); it.hasNext(); ) {
          String id = it.next();
          JSONObject g = live.optJSONObject(id);
          if (g == null) continue;
          if (g.optBoolean("off")) out.remove(id); else out.put(id, g);
        }
      } catch (Exception ignored) { /* the built-in list */ }
    }
    return out;
  }

  /** id -> { ported, builtin, installed, online, rom, native }: what the library's armeniaNative.state(id) gives. */
  static JSONObject states(Context c) {
    JSONObject out = new JSONObject();
    JSONObject l = list(c);
    for (Iterator<String> it = l.keys(); it.hasNext(); ) {
      String id = it.next();
      JSONObject g = l.optJSONObject(id);
      if (g == null) continue;
      try {
        JSONObject s = new JSONObject();
        s.put("ported", true).put("builtin", true).put("installed", true).put("online", true);
        if (g.optBoolean("rom")) s.put("rom", true);
        // a native port (LÖVE in the app, NativeGames) when the list says so and this build has one; the live list can
        // turn it off ("native": false) and the game's web page plays instead
        if (g.optBoolean("native") && NativeGames.hasPort(id)) s.put("native", true);
        out.put(id, s);
      } catch (Exception ignored) { /* skip it */ }
    }
    return out;
  }

  /** Fetches the live list; done(true) when it changed. */
  static void refresh(Context c, java.util.function.Consumer<Boolean> done) {
    new Thread(() -> {
      boolean changed = false;
      try {
        HttpURLConnection h = (HttpURLConnection) new URL(LIVE + "?t=" + (System.currentTimeMillis() / 60000)).openConnection();
        h.setConnectTimeout(8000);
        h.setReadTimeout(8000);
        h.setRequestProperty("User-Agent", "armeniabot-activities-android");
        if (h.getResponseCode() == 200) {
          String body;
          try (InputStream in = h.getInputStream()) { body = read(in); }
          new JSONObject(body).getJSONObject("games");      // (a broken list is ignored)
          String old = c.getSharedPreferences("games", Context.MODE_PRIVATE).getString("live", null);
          if (!body.equals(old)) {
            c.getSharedPreferences("games", Context.MODE_PRIVATE).edit().putString("live", body).apply();
            changed = true;
          }
        }
      } catch (Exception ignored) { /* offline: the last list */ }
      done.accept(changed);
    }).start();
  }
}
