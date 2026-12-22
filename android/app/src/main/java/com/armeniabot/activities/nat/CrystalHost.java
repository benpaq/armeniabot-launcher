package com.armeniabot.activities.nat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;

/**
 * Procedural Crystal as a native Android game (2026-12-09; benpaq: Android ports for Procedural Crystal and five
 * others). The same Lua game as on the web and the PC (gen1recomp on LÖVE): the browser runs it with love.js, the PC
 * app with LÖVE 11.5 for Windows, this app with LÖVE 11.5 for Android, no browser. Its files come from the bot every
 * start (GameFiles), so all of them play the same build.
 *
 * This is the PC app's src/native/crystal.js in Java, the same addresses and the same rules, talking to the game over
 * the same local line (Line, bridge.lua):
 *   - before the start: the explored world's list, your save from the bot (200 = it, 204 = none yet; anything else is
 *     asked again for up to 70 s, then this phone's own save plays and nothing goes up: "blind", build 168's rule that a
 *     bad connection can never delete or overwrite the save on the bot), the server's settings
 *   - while playing: the co-op link (one WebSocket, ws?t=, the POSTs to coop?t= while it is down), your save up to the
 *     bot whenever the game changes it, everyone's Discord pictures, newer Pokémon's cries, the settings every minute,
 *     the link's numbers for the game's log, a crash report to the bot's crystal-mech.log
 *   - for the library: achievements, the player card, Poképile from the in-game PC, START &gt; LIBRARY, START &gt; QUIT
 *   - the ROM: Android's file picker (a clean Pokémon Crystal .gbc, or a .zip with one); the game keeps it after that
 * Everything runs on one thread (loop), like the page's JavaScript did; network calls on others hand back to it.
 */
public final class CrystalHost {
  /** What only the app can do. */
  public interface Env {
    /** To the library page: { type: state|ach|status|pile|library|close|ended|crash, game: "crystal", ... } */
    void emit(JSONObject ev);
    /** Starts LÖVE on dir (its main.lua) with the line's port and key and the save folder's name. */
    void startGame(File dir, int port, String key, String identity) throws Exception;
    /** Android's file picker; done(null) when nothing was picked. */
    void pick(String kind, Consumer<Picked> done);
    /** A picture as 24 x 24 RGBA (2304 bytes), or null. */
    byte[] toRgba24(byte[] picture);
    /** Where LÖVE may keep saves (files/save inside or outside the phone's app storage: the cries the game asks for go there). */
    List<File> saveRoots();
    void log(String line);
  }

  public static final class Picked {
    public final String name;
    public final byte[] data;
    public Picked(String name, byte[] data) { this.name = name; this.data = data; }
  }

  // the clean Crystal dumps the game takes (src/core/GameVersion.lua: 1.0 and 1.1)
  static final Set<String> CRYSTAL_SHA1 = new HashSet<>(Arrays.asList("f4cd194bdee0d04ca4eac29e09b8e4e9d818c133", "f2f52230b536214ef7c9924f483392993e226cfb"));

  private final String server;
  private final Http http;
  private final File dataDir;
  private final List<GameFiles.Layer> layers;
  private final Env env;
  private final boolean touch;
  private Session session;

  public CrystalHost(String server, Http http, File dataDir, List<GameFiles.Layer> layers, boolean touch, Env env) {
    this.server = server;
    this.http = http;
    this.dataDir = dataDir;
    this.layers = layers;
    this.touch = touch;
    this.env = env;
    dataDir.mkdirs();
  }

  public File logFile() { return new File(dataDir, "crystal-native.log"); }

  // ---- the game's own log: everything it prints, kept small
  private final Object logLock = new Object();
  void gameLog(String line) {
    synchronized (logLock) {
      try {
        File f = logFile();
        if (f.length() > 2 * 1024 * 1024) { File old = new File(f.getPath() + ".old"); old.delete(); f.renameTo(old); }
        try (java.io.FileOutputStream o = new java.io.FileOutputStream(f, true)) {
          String t = new java.text.SimpleDateFormat("HH:mm:ss.SSS", java.util.Locale.ROOT).format(new java.util.Date());
          o.write((t + " " + line + "\n").getBytes(StandardCharsets.UTF_8));
        }
      } catch (IOException ignored) { /* fine */ }
    }
  }

  public synchronized boolean running() { return session != null && !session.over; }

  /** PLAY in the library, with the pass the bot gave it. */
  public synchronized JSONObject launch(String ticket, String channel) throws IOException {
    if (session != null && !session.over) { session.front(); return ok().put2("already", true); }
    if (ticket == null || !ticket.matches("^\\d{5,25}\\..*")) throw new IOException("No pass for Procedural Crystal from the bot.");
    if (channel == null) channel = "";
    if (!channel.isEmpty() && !channel.matches("^[a-z0-9][a-z0-9-]{0,23}$")) throw new IOException("Not a test build name.");
    session = new Session(ticket, channel);
    session.begin();
    return ok();
  }

  public synchronized void front() { if (running()) session.front(); }
  /** The running game has said hello (its window did open). */
  public synchronized boolean heardFrom() { return running() && session.started > 0; }
  public synchronized void write(String name, String text) { if (running() && "coop_pileback".equals(name)) session.post(() -> session.put(name, text)); }
  public synchronized void toast(String kind, String title, String body) {
    if (!running()) return;
    String k = "ach".equals(kind) || "note".equals(kind) ? kind : "other";
    String t = cut(title, 120), b = cut(body, 300);
    session.post(() -> { if (session.conn != null) session.toast(k, t, b); });
  }
  /** The app is going away: the game saves up and closes too. */
  public synchronized void stop() { if (running()) session.post(session::stopGame); }
  /** The game's process is gone (its activity ended, or Android ended it). */
  public synchronized void gameGone(String why) { if (running()) session.post(() -> session.ended(why)); }

  private static String cut(String s, int n) { s = s == null ? "" : s; return s.length() > n ? s.substring(0, n) : s; }
  private static J ok() { J j = new J(); j.put2("ok", true); return j; }

  /** (a JSONObject whose put returns itself without the checked exception) */
  static final class J extends JSONObject {
    J put2(String k, Object v) { try { super.put(k, v); } catch (Exception ignored) { /* can't happen */ } return this; }
  }

  static String sha1(byte[] b) {
    try { return GameFiles.hex(MessageDigest.getInstance("SHA-1").digest(b)); } catch (Exception e) { return ""; }
  }

  /** A clean Crystal ROM in a .gbc or a .zip, or null. */
  static Picked crystalRomIn(String name, byte[] data) {
    if (name != null && name.toLowerCase(java.util.Locale.ROOT).endsWith(".zip") || looksZip(data)) {
      try (ZipInputStream z = new ZipInputStream(new ByteArrayInputStream(data))) {
        for (ZipEntry e; (e = z.getNextEntry()) != null; ) {
          if (e.isDirectory() || !e.getName().toLowerCase(java.util.Locale.ROOT).matches(".*\\.gbc?$")) continue;
          ByteArrayOutputStream o = new ByteArrayOutputStream();
          byte[] buf = new byte[1 << 16];
          for (int n; (n = z.read(buf)) > 0; ) { o.write(buf, 0, n); if (o.size() > 8 * 1024 * 1024) break; }
          byte[] b = o.toByteArray();
          if (CRYSTAL_SHA1.contains(sha1(b))) return new Picked(new File(e.getName()).getName(), b);
        }
      } catch (IOException ignored) { /* not a zip after all */ }
      return null;
    }
    return CRYSTAL_SHA1.contains(sha1(data)) ? new Picked(name == null ? "crystal.gbc" : name, data) : null;
  }
  private static boolean looksZip(byte[] d) { return d != null && d.length > 4 && d[0] == 'P' && d[1] == 'K' && d[2] == 3 && d[3] == 4; }

  // =====================================================================================================
  final class Session {
    final String ticket, channel, uid, base, q;
    final ScheduledExecutorService loop = Executors.newSingleThreadScheduledExecutor(r -> { Thread t = new Thread(r, "crystal-host"); t.setDaemon(true); return t; });
    final ExecutorService io = Executors.newCachedThreadPool(r -> { Thread t = new Thread(r, "crystal-io"); t.setDaemon(true); return t; });
    volatile boolean over;
    String state = "starting";
    Line line;
    Line.Conn conn;
    final String key;
    final Map<String, byte[]> box = new HashMap<>();     // the game's /tmp files, as the app last heard them
    final List<ScheduledFuture<?>> timers = new ArrayList<>();
    final long opened = System.currentTimeMillis();
    long marksFiles, marksSave;
    File gameDir;
    File caveFile;

    Session(String ticket, String channel) {
      this.ticket = ticket;
      this.channel = channel;
      Matcher m = Pattern.compile("^(\\d+)\\.").matcher(ticket);
      uid = m.find() ? m.group(1) : "0";
      base = server + "/crystal/" + (channel.isEmpty() ? "" : "test/" + channel + "/");
      String t;
      try { t = URLEncoder.encode(ticket, "UTF-8"); } catch (Exception e) { t = ticket; }
      q = "t=" + t;
      byte[] k = new byte[16];
      new SecureRandom().nextBytes(k);
      key = GameFiles.hex(k);
      caveFile = new File(dataDir, "cavecache.txt");
    }

    void post(Runnable r) {
      if (over && !(r instanceof Final)) return;
      try { loop.execute(() -> { try { r.run(); } catch (Exception e) { env.log("[crystal] " + e); } }); } catch (Exception ignored) { /* stopped */ }
    }
    void every(long ms, Runnable r) {
      timers.add(loop.scheduleAtFixedRate(() -> { try { if (!over) r.run(); } catch (Exception e) { env.log("[crystal] " + e); } }, ms, ms, TimeUnit.MILLISECONDS));
    }
    void later(long ms, Runnable r) {
      try { loop.schedule(() -> { try { if (!over) r.run(); } catch (Exception e) { env.log("[crystal] " + e); } }, ms, TimeUnit.MILLISECONDS); } catch (Exception ignored) { /* stopped */ }
    }

    String text(String name) { byte[] b = box.get(name); return b == null ? "" : new String(b, StandardCharsets.UTF_8); }
    boolean has(String name) { return box.containsKey(name); }
    void put(String name, String t) { put(name, t.getBytes(StandardCharsets.UTF_8)); }
    void put(String name, byte[] b) { box.put(name, b); if (conn != null) conn.send('W', name, b); }
    void drop(String name) { box.remove(name); if (conn != null) conn.send('D', name, new byte[0]); }
    void say(char op, String how) { if (conn != null) conn.send(op, how, new byte[0]); }

    void state(String st, J extra) {
      state = st;
      J ev = new J().put2("type", "state").put2("game", "crystal").put2("state", st);
      if (extra != null) for (java.util.Iterator<String> it = extra.keys(); it.hasNext(); ) { String k = it.next(); ev.put2(k, extra.opt(k)); }
      env.emit(ev);
    }
    void emit(J ev) { env.emit(ev.put2("game", "crystal")); }

    int toastN = 0;
    void toast(String kind, String title, String body) {
      toastN++;
      List<String> prev = new ArrayList<>();
      for (String l : text("native_toast").split("\n")) if (!l.isEmpty()) prev.add(l);
      while (prev.size() > 4) prev.remove(0);
      prev.add(toastN + "\t" + kind + "\t" + title.replaceAll("[\t\n]", " ") + "\t" + (body == null ? "" : body).replaceAll("[\t\n]", " "));
      put("native_toast", String.join("\n", prev));
    }

    // ---- before the start (the page's world / save / config fetches) ----------------------------------
    volatile String worldText, cloudText, configText;
    volatile boolean blind;
    void getWorld() {
      try {
        Http.Res r = http.get(base + "world?" + q, 8000, true);
        worldText = r.code == 200 ? r.text() : "";
      } catch (Exception e) { worldText = ""; }
    }
    void getSave() {
      long from = System.currentTimeMillis();
      for (int tries = 1; ; tries++) {
        String err;
        try {
          Http.Res r = http.get(base + "save?" + q, 25000, true);
          if (r.code == 200) { cloudText = r.text(); return; }
          if (r.code == 204) { cloudText = ""; return; }
          err = "HTTP " + r.code;
        } catch (Exception e) { err = String.valueOf(e.getMessage()); }
        if (System.currentTimeMillis() - from >= 70000) {
          // (build 168's rule) this phone's own save plays, and nothing goes up to the bot this time
          blind = true;
          cloudText = "";
          env.log("[crystal] cloud save: could not get it from the bot (" + err + "): blind this time");
          return;
        }
        post(() -> state("starting", new J().put2("note", "Getting your save from the bot…")));
        try { Thread.sleep(Math.min(8000, 1500L * tries)); } catch (InterruptedException e) { return; }
      }
    }
    void getConfig() {
      try {
        Http.Res r = http.get(base + "config.json", 15000, true);
        if (r.code != 200) return;
        String t = r.text();
        post(() -> { if (!t.equals(configText)) { configText = t; if (conn != null) put("coop_config", t); } });
      } catch (Exception ignored) { /* next minute */ }
    }

    // ---- the start ------------------------------------------------------------------------------------
    void begin() {
      state("starting", new J().put2("note", "Getting the game files from the bot…"));
      io.execute(() -> {
        try {
          java.util.concurrent.Future<?> w = io.submit(this::getWorld), s = io.submit(this::getSave), c = io.submit(this::getConfig);
          String[] lastNote = { "" };
          GameFiles.Prepared prep = GameFiles.prepare(http, base, dataDir, layers, (step, done, total) -> {
            String note = "download".equals(step) ? "Downloading the game… " + Math.round(done / 1048576.0) + " / " + Math.round(total / 1048576.0) + " MB"
                : "unpack".equals(step) ? "Unpacking the game…" : "Getting the game files from the bot…";
            if (!note.equals(lastNote[0])) {
              lastNote[0] = note;
              post(() -> state("starting", new J().put2("note", note).put2("done", done).put2("total", total)));
            }
          });
          gameDir = prep.dir;
          marksFiles = System.currentTimeMillis() - opened;
          w.get(); s.get(); c.get();
          marksSave = System.currentTimeMillis() - opened;
          if (over) return;
          line = new Line(key, new Line.Handler() {
            @Override public void connected(Line.Conn cn) { post(() -> { if (conn != null && conn != cn) conn.close(); conn = cn; Session.this.connected(); }); }
            @Override public void frame(Line.Conn cn, char op, String name, byte[] data) { post(() -> { if (cn == conn) fromGame(op, name, data); }); }
            @Override public void closed(Line.Conn cn) { post(() -> { if (cn == conn) { conn = null; lineLost(); } }); }
          });
          String identity = "armeniabot-crystal-" + (channel.isEmpty() ? "" : channel + "-") + uid;
          gameLog("---- start " + new java.util.Date() + " " + gameDir.getName() + (channel.isEmpty() ? "" : " (test " + channel + ")"));
          env.startGame(gameDir, line.port(), key, identity);
          post(() -> state("running", null));
          every(2000, () -> { if (conn != null) cloudPush(); });
          every(60000, () -> io.execute(this::getConfig));
        } catch (Exception e) {
          env.log("[crystal] start failed: " + e);
          fail(e.getMessage() == null ? String.valueOf(e) : e.getMessage());
        }
      });
    }

    // a (re)start of the game: what the page handed over before LÖVE ran (preRun), then go
    volatile int started = 0;
    void connected() {
      started++;
      if (started > 1) {           // the game started itself again (a page reload on the web): fresh world list + save
        stopLink(false);
        // (what a "blind" game saved never goes up, also not after a restart that could reach the bot: build 168's rule.
        // Any other game's last save goes up before the bot is asked for it, or an older one could come back)
        cloudThen(() -> {
          drop("coop_cloudsave");
          worldText = cloudText = null;
          blind = false;
          io.execute(() -> { getWorld(); getSave(); post(this::handOver); });
        });
        return;
      }
      handOver();
    }
    void handOver() {
      if (conn == null) return;
      put("coop_world", worldText == null ? "" : worldText);
      put("coop_cloud", cloudText == null ? "" : cloudText);
      if (configText != null) put("coop_config", configText);
      put("web_touch", touch ? "1" : "0");
      put("coop_safetop", "0");
      try {
        if (caveFile.isFile()) {
          String cc = new String(java.nio.file.Files.readAllBytes(caveFile.toPath()), StandardCharsets.UTF_8);
          if (!cc.isEmpty()) put("coop_cavecache", cc);
        }
      } catch (IOException ignored) { /* none yet */ }
      put("native_chat", "1");
      put("native_os", "android");
      say('G', "");
      if (!"running".equals(state)) state("running", null);        // (a restart that had to ask for the save more than once)
      if (blind) toast("note", "Couldn't reach the bot for your save", "This is this phone's own copy. Nothing is sent to the bot until you open the game again.");
      startLink();
      later(1500, () -> put("coop_loadtimes", "downloaded=0 files=" + marksFiles + " save=" + marksSave + " native=1 touch=" + (touch ? 1 : 0) + " embedded=0"));
    }

    // ---- what the game says ---------------------------------------------------------------------------
    final List<String> crashLines = new ArrayList<>();
    int crashTaking = 0, crashSeq = 0;
    boolean crashStopped, crashDone;
    final Set<String> heard = new LinkedHashSet<>();
    String lastAch, lastStatus, lastPile, lastCave;
    String stamp() { return new java.text.SimpleDateFormat("HH:mm:ss", java.util.Locale.ROOT).format(new java.util.Date()) + " t0.000 CRASH "; }

    void fromGame(char op, String name, byte[] data) {
      String t;
      switch (op) {
        case 'W': box.put(name, data); changed(name); break;
        case 'D': box.remove(name); break;
        case 'U': link(new String(data, StandardCharsets.UTF_8)); break;
        case 'L':
          t = new String(data, StandardCharsets.UTF_8);
          gameLog(t);
          if (t.startsWith("LUA ERROR")) crashTaking = 24;
          if (crashTaking > 0 && crashLines.size() < 30) { crashTaking--; crashLines.add(stamp() + cut(t, 300)); }
          break;
        case 'E':
          t = new String(data, StandardCharsets.UTF_8);
          gameLog("[error] " + t);
          if (!crashStopped) {
            crashStopped = true;
            String[] ls = t.split("\n");
            if (crashLines.isEmpty()) for (int i = 0; i < Math.min(24, ls.length); i++) crashLines.add(stamp() + cut(ls[i], 300));
            crashLines.add(stamp() + "native: the game stopped on an error: " + cut(ls[0], 300));
            emit(new J().put2("type", "crash").put2("message", cut(ls[0], 300)));
          }
          break;
        case 'Q': quitting = true; cloudPush(); break;
        default: break;
      }
    }
    boolean quitting, closing;

    // the files the library cares about (the page's own intervals did these)
    void changed(String name) {
      switch (name) {
        case "coop_ach": {
          String t = text("coop_ach");
          if (t.isEmpty() || t.equals(lastAch) || !channel.isEmpty()) return;     // (a test channel never pops any: build 162)
          lastAch = t;
          Matcher m = Pattern.compile("ids=([A-Z0-9 ]*)").matcher(t);
          JSONArray ids = new JSONArray();
          if (m.find()) for (String id : m.group(1).split(" ")) if (id.matches("^CR\\d{1,2}$")) ids.put(id);
          if (ids.length() > 0) emit(new J().put2("type", "ach").put2("ids", ids));
          break;
        }
        case "coop_status": {
          String t = text("coop_status");
          if (!t.equals(lastStatus)) { lastStatus = t; emit(new J().put2("type", "status").put2("status", parseStatus(t))); }
          break;
        }
        case "coop_pile": {
          Matcher m = Pattern.compile("^(open|closed) (\\d+)").matcher(text("coop_pile"));
          if (m.find() && !(m.group(1) + " " + m.group(2)).equals(lastPile)) {
            lastPile = m.group(1) + " " + m.group(2);
            emit(new J().put2("type", "pile").put2("what", m.group(1)).put2("nonce", m.group(2)));
          }
          break;
        }
        case "coop_library":
          if (!text("coop_library").isEmpty()) { drop("coop_library"); goLibrary(); }
          break;
        case "coop_cavecache": {
          String t = text("coop_cavecache");
          if (!t.isEmpty() && t.length() < 400000 && !t.equals(lastCave)) {
            lastCave = t;
            try { GameFiles.writeText(caveFile, t); } catch (IOException ignored) { /* fine */ }
          }
          break;
        }
        case "coop_cloudsave": cloudPush(); break;
        default: break;
      }
    }
    // the player card (lib/status138.lua: key=value lines)
    J parseStatus(String t) {
      J o = new J();
      for (String l : t.split("\n")) { int i = l.indexOf('='); if (i > 0) o.put2(l.substring(0, i), l.substring(i + 1)); }
      return o;
    }
    Map<String, String> query(String url) {
      Map<String, String> out = new HashMap<>();
      int i = url.indexOf('?');
      if (i < 0) return out;
      for (String kv : url.substring(i + 1).split("&")) {
        int e = kv.indexOf('=');
        try {
          if (e > 0) out.put(java.net.URLDecoder.decode(kv.substring(0, e), "UTF-8"), java.net.URLDecoder.decode(kv.substring(e + 1), "UTF-8"));
        } catch (Exception ignored) { /* skip it */ }
      }
      return out;
    }
    void link(String url) {
      if (!url.startsWith("pcgweb:") && !url.startsWith("native:")) return;
      if (url.startsWith("native:") || url.startsWith("pcgweb:pick")) env.log("[crystal] game asks: " + url);
      Map<String, String> qs = query(url);
      if (url.startsWith("pcgweb:cry")) fetchCry(qs.get("kind"), qs.get("key"), qs.get("to"));
      else if (url.startsWith("pcgweb:quit")) cloudPush();                     // the game ends or starts again: save up first
      else if (url.startsWith("pcgweb:close")) {                                // START > QUIT
        cloudThen(() -> { closing = true; say('X', ""); emit(new J().put2("type", "close")); });
      } else if (url.startsWith("pcgweb:library")) goLibrary();
      else if (url.startsWith("pcgweb:need-rom")) needRom(qs.containsKey("error") ? qs.get("error") : "");
      else if (url.startsWith("pcgweb:pick")) pickAny(qs.containsKey("kind") ? qs.get("kind") : "rom");
      else if (url.equals("native:pickrom")) pickRom();
    }
    // START > LIBRARY ("Save, then to LIBRARY"): the game closes the same way (save up first), the library is back
    void goLibrary() {
      if (closing) return;
      cloudThen(() -> { closing = true; say('X', ""); emit(new J().put2("type", "library")); });
    }

    // ---- the ROM (the first start on this phone) -----------------------------------------------------
    void needRom(String problem) {
      put("native_rom", "need\t" + (problem == null ? "" : problem.replaceAll("[\t\n]", " ")));
      state("running", new J().put2("note", "Waiting for your Pokémon Crystal ROM"));
    }
    void giveRom(Picked rom) {
      gameLog("[rom] " + rom.name + " (sha1 " + sha1(rom.data) + ")");
      drop("web_progress");
      put("web_pick/first.gbc", rom.data);
      put("native_rom", "");
    }
    void pickRom() {
      env.pick("rom", p -> post(() -> {
        if (p == null) return;
        Picked rom = crystalRomIn(p.name, p.data);
        if (rom == null) { put("native_rom", "need\tThat isn't a clean Pokémon Crystal ROM (a .gbc dump of the cartridge, not a patched hack)."); return; }
        giveRom(rom);
      }));
    }
    // (the engine's own pickers: a save, a mod...: the file goes to /tmp/web_pick/<name>, then "ready")
    void pickAny(String kind) {
      env.pick(kind, p -> post(() -> {
        if (p == null) return;
        String name = (p.name == null ? "picked" : p.name).replaceAll("[^\\w.-]+", "_");
        if (name.length() > 80) name = name.substring(name.length() - 80);
        if (name.isEmpty()) name = "picked";
        put("web_pick/" + name, p.data);
        put("web_pick/ready", name);
      }));
    }

    // ---- cries: newer Pokémon's own, from the bot, into the game's save folder (the page did the same)
    final Set<String> cryWanted = new HashSet<>();
    void fetchCry(String kind, String k, String to) {
      if (kind == null || !kind.matches("^(gba|legacy|latest)$") || k == null || !k.matches("^[a-z0-9_]+$") || to == null || to.contains("..")) return;
      File full;
      try {
        full = new File(to).getCanonicalFile();
        boolean inside = false;
        for (File r : env.saveRoots()) if (r != null && full.getPath().startsWith(r.getCanonicalPath() + File.separator)) inside = true;
        if (!inside || !cryWanted.add(full.getPath())) return;
      } catch (IOException e) { return; }
      final File target = full;
      io.execute(() -> {
        try {
          Http.Res r = http.get(base + "cries/" + kind + "/" + k, 30000, false);
          if (r.code != 200) throw new IOException("HTTP " + r.code);
          target.getParentFile().mkdirs();
          File part = new File(target.getPath() + ".part");
          java.nio.file.Files.write(part.toPath(), r.body);
          if (!part.renameTo(target)) throw new IOException("rename");
        } catch (Exception e) { env.log("[crystal] cry " + kind + "/" + k + ": " + e.getMessage()); }
      });
    }

    // ---- your save on the bot ----------------------------------------------------------------------------
    String cloudUp;
    boolean cloudBusy;
    final List<Runnable> cloudWaiters = new ArrayList<>();
    /** Sends the save if it changed; then() once nothing more is on its way. */
    void cloudPush() {
      if (blind || !has("coop_cloudsave") || cloudBusy) return;
      String body = text("coop_cloudsave");
      if (body.isEmpty() || body.equals(cloudUp)) { flushCloudWaiters(); return; }
      cloudBusy = true;
      io.execute(() -> {
        boolean good = false;
        try { good = http.post(base + "save?" + q, body, 30000).code / 100 == 2; } catch (Exception ignored) { /* next time */ }
        final boolean g = good;
        postFinal(() -> {
          cloudBusy = false;
          if (g) cloudUp = body;
          flushCloudWaiters();
        });
      });
    }
    void flushCloudWaiters() {
      if (cloudBusy) return;
      List<Runnable> w = new ArrayList<>(cloudWaiters);
      cloudWaiters.clear();
      for (Runnable r : w) r.run();
    }
    // (leaving: the save up first, a few seconds at most)
    void cloudThen(Runnable then) {
      boolean[] ran = { false };
      Runnable once = () -> { if (!ran[0]) { ran[0] = true; then.run(); } };
      cloudPush();
      if (!cloudBusy) { once.run(); return; }
      // (and once more when that one is in, in case the game saved again meanwhile)
      cloudWaiters.add(() -> { cloudPush(); if (cloudBusy) cloudWaiters.add(once); else once.run(); });
      try { loop.schedule(() -> postFinal(once), 5000, TimeUnit.MILLISECONDS); } catch (Exception ignored) { /* stopped */ }
    }
    void postFinal(Runnable r) { try { loop.execute(new Final(r)); } catch (Exception ignored) { /* stopped */ } }

    // ---- the co-op link (the page's startCoop, the same body and timings) ---------------------------------
    final class Link {
      boolean busy, dead, wsUp;
      int fails, wsTries, wsDrops;
      long nextTry, lastPost, lastMsgAt, lastMoveAt, wsNext, pingAt, lastPing, linkAt, rttMaxAt = System.currentTimeMillis();
      long rtt = -1, rttMax = -1, postMs = -1, heardAt;
      String lastOut, lastPeers = "", lastSend = "", lastSentOut, boot;
      final List<String> recv = new ArrayList<>();
      long recvTop = 0, localSeq = 0;
      Map<String, String> roster = new LinkedHashMap<>();
      WebSocket ws;
      final Map<String, String> pics = new HashMap<>();
      ScheduledFuture<?> timer;
    }
    Link L;
    void startLink() {
      if (L != null) return;
      L = new Link();
      L.timer = loop.scheduleAtFixedRate(() -> { try { if (!over) tick(); } catch (Exception e) { env.log("[crystal] link: " + e); } }, 16, 16, TimeUnit.MILLISECONDS);
    }
    void stopLink(boolean bye) {
      if (L == null) return;
      Link l = L;
      l.timer.cancel(false);
      l.dead = true;
      if (bye) {
        try { if (l.ws != null && l.wsUp) l.ws.send("BYE"); } catch (Exception ignored) { /* gone */ }
        io.execute(() -> { try { http.post(base + "coop?" + q, "BYE", 5000); } catch (Exception ignored) { /* gone */ } });
      }
      try { if (l.ws != null) l.ws.close(1000, null); } catch (Exception ignored) { /* gone */ }
      L = null;
      put("native_ping", "");
    }
    void reply(Link l, String t) {
      if (l != L || l.dead) return;
      l.fails = 0;
      List<String> peers = new ArrayList<>(), gone = new ArrayList<>();
      boolean got = false, delta = false;
      for (String line : t.split("\n", -1)) {
        Matcher m;
        if (line.isEmpty()) continue;
        if ((m = BOOT.matcher(line)).matches()) { if (!m.group(1).equals(l.boot)) { l.boot = m.group(1); l.recvTop = 0; } continue; }
        if ((m = ACK.matcher(line)).matches()) { put("coop_ack", m.group(1)); continue; }
        if ((m = ME.matcher(line)).matches()) { put("coop_me", m.group(1)); avatar(m.group(1)); continue; }
        if ((m = MSG.matcher(line)).matches()) {
          long n = Long.parseLong(m.group(1));
          if (n > l.recvTop) { l.recvTop = n; l.localSeq++; l.recv.add("#m " + l.localSeq + " " + m.group(2) + " " + m.group(3)); got = true; }
          continue;
        }
        if (line.equals("#delta")) { delta = true; continue; }
        if ((m = GONE.matcher(line)).matches()) { gone.add(m.group(1)); continue; }
        if (line.charAt(0) == '#') continue;
        peers.add(line);
        String id = line.split("\t", 2)[0];
        if (id.matches("^\\d+$")) avatar(id);
      }
      if (got) l.lastMsgAt = System.currentTimeMillis();
      long done = num(text("coop_recvack"));
      l.recv.removeIf(x -> num(x.split(" ")[1]) <= done);
      put("coop_recv", String.join("\n", l.recv));
      if (!delta) l.roster = new LinkedHashMap<>();
      for (String id : gone) l.roster.remove(id);
      for (String p : peers) l.roster.put(p.split("\t", 2)[0], p);
      String peerText = String.join("\n", l.roster.values());
      if (!peerText.equals(l.lastPeers)) { l.lastPeers = peerText; l.lastMoveAt = System.currentTimeMillis(); }
      put("coop_in", peerText);
      put("coop_on", "1");
      if (got) l.lastPost = 0;
    }
    void wsConnect(Link l) {
      if (l.ws != null || System.currentTimeMillis() < l.wsNext) return;
      String url = (base.startsWith("https:") ? "wss:" + base.substring(6) : "ws:" + base.substring(5)) + "ws?" + q;
      String origin = server.replaceAll("^(https?://[^/]+).*$", "$1");
      WebSocket[] me = new WebSocket[1];
      me[0] = http.socket(url, origin, new WebSocketListener() {
        @Override public void onOpen(WebSocket ws, Response r) { post(() -> { if (L != l || l.ws != me[0]) return; l.wsUp = true; l.heardAt = System.currentTimeMillis(); l.wsTries = 0; l.lastPost = 0; l.pingAt = 0; }); }
        @Override public void onMessage(WebSocket ws, String d) {
          post(() -> {
            if (L != l || l.ws != me[0]) return;
            l.heardAt = System.currentTimeMillis();
            if (d.equals("pong")) {
              if (l.pingAt != 0) { long t = System.currentTimeMillis() - l.pingAt; l.rtt = t; l.rttMax = Math.max(l.rttMax, t); l.pingAt = 0; put("native_ping", String.valueOf(t)); }
              return;
            }
            reply(l, d);
          });
        }
        @Override public void onClosing(WebSocket ws, int code, String reason) { ws.close(1000, null); }
        @Override public void onClosed(WebSocket ws, int code, String reason) { post(() -> wsDown(l, me[0])); }
        @Override public void onFailure(WebSocket ws, Throwable t, Response r) { post(() -> wsDown(l, me[0])); }
      });
      l.ws = me[0];
    }
    void wsDown(Link l, WebSocket sock) {
      if (L != l || l.ws != sock || sock == null) return;
      boolean was = l.wsUp;
      l.ws = null; l.wsUp = false; l.wsDrops++;
      l.wsTries++;
      l.wsNext = System.currentTimeMillis() + (l.wsTries == 1 ? 250 : Math.min(8000, 500L * (1L << Math.min(l.wsTries, 10))));
      if (was) put("native_ping", "away");
    }
    void linkNote(Link l, long now) {
      if (now - l.linkAt < 2000) return;
      l.linkAt = now;
      put("coop_link", "live=" + (l.wsUp ? 1 : 0) + " rtt=" + l.rtt + " rttmax=" + l.rttMax + " post=" + l.postMs + " fails=" + l.fails + " drops=" + l.wsDrops + " hidden=0 hiddenms=0");
      if (now - l.rttMaxAt > 60000) { l.rttMaxAt = now; l.rttMax = l.rtt; }
    }
    // build 143: the game stopped on an error: its report goes out with everything else (resent until acked)
    String crashLine(String send, long acked) {
      if (!crashStopped || crashDone || crashLines.isEmpty()) return "";
      if (crashSeq == 0) {
        long top = acked;
        for (String x : send.split("\n")) { Matcher m = MSEQ.matcher(x); if (m.find()) top = Math.max(top, Long.parseLong(m.group(1))); }
        crashSeq = (int) top + 1;
      }
      if (acked >= crashSeq) { crashDone = true; return ""; }
      J o = new J().put2("type", "mech134").put2("v", 134).put2("seq", 0).put2("lines", new JSONArray(crashLines));
      return "M " + crashSeq + " bot " + o;
    }
    void tick() {
      Link l = L;
      if (l == null || l.dead || conn == null) return;
      long now = System.currentTimeMillis();
      wsConnect(l);
      linkNote(l, now);
      String out = text("coop_out");
      String send = text("coop_send");
      long acked = num(text("coop_ack"));
      boolean pending = false;
      for (String x : send.split("\n")) { Matcher m = MSEQ.matcher(x); if (m.find() && Long.parseLong(m.group(1)) > acked) { pending = true; break; } }
      String cl = crashLine(send, acked);
      if (!cl.isEmpty()) { send = (send.isEmpty() ? "" : send.replaceAll("\n+$", "") + "\n") + cl; pending = true; }
      boolean fresh = !send.equals(l.lastSend);
      l.lastSend = send;
      if (!out.equals(l.lastOut)) { l.lastOut = out; l.lastMoveAt = now; }
      String body = out + (send.isEmpty() ? "" : "\n" + send.replaceAll("\n+$", "")) + "\nA " + l.recvTop + (l.boot != null ? " " + l.boot : " none");
      // the line looks open but nothing came over it for 25 s, not even an answer to a ping (the phone slept, or went from
      // Wi-Fi to mobile data): a new one now. Android can take many minutes to say so itself
      if (l.wsUp && l.ws != null && now - l.heardAt > 25000) {
        WebSocket old = l.ws;
        gameLog("[link] nothing heard for 25 s: connecting again");
        wsDown(l, old);
        old.cancel();
      }
      if (l.wsUp && l.ws != null) {
        if (now - l.lastPing > 5000 && l.pingAt == 0) { l.lastPing = now; l.pingAt = now; l.ws.send("ping"); }
        else if (l.pingAt != 0 && now - l.pingAt > 10000) { l.rtt = now - l.pingAt; l.rttMax = Math.max(l.rttMax, l.rtt); l.pingAt = 0; }
        boolean stepped = !out.equals(l.lastSentOut);
        long wgap = (pending && fresh) ? 0 : stepped ? 30 : pending ? 45 : 1000;
        if (now - l.lastPost < wgap) return;
        l.lastPost = now;
        l.lastSentOut = out;
        l.ws.send(body + "\nD 1");
        return;
      }
      if (l.busy || now < l.nextTry) return;
      long gap = (pending && fresh) ? 0 : (pending || now - l.lastMsgAt < 5000 || now - l.lastMoveAt < 2000) ? 100 : 250;
      if (now - l.lastPost < gap) return;
      l.lastPost = now;
      l.busy = true;
      long postAt = now;
      io.execute(() -> {
        int code = -1;
        String txt = null;
        try { Http.Res r = http.post(base + "coop?" + q, body, 20000); code = r.code; txt = r.text(); } catch (Exception ignored) { /* below */ }
        final int c = code;
        final String t = txt;
        post(() -> {
          l.busy = false;
          if (l.dead) return;
          if (c == 404) { stopLink(false); drop("coop_on"); return; }          // a server without co-op
          if (c / 100 != 2 || t == null) {
            l.fails++;
            l.nextTry = System.currentTimeMillis() + Math.min(4000, 500L * (1L << Math.min(l.fails, 10)));
            if (l.fails >= 6) drop("coop_on");
            return;
          }
          l.postMs = System.currentTimeMillis() - postAt;
          reply(l, t);
        });
      });
    }
    // each friend's Discord picture, once: 24 x 24 RGBA for the game (/tmp/coop_av<id>)
    void avatar(String id) {
      Link l = L;
      if (l == null || l.pics.containsKey(id)) return;
      l.pics.put(id, "loading");
      io.execute(() -> {
        byte[] px = null;
        try {
          Http.Res r = http.get(base + "avatar/" + id + "?" + q, 20000, false);
          if (r.code == 200) px = env.toRgba24(r.body);
        } catch (Exception ignored) { /* later */ }
        final byte[] p = px;
        post(() -> {
          if (p != null && p.length == 24 * 24 * 4) { put("coop_av" + id, p); l.pics.put(id, "done"); }
          else later(60000, () -> { if ("loading".equals(l.pics.get(id))) l.pics.remove(id); });
        });
      });
    }

    // ---- the end --------------------------------------------------------------------------------------
    void lineLost() {
      // (the game may be starting itself again: wait for the next hello, or for its process to go)
      cloudPush();
    }
    boolean endedOnce;
    void ended(String why) {
      if (endedOnce) return;
      endedOnce = true;
      gameLog("---- the game ended (" + why + ")");
      cloudThen(() -> {
        stopLink(true);
        finish();
        emit(new J().put2("type", "ended").put2("code", why).put2("crashed", crashStopped));
      });
    }
    void finish() {
      over = true;
      for (ScheduledFuture<?> t : timers) t.cancel(false);
      if (line != null) line.stop();
      if (conn != null) conn.close();
      loop.schedule(() -> { loop.shutdown(); io.shutdown(); }, 6000, TimeUnit.MILLISECONDS);
    }
    void fail(String msg) {
      post(new Final(() -> {
        if (over) return;
        finish();
        emit(new J().put2("type", "ended").put2("error", msg));
      }));
    }
    void front() { post(() -> say('F', "front")); }
    void stopGame() { say('X', ""); }
  }

  /** A task that still runs once the session is over (its last steps). */
  static final class Final implements Runnable {
    final Runnable r;
    Final(Runnable r) { this.r = r; }
    @Override public void run() { r.run(); }
  }

  static long num(String s) { try { return Long.parseLong(s.trim()); } catch (Exception e) { return 0; } }

  static final Pattern BOOT = Pattern.compile("^#boot (\\w+)$"), ACK = Pattern.compile("^#ack (\\d+)$"), ME = Pattern.compile("^#me (\\d+)$"),
      MSG = Pattern.compile("^#m (\\d+) (\\d+) (.*)$"), GONE = Pattern.compile("^#gone (\\d+)$"), MSEQ = Pattern.compile("^M (\\d+) ");
}
