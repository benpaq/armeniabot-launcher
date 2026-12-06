package com.armeniabot.activities;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** The Daily reminder's alarm, and Android's own "the phone restarted / the app was updated / the clock changed". */
public class ReminderReceiver extends BroadcastReceiver {
  @Override
  public void onReceive(Context c, Intent intent) {
    if (Reminder.ACTION.equals(intent.getAction()) && Settings.reminderOn(c)) Reminder.show(c);
    Reminder.schedule(c);     // the next one
  }
}
