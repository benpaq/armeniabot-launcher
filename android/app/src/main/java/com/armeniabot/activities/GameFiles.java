package com.armeniabot.activities;

import android.content.Context;
import android.net.Uri;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Pattern;

/**
 * A game's files kept on the phone (2026-12-09, PokéRogue's Android port): the WebView asks the app first for every
 * file under the game's folder on the bot (/rogue/), and the app answers from its own copy, so a game that loads
 * hundreds of pictures and sounds starts fast and spends the phone's data only once. The same rules as the PC app's
 * src/native/rogue.js:
 *   program  the page and what says which build it is: asked from the bot every time (the kept copy if it can't answer)
 *   forever  the build's own files, named by their contents (assets/index-DvSQtDDh.js): never asked again
 *   kept     the game's pictures, sounds, fonts and texts: kept, and checked with the bot once a week
 *   (null)   sign-in, saves, Poképile, co-op: always the bot's, never kept
 * At most CAP bytes are kept; past that the files used longest ago go (the next start gets them again).
 */
final class GameFiles {
  /** the games whose files are kept: their folder on the bot */
  static final String[] GAMES = { "rogue" };
  static final long CAP = 700L * 1024 * 1024, TRIM_TO = 500L * 1024 * 1024;
  private static final long WEEK = 7L * 24 * 3600 * 1000;
  private static final Pattern REL_OK = Pattern.compile("^[\\w ().,'&+!~-]+(/[\\w ().,'&+!~-]+)*$");
  private static final Pattern HASHED = Pattern.compile("^assets/[\\w.-]+-[\\w-]{8}\\.(js|css)$");
  private static final Pattern GAME_FILE = Pattern.compile("^(images|audio|fonts|battle-anims|locales)/.+");
  private static final Pattern ROOT_FILE = Pattern.compile("^[\\w-]+\\.(json|png|webmanifest)$");
  private static final Map<String, String> TYPES = new HashMap<>();
  static {
    TYPES.put("html", "text/html"); TYPES.put("js", "application/javascript"); TYPES.put("css", "text/css");
    TYPES.put("json", "application/json"); TYPES.put("png", "image/png"); TYPES.put("jpg", "image/jpeg");
    TYPES.put("svg", "image/svg+xml"); TYPES.put("mp3", "audio/mpeg"); TYPES.put("ogg", "audio/ogg");
    TYPES.put("wav", "audio/wav"); TYPES.put("m4a", "audio/mp4"); TYPES.put("ttf", "font/ttf");
    TYPES.put("woff2", "font/woff2"); TYPES.put("txt", "text/plain"); TYPES.put("webmanifest", "application/manifest+json");
  }

  private final String server;
  private final File root;
  private final ExecutorService background = Executors.newSingleThreadExecutor();
  private final Map<String, Object> locks = new ConcurrentHashMap<>();

  GameFiles(Context c, String server) {
    this.server = server;
    this.root = new File(c.getFilesDir(), "games");
    background.execute(this::trim);
  }

  /** How a file of a game's folder is kept (see above), or null when it isn't a file to keep. */
  static String rule(String rel) {
    if (rel.isEmpty() || rel.equals("index.html") || rel.equals("asset-manifest.json") || rel.equals("armenia.js") || rel.equals("armenia.css")) return "program";
    if (!REL_OK.matcher(rel).matches()) return null;
    for (String p : rel.split("/")) if (p.equals("..") || p.equals(".")) return null;
    if (HASHED.matcher(rel).matches()) return "forever";
    if (GAME_FILE.matcher(rel).matches()) return "kept";
    if (ROOT_FILE.matcher(rel).matches()) return "kept";
    return null;
  }

  /** WebViewClient.shouldInterceptRequest (a WebView thread, never the UI one): the kept copy, or null = the network's. */
  WebResourceResponse intercept(WebResourceRequest req) {
    try {
      if (!"GET".equalsIgnoreCase(req.getMethod())) return null;
      Uri u = req.getUrl();
      if (!server.equals(u.getScheme() + "://" + u.getHost() + (u.getPort() > 0 ? ":" + u.getPort() : ""))) return null;
      String path = u.getPath();
      if (path == null) return null;
      for (String game : GAMES) {
        String pre = "/" + game + "/";
        if (!path.startsWith(pre)) continue;
        String rel = path.substring(pre.length()).replaceAll("/{2,}", "/");
        String r = rule(rel);
        if (r == null) return null;
        return answer(game, rel, r);
      }
    } catch (Exception ignored) { /* the network's, as if the app weren't here */ }
    return null;
  }

  private File file(String game, String rel) { return new File(new File(root, game), rel.isEmpty() ? "index.html" : rel); }

  private WebResourceResponse answer(String game, String rel, String rule) throws Exception {
    File f = file(game, rel);
    if ("program".equals(rule)) {
      int got = download(game, rel, null);
      if (got >= 400 && got < 500 && !f.isFile()) return null;
      return f.isFile() ? kept(f, rel) : null;
    }
    if (f.isFile()) {
      File tag = new File(f.getPath() + ".etag");
      if ("kept".equals(rule) && System.currentTimeMillis() - tag.lastModified() > WEEK) {
        String etag = tag.isFile() ? read(tag) : null;
        background.execute(() -> { try { download(game, rel, etag); } catch (Exception ignored) { /* next week */ } });
      }
      return kept(f, rel);
    }
    int got = download(game, rel, null);
    return got == 200 && f.isFile() ? kept(f, rel) : null;
  }

  /** The bot's copy into the phone: 200 new, 304 same, another code, or -1 when the bot can't be reached. */
  private int download(String game, String rel, String etag) {
    Object lock = locks.computeIfAbsent(game + "/" + rel, k -> new Object());
    synchronized (lock) {
      HttpURLConnection h = null;
      try {
        StringBuilder p = new StringBuilder(server).append("/").append(game).append("/");
        String[] parts = rel.split("/", -1);
        for (int i = 0; i < parts.length; i++) { if (i > 0) p.append('/'); p.append(Uri.encode(parts[i])); }
        h = (HttpURLConnection) new URL(p.toString()).openConnection();
        h.setConnectTimeout(10000);
        h.setReadTimeout(30000);
        h.setUseCaches(false);
        h.setRequestProperty("User-Agent", "armeniabot-activities-android");
        if (etag != null && !etag.isEmpty()) h.setRequestProperty("If-None-Match", etag);
        int code = h.getResponseCode();
        File f = file(game, rel);
        File tag = new File(f.getPath() + ".etag");
        if (code == 304) { touch(tag); return 304; }
        if (code != 200) return code;
        File dir = f.getParentFile();
        if (dir != null && !dir.isDirectory() && !dir.mkdirs()) return -1;
        File part = new File(f.getPath() + "." + Long.toHexString(System.nanoTime()) + ".part");
        try (InputStream in = h.getInputStream(); OutputStream out = new FileOutputStream(part)) {
          byte[] buf = new byte[65536];
          for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
        } catch (Exception e) {
          part.delete();                // (cut off in the middle: these stayed on the phone for good)
          throw e;
        }
        if (!part.renameTo(f)) { part.delete(); return -1; }
        String e = h.getHeaderField("ETag");
        try (OutputStream out = new FileOutputStream(tag)) { out.write((e == null ? "" : e).getBytes(StandardCharsets.UTF_8)); }
        return 200;
      } catch (Exception err) {
        return -1;
      } finally {
        if (h != null) h.disconnect();
        locks.remove(game + "/" + rel);
      }
    }
  }

  private static WebResourceResponse kept(File f, String rel) throws Exception {
    f.setLastModified(System.currentTimeMillis());          // (used now: the last to go when the phone's copy is trimmed)
    String name = rel.isEmpty() ? "index.html" : rel;
    int dot = name.lastIndexOf('.');
    String type = TYPES.get(dot < 0 ? "" : name.substring(dot + 1).toLowerCase(Locale.ROOT));
    if (type == null) type = "application/octet-stream";
    boolean text = type.startsWith("text/") || type.endsWith("javascript") || type.endsWith("json");
    Map<String, String> headers = new HashMap<>();
    headers.put("Cache-Control", "no-cache");
    headers.put("X-Armenia-Kept", "1");
    return new WebResourceResponse(type, text ? "utf-8" : null, 200, "OK", headers, new FileInputStream(f));
  }

  private static String read(File f) {
    try (InputStream in = new FileInputStream(f)) { return Games.read(in).trim(); } catch (Exception e) { return null; }
  }

  private static void touch(File f) {
    try { if (!f.isFile()) new FileOutputStream(f).close(); f.setLastModified(System.currentTimeMillis()); } catch (Exception ignored) { /* fine */ }
  }

  /** Over CAP: the files used longest ago go until TRIM_TO is left. */
  private void trim() {
    List<File> all = new ArrayList<>();
    walk(root, all);
    // (halves of downloads an older app, or one that was closed, left behind)
    long old = System.currentTimeMillis() - 24L * 3600 * 1000;
    all.removeIf(f -> f.getName().endsWith(".part") && f.lastModified() < old && f.delete());
    long total = 0;
    for (File f : all) total += f.length();
    if (total <= CAP) return;
    Collections.sort(all, (a, b) -> Long.compare(a.lastModified(), b.lastModified()));
    for (File f : all) {
      if (total <= TRIM_TO) break;
      if (f.getName().endsWith(".etag")) continue;
      total -= f.length();
      f.delete();
      File tag = new File(f.getPath() + ".etag");
      total -= tag.length();
      tag.delete();
    }
  }

  private static void walk(File d, List<File> out) {
    File[] l = d.listFiles();
    if (l == null) return;
    for (File f : l) { if (f.isDirectory()) walk(f, out); else out.add(f); }
  }
}
