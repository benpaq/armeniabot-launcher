package com.armeniabot.activities;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONException;
import org.json.JSONObject;

/** The app's own settings, shown in the library's SETTINGS (the same box as the PC app's). */
final class Settings {
  static final String SHOW_UNPORTED = "showUnported";
  static final String REMINDER = "dailyReminder";
  static final String REMINDER_TIME = "dailyReminderTime";
  static final String DEFAULT_TIME = "18:00";

  private Settings() {}

  private static SharedPreferences prefs(Context c) {
    return c.getSharedPreferences("settings", Context.MODE_PRIVATE);
  }

  static boolean showUnported(Context c) { return prefs(c).getBoolean(SHOW_UNPORTED, true); }
  static boolean reminderOn(Context c) { return prefs(c).getBoolean(REMINDER, false); }
  static String reminderTime(Context c) {
    String t = prefs(c).getString(REMINDER_TIME, DEFAULT_TIME);
    return validTime(t) ? t : DEFAULT_TIME;
  }

  static boolean validTime(Object v) {
    if (!(v instanceof String)) return false;
    String s = (String) v;
    if (!s.matches("\\d\\d:\\d\\d")) return false;
    int h = Integer.parseInt(s.substring(0, 2)), m = Integer.parseInt(s.substring(3));
    return h < 24 && m < 60;
  }

  static JSONObject all(Context c) {
    JSONObject o = new JSONObject();
    try {
      o.put(SHOW_UNPORTED, showUnported(c));
      o.put(REMINDER, reminderOn(c));
      o.put(REMINDER_TIME, reminderTime(c));
    } catch (JSONException ignored) { /* can't happen */ }
    return o;
  }

  /** Only the known keys, each with its own type; gives back every setting. */
  static JSONObject set(Context c, String key, Object value) {
    SharedPreferences.Editor e = prefs(c).edit();
    if ((SHOW_UNPORTED.equals(key) || REMINDER.equals(key)) && value instanceof Boolean) e.putBoolean(key, (Boolean) value);
    else if (REMINDER_TIME.equals(key) && validTime(value)) e.putString(key, (String) value);
    else return all(c);
    e.apply();
    return all(c);
  }
}
