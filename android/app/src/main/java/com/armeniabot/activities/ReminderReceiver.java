package com.armeniabot.activities;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** The Daily reminder's alarm (it only shows when today's Daily isn't finished: Reminder.checkThenShow), and Android's own "the phone restarted / the app was updated / the clock changed". */
public class ReminderReceiver extends BroadcastReceiver {
  @Override
  public void onReceive(Context c, Intent intent) {
    Reminder.schedule(c);     // the next one
    // due: ask the bot whether today's Daily is finished (a network call, so off the main thread), then show it or not
    if (Reminder.ACTION.equals(intent.getAction()) && Settings.reminderOn(c)) Reminder.checkThenShow(c.getApplicationContext(), goAsync());
  }
}
