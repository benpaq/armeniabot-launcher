package com.armeniabot.activities;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.provider.OpenableColumns;

import com.armeniabot.activities.nat.CrystalHost;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.function.Consumer;

/**
 * Android's file picker for a native game (its ROM the first time): opens over the game (the game's task), reads the
 * picked file (64 MB at most) and hands it over. Nothing picked: null.
 */
public class PickActivity extends Activity {
  private static final int PICK = 21;
  private static Consumer<CrystalHost.Picked> pending;

  static synchronized void start(Context c, Consumer<CrystalHost.Picked> done) {
    if (pending != null) pending.accept(null);
    pending = done;
    c.startActivity(new Intent(c, PickActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
  }

  private static synchronized void deliver(CrystalHost.Picked p) {
    Consumer<CrystalHost.Picked> d = pending;
    pending = null;
    if (d != null) d.accept(p);
  }

  @Override
  protected void onCreate(Bundle saved) {
    super.onCreate(saved);
    if (saved != null) return;
    Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*");
    try { startActivityForResult(i, PICK); }
    catch (Exception e) {
      try { startActivityForResult(new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*"), PICK); }
      catch (Exception e2) { deliver(null); finish(); }
    }
  }

  @Override
  protected void onActivityResult(int code, int result, Intent data) {
    super.onActivityResult(code, result, data);
    Uri u = result == RESULT_OK && data != null ? data.getData() : null;
    if (u == null) { deliver(null); finish(); return; }
    new Thread(() -> {
      CrystalHost.Picked p = null;
      try {
        String name = "picked";
        try (Cursor c = getContentResolver().query(u, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
          if (c != null && c.moveToFirst() && c.getString(0) != null) name = c.getString(0);
        } catch (Exception ignored) { /* no name */ }
        try (InputStream in = getContentResolver().openInputStream(u)) {
          ByteArrayOutputStream out = new ByteArrayOutputStream();
          byte[] buf = new byte[1 << 16];
          for (int n; in != null && (n = in.read(buf)) > 0; ) {
            out.write(buf, 0, n);
            if (out.size() > 64 * 1024 * 1024) throw new java.io.IOException("too big");
          }
          p = new CrystalHost.Picked(name, out.toByteArray());
        }
      } catch (Exception ignored) { p = null; }
      deliver(p);
      runOnUiThread(this::finish);
    }, "pick").start();
  }
}
