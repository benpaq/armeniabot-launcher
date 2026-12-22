package com.armeniabot.activities;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.text.TextUtils;
import android.view.Gravity;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

import androidx.core.content.FileProvider;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.RandomAccessFile;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Updates, like the PC app's: when the app opens (and every 6 hours while it's open), ask GitHub for the releases of the
 * public releases repo. An "android-<n>" release with n newer than this build is offered; "Install" downloads the .apk
 * (checking its size and that it's a zip) and hands it to Android, which asks to install it over this one.
 * (Android releases are never marked "latest": that's the PC updater's.)
 */
final class Updater {
  static final String API = "https://api.github.com/repos/" + BuildConfig.RELEASES_REPO + "/releases?per_page=100&page=";
  // (the PC app's builds and the engines are in the same list: with 40 of them after the last Android one, that one wasn't
  // seen and the app said it was the newest)
  static final int PAGES = 4;
  static final String FILE = "armeniabot-Activities.apk";
  static final long EVERY = 6 * 60 * 60 * 1000L;
  private static final Pattern TAG = Pattern.compile("^android-(\\d+)$");

  static final class Offer {
    int build; String notes; String url; long size;
  }

  private final Activity a;
  private boolean busy;
  private int skipped;
  private AlertDialog shown;      // the offer on the screen (the next check doesn't put a second one on top)
  private Offer waiting;          // asked Android for "install unknown apps": carry on when the person comes back

  Updater(Activity a) { this.a = a; }

  private void toast(String s) { Toast.makeText(a, s, Toast.LENGTH_LONG).show(); }

  private AlertDialog.Builder dialog() { return new AlertDialog.Builder(a, AlertDialog.THEME_DEVICE_DEFAULT_DARK); }

  static Offer pick(JSONArray releases, int own) {
    Offer best = null;
    for (int i = 0; i < releases.length(); i++) {
      JSONObject r = releases.optJSONObject(i);
      if (r == null || r.optBoolean("draft") || r.optBoolean("prerelease")) continue;
      Matcher m = TAG.matcher(r.optString("tag_name"));
      if (!m.matches()) continue;
      int b = Integer.parseInt(m.group(1));
      if (b <= own || (best != null && b <= best.build)) continue;
      JSONArray assets = r.optJSONArray("assets");
      if (assets == null) continue;
      for (int j = 0; j < assets.length(); j++) {
        JSONObject f = assets.optJSONObject(j);
        if (f == null || !FILE.equals(f.optString("name")) || f.optLong("size") <= 0) continue;
        Offer o = new Offer();
        o.build = b; o.notes = r.optString("body", "").trim(); o.url = f.optString("browser_download_url"); o.size = f.optLong("size");
        best = o;
      }
    }
    return best;
  }

  static boolean hasAndroid(JSONArray releases) {
    for (int i = 0; i < releases.length(); i++) {
      JSONObject r = releases.optJSONObject(i);
      if (r != null && TAG.matcher(r.optString("tag_name")).matches()) return true;
    }
    return false;
  }

  /** The library's window is gone (a dialog on it would stop the app). */
  private boolean gone() { return a.isFinishing() || a.isDestroyed(); }

  /** The release's text, minus the commit's attribution lines and bare links. */
  static String notes(String body) {
    StringBuilder sb = new StringBuilder();
    for (String line : body.split("\n")) {
      String t = line.trim();
      if (t.startsWith("Co-Authored-By:") || t.startsWith("Claude-Session:") || t.matches("^https?://\\S+$")) continue;
      sb.append(line).append('\n');
    }
    String s = sb.toString().trim();
    return s.length() > 700 ? s.substring(0, 700) + "…" : s;
  }

  /** asked: the person pressed "Check for updates" (then "you have the newest version" is said too). */
  void check(boolean asked) {
    if (busy) return;
    if (BuildConfig.APP_BUILD == 0 && !asked) return;      // a build made by hand: no updates
    busy = true;
    new Thread(() -> {
      Offer o = null; String err = null;
      long from = System.currentTimeMillis();
      try {
        for (int page = 1; page <= PAGES; page++) {
          HttpURLConnection h = (HttpURLConnection) new URL(API + page).openConnection();
          h.setConnectTimeout(10000);
          h.setReadTimeout(15000);
          h.setRequestProperty("Accept", "application/vnd.github+json");
          h.setRequestProperty("User-Agent", "armeniabot-activities-android-updater");
          if (h.getResponseCode() != 200) throw new Exception("GitHub said " + h.getResponseCode());
          String body;
          try (InputStream in = h.getInputStream()) { body = Games.read(in); }
          JSONArray list = new JSONArray(body);
          android.util.Log.i("armeniabot", "updates: page " + page + ", " + list.length() + " releases, " + body.length() + " characters");
          o = pick(list, BuildConfig.APP_BUILD);
          // (newest first: the first page with an Android build on it has the newest one)
          if (o != null || hasAndroid(list) || list.length() < 100) break;
        }
      } catch (Exception e) { err = e.getMessage() == null ? String.valueOf(e) : e.getMessage(); }
      final Offer offer = o; final String error = err;
      android.util.Log.i("armeniabot", "updates: " + (error != null ? "couldn't check: " + error : offer == null ? "none" : "build " + offer.build)
          + " (" + (System.currentTimeMillis() - from) + " ms)");
      a.runOnUiThread(() -> {
        busy = false;
        if (gone()) return;
        if (error != null) { if (asked) toast("Couldn't check for updates: " + error); return; }
        if (offer == null) { if (asked) toast("You have the newest version (build " + BuildConfig.APP_BUILD + ")."); return; }
        if (!asked && offer.build == skipped) return;
        ask(offer);
      });
    }).start();
  }

  private void ask(Offer o) {
    if (shown != null && shown.isShowing()) return;
    String n = notes(o.notes);
    shown = dialog()
        .setTitle("Update ready")
        .setMessage("armeniabot Activities build " + o.build + " is out. You have build " + BuildConfig.APP_BUILD + "."
            + (TextUtils.isEmpty(n) ? "" : "\n\nWhat's new:\n" + n))
        .setPositiveButton("Install", (d, w) -> install(o))
        .setNegativeButton("Later", (d, w) -> skipped = o.build)
        .show();
  }

  /** Called from onResume: back from Android's "install unknown apps" page. */
  void resume() {
    if (waiting == null || !canInstall()) return;
    Offer o = waiting; waiting = null;
    download(o);
  }

  private boolean canInstall() {
    return Build.VERSION.SDK_INT < 26 || a.getPackageManager().canRequestPackageInstalls();
  }

  private void install(Offer o) {
    if (canInstall()) { download(o); return; }
    dialog()
        .setTitle("One more step")
        .setMessage("Android needs your OK for this app to install its own updates. On the next screen, turn on \"Allow from this source\", then come back.")
        .setPositiveButton("Open settings", (d, w) -> {
          waiting = o;
          try { a.startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + a.getPackageName()))); }
          catch (Exception e) { toast("Open Android's Settings and let this app install unknown apps, then come back."); }
        })
        .setNegativeButton("Later", null)
        .show();
  }

  private void download(Offer o) {
    LinearLayout box = new LinearLayout(a);
    box.setOrientation(LinearLayout.VERTICAL);
    int pad = (int) (20 * a.getResources().getDisplayMetrics().density);
    box.setPadding(pad, pad / 2, pad, 0);
    ProgressBar bar = new ProgressBar(a, null, android.R.attr.progressBarStyleHorizontal);
    bar.setMax(100);
    TextView text = new TextView(a);
    text.setGravity(Gravity.END);
    text.setText("0%");
    box.addView(bar);
    box.addView(text);
    AlertDialog dlg = dialog().setTitle("Downloading build " + o.build).setView(box).setCancelable(false).show();
    new Thread(() -> {
      String err = null;
      File out = new File(new File(a.getCacheDir(), "updates"), FILE);
      try {
        //noinspection ResultOfMethodCallIgnored
        out.getParentFile().mkdirs();
        HttpURLConnection h = (HttpURLConnection) new URL(o.url).openConnection();
        h.setInstanceFollowRedirects(true);
        h.setConnectTimeout(15000);
        h.setReadTimeout(30000);
        h.setRequestProperty("User-Agent", "armeniabot-activities-android-updater");
        if (h.getResponseCode() != 200) throw new Exception("Download failed (" + h.getResponseCode() + ")");
        long got = 0; int shown = -1;
        try (InputStream in = h.getInputStream(); FileOutputStream f = new FileOutputStream(out)) {
          byte[] buf = new byte[65536];
          for (int n; (n = in.read(buf)) > 0; ) {
            f.write(buf, 0, n); got += n;
            int pct = (int) Math.min(100, got * 100 / o.size);
            if (pct != shown) { shown = pct; final int p = pct; a.runOnUiThread(() -> { bar.setProgress(p); text.setText(p + "%"); }); }
          }
        }
        if (got != o.size || !looksRight(out)) throw new Exception("The download was not complete. Try again later.");
      } catch (Exception e) { err = e.getMessage(); }
      final String error = err;
      a.runOnUiThread(() -> {
        try { dlg.dismiss(); } catch (Exception ignored) { /* gone */ }
        if (gone()) return;
        if (error != null) { dialog().setTitle("The update didn't install").setMessage(error).setPositiveButton("OK", null).show(); return; }
        Uri u = FileProvider.getUriForFile(a, a.getPackageName() + ".files", out);
        Intent i = new Intent(Intent.ACTION_VIEW).setDataAndType(u, "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        try { a.startActivity(i); } catch (Exception e) { toast("Android couldn't open the installer: " + e.getMessage()); }
      });
    }).start();
  }

  /** An .apk is a zip: "PK" first. */
  static boolean looksRight(File f) {
    try (RandomAccessFile r = new RandomAccessFile(f, "r")) {
      return r.length() > 4 && r.read() == 'P' && r.read() == 'K';
    } catch (Exception e) { return false; }
  }
}
