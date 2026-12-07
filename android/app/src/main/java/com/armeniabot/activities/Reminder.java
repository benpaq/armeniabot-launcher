package com.armeniabot.activities;

import android.app.AlarmManager;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;

import android.content.BroadcastReceiver;
import android.util.Log;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.util.Calendar;

/**
 * The ArmeniamonDaily reminder (benpaq 2026-12-06: "an option to set a notification for ArmeniamonDaily and what time"):
 * a notification every day at the time picked in SETTINGS. Tapping it opens the app on the Daily.
 * Only when today's Daily isn't finished yet (benpaq 2026-12-07: "send daily notifs if the daily is not yet completed"):
 * before it shows, the app asks the bot (GET /api/daily/done with the key the library page handed over, see
 * Settings.REMIND_KEY). Finished: no notification. Started but not finished: "still going". If the bot can't be asked
 * (no key yet, offline, a slow answer), it shows as before, so a reminder is never lost.
 */
final class Reminder {
  static final String ACTION = "com.armeniabot.activities.DAILY";
  static final String CHANNEL = "daily";

  private Reminder() {}

  private static PendingIntent alarm(Context c) {
    Intent i = new Intent(c, ReminderReceiver.class).setAction(ACTION);
    return PendingIntent.getBroadcast(c, 1, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
  }

  /** The next time it's due (today if that time hasn't passed yet, else tomorrow). */
  static long next(String hhmm, long now) {
    Calendar cal = Calendar.getInstance();
    cal.setTimeInMillis(now);
    cal.set(Calendar.HOUR_OF_DAY, Integer.parseInt(hhmm.substring(0, 2)));
    cal.set(Calendar.MINUTE, Integer.parseInt(hhmm.substring(3)));
    cal.set(Calendar.SECOND, 0);
    cal.set(Calendar.MILLISECOND, 0);
    if (cal.getTimeInMillis() <= now) cal.add(Calendar.DAY_OF_MONTH, 1);
    return cal.getTimeInMillis();
  }

  /** Sets (or clears) the alarm from the settings. Called at start, on a setting change, after it fires, after a reboot. */
  static void schedule(Context c) {
    AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
    if (am == null) return;
    PendingIntent pi = alarm(c);
    am.cancel(pi);
    if (!Settings.reminderOn(c)) return;
    long at = next(Settings.reminderTime(c), System.currentTimeMillis());
    try {
      if (Build.VERSION.SDK_INT >= 31 && !am.canScheduleExactAlarms()) am.setWindow(AlarmManager.RTC_WAKEUP, at, 5 * 60 * 1000L, pi);
      else am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
    } catch (SecurityException e) {
      am.setWindow(AlarmManager.RTC_WAKEUP, at, 5 * 60 * 1000L, pi);
    }
  }

  static boolean allowed(Context c) {
    if (Build.VERSION.SDK_INT >= 33 && c.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return false;
    return NotificationManagerCompat.from(c).areNotificationsEnabled();
  }

  enum Today { DONE, STARTED, NOT_STARTED, UNKNOWN }

  /** What the bot's answer means (kept apart from the network so it can be tested on its own). */
  static Today decide(int code, String body) {
    if (code != 200 || body == null) return Today.UNKNOWN;
    try {
      JSONObject o = new JSONObject(body);
      if (!o.has("done")) return Today.UNKNOWN;
      if (o.optBoolean("done", false)) return Today.DONE;
      return o.optBoolean("started", false) ? Today.STARTED : Today.NOT_STARTED;
    } catch (Exception e) {
      return Today.UNKNOWN;
    }
  }

  /** Asks the bot about today's Daily. Runs on a background thread; a few seconds at most. */
  static Today ask(Context c) {
    String key = Settings.remindKey(c);
    if (key == null) return Today.UNKNOWN;
    HttpURLConnection h = null;
    try {
      h = (HttpURLConnection) new URL(MainActivity.SERVER + "/api/daily/done?key=" + URLEncoder.encode(key, "UTF-8")).openConnection();
      h.setConnectTimeout(4000);
      h.setReadTimeout(4000);
      h.setRequestProperty("Accept", "application/json");
      h.setRequestProperty("User-Agent", "armeniabotActivities/" + BuildConfig.APP_BUILD + " (Android reminder)");
      int code = h.getResponseCode();
      InputStream in = code >= 400 ? h.getErrorStream() : h.getInputStream();
      ByteArrayOutputStream out = new ByteArrayOutputStream();
      if (in != null) {
        byte[] b = new byte[4096];
        int n;
        while ((n = in.read(b)) > 0 && out.size() < 16384) out.write(b, 0, n);
        in.close();
      }
      return decide(code, out.toString("UTF-8"));
    } catch (Exception e) {
      return Today.UNKNOWN;
    } finally {
      if (h != null) h.disconnect();
    }
  }

  /** The alarm went off: ask the bot, then show the notification unless today's Daily is finished. */
  static void checkThenShow(Context c, BroadcastReceiver.PendingResult done) {
    new Thread(() -> {
      try {
        Today t = ask(c);
        Log.i("armeniabot", "Daily reminder: today = " + t);
        if (t != Today.DONE) show(c, t == Today.STARTED);
      } finally {
        if (done != null) done.finish();
      }
    }, "daily-reminder").start();
  }

  static void show(Context c, boolean started) {
    if (Build.VERSION.SDK_INT >= 26) {
      NotificationManager nm = c.getSystemService(NotificationManager.class);
      if (nm != null && nm.getNotificationChannel(CHANNEL) == null) {
        NotificationChannel ch = new NotificationChannel(CHANNEL, "Daily reminder", NotificationManager.IMPORTANCE_DEFAULT);
        ch.setDescription("ArmeniamonDaily, at the time you picked in SETTINGS");
        nm.createNotificationChannel(ch);
      }
    }
    if (!allowed(c)) return;
    Intent open = new Intent(c, MainActivity.class).putExtra(MainActivity.EXTRA_OPEN, "daily")
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
    PendingIntent tap = PendingIntent.getActivity(c, 2, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    NotificationCompat.Builder b = new NotificationCompat.Builder(c, CHANNEL)
        .setSmallIcon(R.drawable.ic_notify)
        .setColor(0xFFE0B45A)
        .setContentTitle("ArmeniamonDaily")
        .setContentText(started ? "Your battle is still going. Tap to finish it." : "You haven't played today's battle yet. Tap to play.")
        .setContentIntent(tap)
        .setAutoCancel(true)
        .setCategory(NotificationCompat.CATEGORY_REMINDER)
        .setPriority(NotificationCompat.PRIORITY_DEFAULT);
    try { NotificationManagerCompat.from(c).notify(1, b.build()); } catch (SecurityException ignored) { /* not allowed */ }
  }
}
