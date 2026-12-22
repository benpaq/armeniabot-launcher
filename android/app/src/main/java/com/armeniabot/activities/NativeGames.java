package com.armeniabot.activities;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.res.AssetManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.webkit.WebSettings;

import com.armeniabot.activities.nat.CrystalHost;
import com.armeniabot.activities.nat.GameFiles;
import com.armeniabot.activities.nat.Http;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.lang.ref.WeakReference;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.List;
import java.util.function.Consumer;

/**
 * The native ports in the Android app (2026-12-09): games that run on LÖVE itself (LoveActivity) instead of their web
 * page in the app's WebView. Procedural Crystal so far. This is the PC app's src/native/host.js for Android: the
 * library page asks for a start (window.armeniaNative.game, shim.js) and hears what happens (state, ach, status, pile,
 * library, close, ended, crash). The game's helper itself (the bot, the save, the co-op link) is nat.CrystalHost, plain
 * Java shared in spirit with the PC's crystal.js. The engine is in the app (app/libs/love.aar, android/ci/love.sh) and
 * the native layer too (assets/native, copied from the repo's native/ at build time); the game's files come from the
 * bot every start, and never a ROM.
 */
final class NativeGames {
  private static final String TAG = "armeniabot-native";
  private static NativeGames me;

  static synchronized NativeGames get(Context c) {
    if (me == null) me = new NativeGames(c.getApplicationContext());
    return me;
  }

  private final Context app;
  private final Handler ui = new Handler(Looper.getMainLooper());
  private final CrystalHost crystal;
  private Consumer<JSONObject> listener;
  private WeakReference<Activity> library = new WeakReference<>(null);
  private boolean gameShown;
  private Runnable again;            // the start of the running game, once more (startAgain)
  private long startedAt;

  private NativeGames(Context c) {
    app = c;
    String ua;
    try { ua = WebSettings.getDefaultUserAgent(c); } catch (Exception e) { ua = "Android"; }
    Http http = new Http(ua + " armeniabotActivities/" + BuildConfig.APP_BUILD);
    List<GameFiles.Layer> layers = Arrays.asList(assetLayer("native/common"), assetLayer("native/crystal"));
    crystal = new CrystalHost(MainActivity.SERVER, http, new File(c.getFilesDir(), "native/crystal"), layers, true, new CrystalHost.Env() {
      @Override public void emit(JSONObject ev) { ui.post(() -> onEvent(ev)); }
      @Override public void startGame(File dir, int port, String key, String identity) {
        // LÖVE makes only the last folder of <storage>/save/<identity>: the save folders must be there first
        for (File root : saveRoots()) if (root != null) new File(root, identity).mkdirs();
        ui.post(() -> start(dir, port, key, identity, "crystal"));
      }
      @Override public void pick(String kind, Consumer<CrystalHost.Picked> done) { ui.post(() -> PickActivity.start(app, done)); }
      @Override public byte[] toRgba24(byte[] picture) { return rgba24(picture); }
      // (the game's own conf keeps saves on the phone's app storage outside: t.externalstorage on Android; inside too, to be safe)
      @Override public List<File> saveRoots() {
        File ext = app.getExternalFilesDir(null);
        return Arrays.asList(new File(app.getFilesDir(), "save"), ext == null ? null : new File(ext, "save"));
      }
      @Override public void log(String line) { Log.i(TAG, line); }
    });
  }

  /** The library page (MainActivity) listens; one at a time. */
  void attach(Activity a, Consumer<JSONObject> l) { library = new WeakReference<>(a); listener = l; }

  static boolean hasPort(String id) { return "crystal".equals(id); }
  boolean has(String id) { return hasPort(id); }

  // ---- what the library page asks (shim.js: game.launch / running / front / write / toast / log)
  Object call(String what, String id, org.json.JSONArray args) {
    if (!has(id)) return what.equals("launch") ? err("This game has no native port in this app.") : null;
    try {
      switch (what) {
        case "launch": {
          JSONObject o = args.optJSONObject(2);
          return crystal.launch(o == null ? "" : o.optString("ticket"), o == null ? "" : o.optString("channel"));
        }
        case "running": return crystal.running();
        case "front": front(); return null;
        case "write": crystal.write(args.optString(2), args.optString(3)); return null;
        case "toast": crystal.toast(args.optString(2), args.optString(3), args.optString(4)); return null;
        case "log": return crystal.logFile().getPath();
        default: return null;
      }
    } catch (Exception e) {
      return err(e.getMessage() == null ? String.valueOf(e) : e.getMessage());
    }
  }

  private static JSONObject err(String m) {
    try { return new JSONObject().put("error", m); } catch (Exception e) { return null; }
  }

  void gameGone(String why) { gameShown = false; crystal.gameGone(why); }

  // ---- the game's window (LoveActivity, its own task)
  private void start(File dir, int port, String key, String identity, String game) {
    Intent i = new Intent(app, LoveActivity.class)
        .setData(Uri.fromFile(new File(dir, "main.lua")))
        .putExtra(LoveActivity.EXTRA_PORT, port)
        .putExtra(LoveActivity.EXTRA_KEY, key)
        .putExtra(LoveActivity.EXTRA_IDENTITY, identity)
        .putExtra(LoveActivity.EXTRA_GAME, game)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
    Activity a = library.get();
    again = () -> start(dir, port, key, identity, game);
    startedAt = System.currentTimeMillis();
    try {
      (a != null && !a.isFinishing() ? a : app).startActivity(i);
      gameShown = true;
    } catch (Exception e) {
      Log.e(TAG, "start", e);
      crystal.gameGone("couldn't start: " + e.getMessage());
    }
  }

  /**
   * The game was got ready, but its window never came: Android doesn't let an app open one while you're in another app
   * (the phone's home, during the first download), and doesn't say so. The library said PLAYING with nothing to go to
   * until the app was closed. So: when you're back in the library, or press PLAYING, it's started again.
   */
  boolean startAgain() {
    if (!crystal.running() || !gameShown || again == null || crystal.heardFrom() || System.currentTimeMillis() - startedAt < 4000) return false;
    again.run();
    return true;
  }

  /** PLAYING in the library, or Poképile closed: the game's window comes forward. */
  void front() {
    if (!crystal.running() || !gameShown) return;
    if (startAgain()) return;
    crystal.front();
    try {
      app.startActivity(new Intent(app, LoveActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT));
    } catch (Exception ignored) { /* fine */ }
  }

  /** The library comes forward (START > LIBRARY, Poképile from the in-game PC, the game ending). */
  private void showLibrary() {
    try {
      app.startActivity(new Intent(app, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT));
    } catch (Exception ignored) { /* fine */ }
  }

  private void onEvent(JSONObject ev) {
    String type = ev.optString("type");
    if (type.equals("library") || type.equals("close") || type.equals("crash") || (type.equals("pile") && "open".equals(ev.optString("what")))) showLibrary();
    if (type.equals("ended")) { gameShown = false; showLibrary(); }
    if (listener != null) listener.accept(ev);
  }

  // ---- a friend's Discord picture as 24 x 24 RGBA (the game's /tmp/coop_av<id>)
  static byte[] rgba24(byte[] picture) {
    try {
      Bitmap b = BitmapFactory.decodeByteArray(picture, 0, picture.length);
      if (b == null) return null;
      Bitmap s = Bitmap.createScaledBitmap(b, 24, 24, true);
      int[] px = new int[24 * 24];
      s.getPixels(px, 0, 24, 0, 0, 24, 24);
      byte[] out = new byte[px.length * 4];
      for (int i = 0; i < px.length; i++) {
        int c = px[i];
        out[i * 4] = (byte) (c >> 16); out[i * 4 + 1] = (byte) (c >> 8); out[i * 4 + 2] = (byte) c; out[i * 4 + 3] = (byte) (c >>> 24);
      }
      return out;
    } catch (Exception e) { return null; }
  }

  // ---- the native layer, inside the app (assets/native/common, assets/native/<game>)
  private GameFiles.Layer assetLayer(String root) {
    AssetManager am = app.getAssets();
    return new GameFiles.Layer() {
      @Override public String stamp() throws IOException {
        try {
          MessageDigest md = MessageDigest.getInstance("SHA-256");
          walk(root, "", (rel, in) -> {
            md.update(rel.getBytes(java.nio.charset.StandardCharsets.UTF_8));
            byte[] buf = new byte[1 << 15];
            for (int n; (n = in.read(buf)) > 0; ) md.update(buf, 0, n);
          });
          StringBuilder s = new StringBuilder();
          for (byte x : md.digest()) s.append(String.format("%02x", x & 0xff));
          return s.substring(0, 12);
        } catch (java.security.NoSuchAlgorithmException e) { throw new IOException(e); }
      }
      @Override public void copyTo(File dir) throws IOException {
        walk(root, "", (rel, in) -> {
          File out = new File(dir, rel);
          File parent = out.getParentFile();
          if (parent != null && !parent.isDirectory() && !parent.mkdirs()) throw new IOException("Couldn't set the game up.");
          try (OutputStream o = new FileOutputStream(out)) {
            byte[] buf = new byte[1 << 15];
            for (int n; (n = in.read(buf)) > 0; ) o.write(buf, 0, n);
          }
        });
      }
      private void walk(String base, String rel, FileFn fn) throws IOException {
        String path = rel.isEmpty() ? base : base + "/" + rel;
        String[] kids = am.list(path);
        if (kids == null || kids.length == 0) {
          try (InputStream in = am.open(path)) { fn.file(rel, in); }
          return;
        }
        Arrays.sort(kids);
        for (String k : kids) walk(base, rel.isEmpty() ? k : rel + "/" + k, fn);
      }
    };
  }

  private interface FileFn { void file(String rel, InputStream in) throws IOException; }
}
