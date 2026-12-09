package com.armeniabot.activities;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.Rect;
import android.graphics.RectF;
import android.graphics.Shader;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.text.TextUtils;

import androidx.core.content.pm.ShortcutInfoCompat;
import androidx.core.content.pm.ShortcutManagerCompat;
import androidx.core.graphics.drawable.IconCompat;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Consumer;

/**
 * Home screen shortcuts for each game (benpaq 2026-12-09: "create shortcuts for each game so you can just click that
 * instead of going through the launcher"). Two ways in:
 *   - the library's "Add to home screen" under a game's Play button (armeniaNative.addShortcut, shim.js): Android asks
 *     "Add to home screen?" and the shortcut goes where the person puts it;
 *   - long-press the app's own icon: every game ready here is in that list (dynamic shortcuts), and can be dragged out
 *     onto the home screen from there. This one needs nothing new on the bot.
 * A shortcut opens the app straight into its game (MainActivity EXTRA_OPEN, the same path as the Daily reminder's tap).
 * Icons: the game's cover art (the bot's covers/, which shim.js passes on from /api/state) on a blurred copy of itself,
 * kept in the app's files so they work offline; a game without art gets its name on the app's colours.
 */
final class Shortcuts {
  static final String ACTION = "com.armeniabot.activities.OPEN_GAME";
  static final String EXTRA_SHORTCUT = "shortcut";
  private static final String PREFIX = "game-";
  private static final int SIZE = 216;                     // adaptive icon canvas (108 dp at xxhdpi)
  private static final Handler UI = new Handler(Looper.getMainLooper());

  private Shortcuts() {}

  private static SharedPreferences prefs(Context c) { return c.getSharedPreferences("shortcuts", Context.MODE_PRIVATE); }

  static String idOf(String game) { return PREFIX + game; }

  /** What a shortcut starts: this app, straight into the game. */
  static Intent intent(Context c, String game) {
    return new Intent(ACTION, Uri.parse(BuildConfig.SERVER + "/#play=" + Uri.encode(game)), c, MainActivity.class)
        .putExtra(MainActivity.EXTRA_OPEN, game)
        .putExtra(EXTRA_SHORTCUT, true)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
  }

  // ---- icons
  private static File iconFile(Context c, String game) {
    File dir = new File(c.getFilesDir(), "shortcut-icons");
    //noinspection ResultOfMethodCallIgnored
    dir.mkdirs();
    return new File(dir, game.replaceAll("[^\\w-]", "_") + ".png");
  }

  /** Only pictures from the bot itself. */
  static boolean fromBot(String url) {
    if (url == null) return false;
    Uri u = Uri.parse(url);
    return BuildConfig.SERVER.equals(u.getScheme() + "://" + u.getHost()) && u.getPort() == -1;
  }

  private static Bitmap download(String url) {
    if (!fromBot(url)) return null;
    try {
      HttpURLConnection h = (HttpURLConnection) new URL(url).openConnection();
      h.setConnectTimeout(8000);
      h.setReadTimeout(15000);
      h.setRequestProperty("User-Agent", "armeniabot-activities-android");
      if (h.getResponseCode() != 200) return null;
      byte[] data;
      try (InputStream in = h.getInputStream()) {
        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        for (int n; (n = in.read(buf)) > 0; ) { out.write(buf, 0, n); if (out.size() > 12 << 20) return null; }
        data = out.toByteArray();
      }
      BitmapFactory.Options o = new BitmapFactory.Options();
      o.inJustDecodeBounds = true;
      BitmapFactory.decodeByteArray(data, 0, data.length, o);
      int sample = 1;
      while (Math.max(o.outWidth, o.outHeight) / (sample * 2) >= 512) sample *= 2;
      o = new BitmapFactory.Options();
      o.inSampleSize = sample;
      return BitmapFactory.decodeByteArray(data, 0, data.length, o);
    } catch (Exception e) {
      return null;
    }
  }

  /**
   * An adaptive icon (216 x 216, the launcher's mask keeps the middle): the picture, whole, in the middle (Android's safe
   * zone is the centre 2/3), on a blurred, darker copy of itself that fills the rest of the shape.
   */
  static Bitmap art(Bitmap src) {
    Bitmap out = Bitmap.createBitmap(SIZE, SIZE, Bitmap.Config.ARGB_8888);
    Canvas cv = new Canvas(out);
    cv.drawColor(0xFF101826);
    Paint smooth = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG);
    // the background: the picture cropped to a square, shrunk to a few pixels and blown back up (a cheap blur)
    int sw = src.getWidth(), sh = src.getHeight(), side = Math.min(sw, sh);
    Rect crop = new Rect((sw - side) / 2, (sh - side) / 2, (sw - side) / 2 + side, (sh - side) / 2 + side);
    Bitmap tiny = Bitmap.createBitmap(12, 12, Bitmap.Config.ARGB_8888);
    new Canvas(tiny).drawBitmap(src, crop, new Rect(0, 0, 12, 12), smooth);
    cv.drawBitmap(tiny, null, new Rect(0, 0, SIZE, SIZE), smooth);
    cv.drawColor(0x8C0B111C);
    // the picture itself, fitted inside the safe zone (a 2:3 cover is as tall as the zone allows)
    float zone = SIZE * 0.58f;
    float scale = Math.min(zone / sw, zone / sh);
    float w = sw * scale, h = sh * scale;
    RectF at = new RectF((SIZE - w) / 2, (SIZE - h) / 2, (SIZE + w) / 2, (SIZE + h) / 2);
    Paint shadow = new Paint(Paint.ANTI_ALIAS_FLAG);
    shadow.setColor(0x66000000);
    cv.drawRoundRect(new RectF(at.left + 2, at.top + 4, at.right + 2, at.bottom + 4), 8, 8, shadow);
    Bitmap pic = Bitmap.createBitmap(Math.max(1, Math.round(w)), Math.max(1, Math.round(h)), Bitmap.Config.ARGB_8888);
    Canvas pc = new Canvas(pic);
    Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
    pc.drawRoundRect(new RectF(0, 0, pic.getWidth(), pic.getHeight()), 8, 8, fill);
    Paint in = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG);
    in.setXfermode(new android.graphics.PorterDuffXfermode(android.graphics.PorterDuff.Mode.SRC_IN));
    pc.drawBitmap(src, null, new Rect(0, 0, pic.getWidth(), pic.getHeight()), in);
    cv.drawBitmap(pic, null, at, smooth);
    return out;
  }

  /**
   * A game with no picture: its name on its own colours from the library (look.accent: bg + color, kept when the library
   * asks for a shortcut), or white on the app's navy with the library's gold line.
   */
  static Bitmap lettered(String title, int[] look) {
    Bitmap out = Bitmap.createBitmap(SIZE, SIZE, Bitmap.Config.ARGB_8888);
    Canvas cv = new Canvas(out);
    int base = look != null ? look[0] : 0xFF101826, accent = look != null ? look[1] : 0xFFF2B53A;
    Paint bg = new Paint();
    bg.setShader(new LinearGradient(0, 0, 0, SIZE, mix(base, 0xFFFFFFFF, 0.10f), mix(base, 0xFF000000, 0.25f), Shader.TileMode.CLAMP));
    cv.drawRect(0, 0, SIZE, SIZE, bg);
    Paint gold = new Paint(Paint.ANTI_ALIAS_FLAG);
    gold.setColor(accent);
    Paint t = new Paint(Paint.ANTI_ALIAS_FLAG);
    t.setColor(look != null ? accent : Color.WHITE);
    t.setTypeface(Typeface.create(Typeface.DEFAULT, Typeface.BOLD));
    t.setTextAlign(Paint.Align.CENTER);
    // up to 3 lines of words, as big as fits in the safe zone
    String[] words = (TextUtils.isEmpty(title) ? "?" : title.trim()).split("\\s+");
    List<String> lines = new ArrayList<>();
    float zone = SIZE * 0.62f;
    float size = 44;
    for (; size >= 16; size -= 2) {
      t.setTextSize(size);
      lines.clear();
      StringBuilder line = new StringBuilder();
      boolean fits = true;
      for (String w : words) {
        String next = line.length() == 0 ? w : line + " " + w;
        if (t.measureText(next) <= zone) { line.setLength(0); line.append(next); continue; }
        if (line.length() > 0) lines.add(line.toString());
        line.setLength(0);
        line.append(w);
        if (t.measureText(w) > zone) fits = false;
      }
      if (line.length() > 0) lines.add(line.toString());
      if (fits && lines.size() <= 3 && lines.size() * size * 1.15f <= zone) break;
    }
    float lh = size * 1.15f, top = (SIZE - lines.size() * lh) / 2 - 6;
    for (int i = 0; i < lines.size(); i++) cv.drawText(lines.get(i), SIZE / 2f, top + (i + 0.82f) * lh, t);
    cv.drawRoundRect(new RectF(SIZE / 2f - 22, top + lines.size() * lh + 8, SIZE / 2f + 22, top + lines.size() * lh + 14), 3, 3, gold);
    return out;
  }

  private static int mix(int a, int b, float f) {
    return Color.argb(255, Math.round(Color.red(a) + (Color.red(b) - Color.red(a)) * f),
        Math.round(Color.green(a) + (Color.green(b) - Color.green(a)) * f), Math.round(Color.blue(a) + (Color.blue(b) - Color.blue(a)) * f));
  }

  private static final java.util.regex.Pattern HEX = java.util.regex.Pattern.compile("^#[0-9a-fA-F]{6}$");

  // (before the library has asked for a shortcut: the colours of the games the app starts with, launcher.js ACCENTS)
  private static final Map<String, String> LOOKS = Map.of(
      "daily", "#4a0f18|#ffd23f", "battles", "#1b2a5c|#9fc0ff", "drop", "#17140a|#ffd040");

  /** The game's colours, if the library gave them: { background, text }. */
  private static int[] look(Context c, String game) {
    String v = prefs(c).getString("look:" + game, LOOKS.get(game));
    if (v == null) return null;
    String[] p = v.split("\\|");
    if (p.length != 2 || !HEX.matcher(p[0]).matches() || !HEX.matcher(p[1]).matches()) return null;
    return new int[] { Color.parseColor(p[0]), Color.parseColor(p[1]) };
  }

  private static void save(Context c, String game, Bitmap b) {
    try (FileOutputStream out = new FileOutputStream(iconFile(c, game))) {
      b.compress(Bitmap.CompressFormat.PNG, 100, out);
    } catch (Exception ignored) { /* the lettered one next time */ }
  }

  /** The game's icon picture (216 x 216): its art if the app has it, else its name. */
  static Bitmap picture(Context c, String game, String title) {
    File f = iconFile(c, game);
    Bitmap b = f.exists() ? BitmapFactory.decodeFile(f.getPath()) : null;
    return b != null ? b : lettered(title, look(c, game));
  }

  private static IconCompat icon(Context c, String game, String title) {
    return IconCompat.createWithAdaptiveBitmap(picture(c, game, title));
  }

  // ---- the list
  /** id -> title of the games ready in the app, in the library's order. */
  static Map<String, String> games(Context c) {
    Map<String, String> out = new LinkedHashMap<>();
    JSONObject l = Games.list(c);
    for (Iterator<String> it = l.keys(); it.hasNext(); ) {
      String id = it.next();
      JSONObject g = l.optJSONObject(id);
      if (g != null) out.put(id, g.optString("title", id));
    }
    return out;
  }

  /** The name a game's shortcut was made with (the "Opening…" card uses it, even for a game the list no longer has). */
  static String title(Context c, String game) {
    String t = games(c).get(game);
    return t != null ? t : prefs(c).getString("title:" + game, game);
  }

  private static ShortcutInfoCompat info(Context c, String game, String title, int rank) {
    String label = TextUtils.isEmpty(title) ? game : title;
    if (!label.equals(prefs(c).getString("title:" + game, null))) prefs(c).edit().putString("title:" + game, label).apply();
    return new ShortcutInfoCompat.Builder(c, idOf(game))
        .setShortLabel(label.length() > 25 ? label.substring(0, 24) + "…" : label)
        .setLongLabel(label)
        .setIcon(icon(c, game, label))
        .setIntent(intent(c, game))
        .setRank(rank)
        .build();
  }

  /** The long-press list: every game ready here (as many as the launcher takes), and fresh icons on pinned ones. */
  static void sync(Context c) {
    try {
      Map<String, String> all = games(c);
      int max = Math.max(1, ShortcutManagerCompat.getMaxShortcutCountPerActivity(c));
      List<ShortcutInfoCompat> list = new ArrayList<>();
      int rank = 0;
      for (Map.Entry<String, String> e : all.entrySet()) {
        if (list.size() >= max) break;
        list.add(info(c, e.getKey(), e.getValue(), rank++));
      }
      ShortcutManagerCompat.setDynamicShortcuts(c, list);
      // the ones on the home screen get the newest picture too (their names stay as they were made)
      List<ShortcutInfoCompat> pinned = new ArrayList<>();
      for (ShortcutInfoCompat s : ShortcutManagerCompat.getShortcuts(c, ShortcutManagerCompat.FLAG_MATCH_PINNED)) {
        String game = s.getId().startsWith(PREFIX) ? s.getId().substring(PREFIX.length()) : null;
        if (game == null) continue;
        String title = all.containsKey(game) ? all.get(game) : String.valueOf(s.getShortLabel());
        pinned.add(info(c, game, title, 0));
      }
      if (!pinned.isEmpty()) ShortcutManagerCompat.updateShortcuts(c, pinned);
    } catch (Exception e) {
      android.util.Log.w("armeniabot", "shortcuts: " + e);
    }
  }

  /** shim.js: the bot's cover art (from /api/state), id -> picture URL. New or changed pictures are fetched once. */
  static void setCovers(Context c, JSONObject covers) {
    if (covers == null) return;
    Context app = c.getApplicationContext();
    new Thread(() -> {
      SharedPreferences p = prefs(app);
      boolean changed = false;
      for (Iterator<String> it = covers.keys(); it.hasNext(); ) {
        String game = it.next(), url = covers.optString(game, null);
        if (!fromBot(url) || url.equals(p.getString("cover:" + game, null)) && iconFile(app, game).exists()) continue;
        Bitmap b = download(url);
        if (b == null) continue;
        save(app, game, art(b));
        p.edit().putString("cover:" + game, url).apply();
        changed = true;
      }
      if (changed) UI.post(() -> sync(app));
    }).start();
  }

  /** (the emulator test: a picture handed to the app, as if it came from the bot) */
  static void setArt(Context c, String game, Bitmap b) {
    if (b == null || TextUtils.isEmpty(game) || !game.matches("[\\w-]{1,40}")) return;
    save(c, game, art(b));
    sync(c);
  }

  /**
   * The library's "Add to home screen": Android's own "Add to home screen?" box with the game's icon. done(null) when
   * that box is up (or the old launcher added it), done(why) when it can't be done.
   */
  static void pin(Activity a, String game, String title, String image, JSONObject colours, Consumer<String> done) {
    Context app = a.getApplicationContext();
    if (TextUtils.isEmpty(game) || !game.matches("[\\w-]{1,40}")) { done.accept("That game can't have a shortcut."); return; }
    if (!ShortcutManagerCompat.isRequestPinShortcutSupported(app)) {
      done.accept("Your home screen app doesn't let apps add shortcuts. Long-press this app's icon instead and drag the game out of its list.");
      return;
    }
    if (colours != null) {
      String bg = colours.optString("bg", ""), fg = colours.optString("color", "");
      if (HEX.matcher(bg).matches() && HEX.matcher(fg).matches()) prefs(app).edit().putString("look:" + game, bg + "|" + fg).apply();
    }
    new Thread(() -> {
      // the picture the library shows for it (its cover, or its logo), unless the bot's cover is already here
      boolean have = iconFile(app, game).exists() && prefs(app).getString("cover:" + game, null) != null;
      if (!have && fromBot(image)) {
        Bitmap b = download(image);
        if (b != null) save(app, game, art(b));
      }
      String name = TextUtils.isEmpty(title) ? games(app).getOrDefault(game, game) : title;
      UI.post(() -> {
        try {
          boolean asked = ShortcutManagerCompat.requestPinShortcut(a, info(app, game, name, 0), null);
          done.accept(asked ? null : "Android didn't add it. Try long-pressing this app's icon and dragging the game out instead.");
        } catch (Exception e) {
          done.accept("Android didn't add it: " + e.getMessage());
        }
      });
    }).start();
  }

  /** The library asks which games already have one on the home screen. */
  static List<String> pinned(Context c) {
    List<String> out = new ArrayList<>();
    try {
      for (ShortcutInfoCompat s : ShortcutManagerCompat.getShortcuts(c, ShortcutManagerCompat.FLAG_MATCH_PINNED)) {
        if (s.getId().startsWith(PREFIX) && s.isEnabled()) out.add(s.getId().substring(PREFIX.length()));
      }
    } catch (Exception ignored) { /* none */ }
    return out;
  }

  /** A shortcut was used: launchers put the most used first. */
  static void used(Context c, String game) {
    try { ShortcutManagerCompat.reportShortcutUsed(c, idOf(game)); } catch (Exception ignored) { /* fine */ }
  }
}
