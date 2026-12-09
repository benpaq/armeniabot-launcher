package com.armeniabot.activities.nat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * A native game's files, straight from the bot: the Android side of the PC app's src/native/gamefiles.js, the same
 * rules. The web page's loader (game.js on the bot) lists the game's packages and their versions (engine.data,
 * media.data, game.data, each with the sha256 of its bytes, first 20 hex). Any package this phone doesn't have yet is
 * downloaded (streamed to a file, checked) and the packages are unpacked into a plain folder LÖVE runs. So the phone
 * always plays the very build the bot serves to Discord, the web and the PC; only the packages that changed are
 * downloaded again. The app's own native layer (conf.lua, web_env.lua, native/) goes on top, and the web build's
 * conf.lua stays beside it as conf_web.lua. Plain Java (no Android), so it is tested on a PC too.
 */
public final class GameFiles {
  /** The app's native layer for a game (native/common, then native/&lt;id&gt;), copied over the unpacked game. */
  public interface Layer {
    /** Changes when the layer's files change (the unpacked folder is made again). */
    String stamp() throws IOException;
    void copyTo(File dir) throws IOException;
  }

  public interface Progress { void at(String step, long done, long total); }

  /** What prepare() made: the folder with main.lua in it. */
  public static final class Prepared {
    public final File dir;
    Prepared(File dir) { this.dir = dir; }
  }

  static final class Pkg {
    String name, uuid;
    long size;
    boolean plain;
    final List<Object[]> files = new ArrayList<>();      // { String path, long start, long end }
  }

  private static final Pattern PKG_NAME = Pattern.compile("^[a-z0-9_-]{1,40}\\.data$");
  private static final Pattern UUID = Pattern.compile("^[0-9a-f]{20}$");

  private GameFiles() {}

  /** The PACKAGES list in game.js (or a plain love.js loader's one package). */
  static List<Pkg> parsePackages(String js) throws IOException {
    js = js == null ? "" : js;
    Matcher m = Pattern.compile("var PACKAGES = (\\[.*?\\]);\\n", Pattern.DOTALL).matcher(js);
    List<Pkg> list = new ArrayList<>();
    try {
      if (m.find()) {
        JSONArray a = new JSONArray(m.group(1));
        for (int i = 0; i < a.length(); i++) {
          JSONObject o = a.getJSONObject(i);
          Pkg p = new Pkg();
          p.name = o.optString("name");
          p.uuid = o.optString("uuid");
          p.size = o.optLong("size", -1);
          JSONArray fs = o.optJSONArray("files");
          if (fs == null) throw new IOException("The bot's game.js has a package this app doesn't understand.");
          for (int j = 0; j < fs.length(); j++) {
            JSONArray f = fs.optJSONArray(j);
            if (f == null || f.length() < 3) throw new IOException("Package " + p.name + " lists a file this app won't unpack.");
            p.files.add(new Object[] { f.optString(0), f.optLong(1, -1), f.optLong(2, -1) });
          }
          list.add(p);
        }
      } else {
        Matcher one = Pattern.compile("loadPackage\\((\\{\"(?:package_uuid|files)\".*?\\})\\);\\s*\\n", Pattern.DOTALL).matcher(js);
        if (!one.find()) throw new IOException("The bot's game.js has no package list.");
        JSONObject meta = new JSONObject(one.group(1));
        String uuid = meta.optString("package_uuid").toLowerCase();
        JSONArray fs = meta.optJSONArray("files");
        if (!uuid.matches("^[0-9a-f-]{36}$") || fs == null) throw new IOException("The bot's game.js has a package this app doesn't understand.");
        Pkg p = new Pkg();
        p.name = "game.data";
        p.uuid = uuid.replace("-", "").substring(0, 20);
        p.size = meta.optLong("remote_package_size", -1);
        p.plain = true;
        for (int j = 0; j < fs.length(); j++) {
          JSONObject f = fs.getJSONObject(j);
          p.files.add(new Object[] { f.optString("filename"), f.optLong("start", -1), f.optLong("end", -1) });
        }
        list.add(p);
      }
    } catch (org.json.JSONException e) {
      throw new IOException("The bot's game.js has a package list this app can't read.");
    }
    if (list.isEmpty()) throw new IOException("The bot's game.js lists no packages.");
    for (Pkg p : list) {
      if (!PKG_NAME.matcher(p.name).matches() || !UUID.matcher(p.uuid).matches() || p.size <= 0) {
        throw new IOException("The bot's game.js has a package this app doesn't understand.");
      }
      for (Object[] f : p.files) {
        long a = (Long) f[1], b = (Long) f[2];
        if (safeRel((String) f[0]) == null || a < 0 || b < a || b > p.size) {
          throw new IOException("Package " + p.name + " lists a file this app won't unpack.");
        }
      }
    }
    return list;
  }

  /** A path from a package, made safe: no .., no drive letters; null if it can't be. */
  static String safeRel(String name) {
    StringBuilder out = new StringBuilder();
    for (String part : String.valueOf(name).replace('\\', '/').split("/")) {
      if (part.isEmpty() || part.equals(".")) continue;
      if (part.equals("..") || part.matches(".*[:*?\"<>|\\x00].*")) return null;
      if (out.length() > 0) out.append('/');
      out.append(part);
    }
    return out.length() == 0 ? null : out.toString();
  }

  static String hex(byte[] b) {
    StringBuilder s = new StringBuilder();
    for (byte x : b) s.append(String.format("%02x", x & 0xff));
    return s.toString();
  }

  static String sha20(File f) throws IOException {
    try (InputStream in = new java.io.FileInputStream(f)) {
      MessageDigest md = MessageDigest.getInstance("SHA-256");
      byte[] buf = new byte[1 << 16];
      for (int n; (n = in.read(buf)) > 0; ) md.update(buf, 0, n);
      return hex(md.digest()).substring(0, 20);
    } catch (java.security.NoSuchAlgorithmException e) { throw new IOException(e); }
  }

  /**
   * Gets the game's files ready: base is the game's address on the bot ending in / (https://play.armeniabot.com/crystal/),
   * cacheDir where packages and the unpacked game live.
   */
  public static Prepared prepare(Http http, String base, File cacheDir, List<Layer> layers, Progress progress) throws IOException {
    progress.at("list", 0, 0);
    Http.Res r = http.get(base + "game.js", 30000, true);
    if (r.code != 200) throw new IOException("Couldn't get the game's file list from the bot (" + r.code + ").");
    List<Pkg> list = parsePackages(r.text());
    File pkgDir = new File(cacheDir, "packages");
    mkdirs(pkgDir);
    long total = 0;
    for (Pkg p : list) total += p.size;
    long done = 0;
    for (Pkg p : list) {
      File file = new File(pkgDir, p.name + "-" + p.uuid);
      boolean good = file.isFile() && file.length() == p.size && (p.plain || sha20(file).equals(p.uuid));
      if (!good) {
        // (?v= is the bot's own check of a package's bytes; a plain package's id is love.js's UUID: ?u=, past caches only)
        File part = new File(pkgDir, p.name + "-" + p.uuid + ".part");
        final long before = done, all = total;
        int code = http.download(base + p.name + "?" + (p.plain ? "u" : "v") + "=" + p.uuid, part,
            n -> progress.at("download", before + Math.min(n, p.size), all));
        if (code != 200) { part.delete(); throw new IOException("Couldn't download " + p.name + " from the bot (" + code + ")."); }
        if (part.length() != p.size || (!p.plain && !sha20(part).equals(p.uuid))) {
          part.delete();
          throw new IOException(p.name + " from the bot was damaged on the way. Try again.");
        }
        file.delete();
        if (!part.renameTo(file)) throw new IOException("Couldn't keep " + p.name + " on this phone (is it full?).");
      }
      done += p.size;
      progress.at("download", done, total);
    }
    // the unpacked game: one folder per set of package versions + native layer
    StringBuilder key = new StringBuilder();
    for (Pkg p : list) key.append(p.name).append(':').append(p.uuid).append('|');
    for (Layer l : layers) key.append(l.stamp()).append('|');
    String stamp;
    try { stamp = hex(MessageDigest.getInstance("SHA-256").digest(key.toString().getBytes(StandardCharsets.UTF_8))).substring(0, 16); }
    catch (java.security.NoSuchAlgorithmException e) { throw new IOException(e); }
    File runRoot = new File(cacheDir, "run");
    File runDir = new File(runRoot, stamp);
    if (!new File(runDir, ".ready").isFile()) {
      progress.at("unpack", total, total);
      File tmp = new File(runRoot, stamp + ".part");
      deleteTree(tmp);
      mkdirs(tmp);
      byte[] buf = new byte[1 << 16];
      for (Pkg p : list) {
        try (RandomAccessFile raf = new RandomAccessFile(new File(pkgDir, p.name + "-" + p.uuid), "r")) {
          for (Object[] f : p.files) {
            File out = new File(tmp, safeRel((String) f[0]));
            mkdirs(out.getParentFile());
            long a = (Long) f[1], left = (Long) f[2] - a;
            raf.seek(a);
            try (OutputStream o = new FileOutputStream(out)) {
              while (left > 0) {
                int n = raf.read(buf, 0, (int) Math.min(buf.length, left));
                if (n < 0) throw new IOException(p.name + " is shorter than it says.");
                o.write(buf, 0, n);
                left -= n;
              }
            }
          }
        }
      }
      // the web build's own start stays, as conf_web.lua; the native layer's goes in its place
      File conf = new File(tmp, "conf.lua");
      if (conf.isFile() && !conf.renameTo(new File(tmp, "conf_web.lua"))) throw new IOException("Couldn't set the game up.");
      for (Layer l : layers) l.copyTo(tmp);
      StringBuilder ready = new StringBuilder("{\"packages\":[");
      for (int i = 0; i < list.size(); i++) ready.append(i > 0 ? "," : "").append(JSONObject.quote(list.get(i).name + "?v=" + list.get(i).uuid));
      writeText(new File(tmp, ".ready"), ready.append("]}").toString());
      deleteTree(runDir);
      if (!tmp.renameTo(runDir)) throw new IOException("Couldn't set the game up.");
    }
    // older builds go (the folder in use, and the packages it came from, stay)
    Set<String> keep = new HashSet<>();
    for (Pkg p : list) keep.add(p.name + "-" + p.uuid);
    File[] old = pkgDir.listFiles();
    if (old != null) for (File f : old) if (!keep.contains(f.getName())) f.delete();
    File[] runs = runRoot.listFiles();
    if (runs != null) for (File d : runs) if (!d.getName().equals(stamp)) deleteTree(d);
    return new Prepared(runDir);
  }

  static void mkdirs(File d) throws IOException {
    if (!d.isDirectory() && !d.mkdirs() && !d.isDirectory()) throw new IOException("Couldn't make a folder for the game (is the phone full?).");
  }

  public static void deleteTree(File f) {
    if (f == null || !f.exists()) return;
    File[] kids = f.isDirectory() ? f.listFiles() : null;
    if (kids != null) for (File k : kids) deleteTree(k);
    f.delete();
  }

  public static void writeText(File f, String text) throws IOException {
    try (OutputStream o = new FileOutputStream(f)) { o.write(text.getBytes(StandardCharsets.UTF_8)); }
  }

  /** A native layer in a plain folder (the PC tests). */
  public static Layer dirLayer(File dir) {
    return new Layer() {
      @Override public String stamp() throws IOException {
        try {
          MessageDigest md = MessageDigest.getInstance("SHA-256");
          walk(dir, dir, md);
          return hex(md.digest()).substring(0, 12);
        } catch (java.security.NoSuchAlgorithmException e) { throw new IOException(e); }
      }
      private void walk(File root, File d, MessageDigest md) throws IOException {
        File[] kids = d.listFiles();
        if (kids == null) return;
        java.util.Arrays.sort(kids);
        for (File k : kids) {
          md.update(root.toURI().relativize(k.toURI()).getPath().getBytes(StandardCharsets.UTF_8));
          if (k.isDirectory()) walk(root, k, md);
          else md.update(java.nio.file.Files.readAllBytes(k.toPath()));
        }
      }
      @Override public void copyTo(File to) throws IOException { copy(dir, to); }
      private void copy(File from, File to) throws IOException {
        File[] kids = from.listFiles();
        if (kids == null) return;
        for (File k : kids) {
          File t = new File(to, k.getName());
          if (k.isDirectory()) { mkdirs(t); copy(k, t); }
          else java.nio.file.Files.copy(k.toPath(), t.toPath(), java.nio.file.StandardCopyOption.REPLACE_EXISTING);
        }
      }
    };
  }
}
