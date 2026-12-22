#!/bin/bash
# The emulator run (android.yml): install, open, screenshots printed into the log as base64 between markers
# (===SHOT name=== ... ===END===), so they can be read without downloading artifacts.
RUN="$1"; PKG=com.armeniabot.activities
mkdir -p shots
shot() {
  adb exec-out screencap -p > "shots/$1.png"
  python3 - "shots/$1.png" <<'PY' || true
import sys, base64, zlib, struct
p = sys.argv[1]; d = open(p, 'rb').read()
print('===SHOT %s===' % p.split('/')[-1])
s = base64.b64encode(d).decode()
for i in range(0, len(s), 60000): print(s[i:i+60000])
print('===END===')
PY
}
tap_text() {   # tap the first view whose text is $1 (uiautomator)
  adb shell uiautomator dump /sdcard/u.xml >/dev/null 2>&1; adb pull /sdcard/u.xml u.xml >/dev/null 2>&1
  python3 - "$1" <<'PY'
import sys, re
t = open('u.xml', encoding='utf-8', errors='replace').read()
for m in re.finditer(r'<node [^>]*>', t):
    n = m.group(0)
    if re.search(r'(text|content-desc)="%s"' % re.escape(sys.argv[1]), n, re.I):
        b = re.search(r'bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"', n)
        if b:
            x1, y1, x2, y2 = map(int, b.groups()); print((x1 + x2) // 2, (y1 + y2) // 2); break
PY
}
press() { XY=$(tap_text "$1"); echo "tap '$1' at $XY"; [ -n "$XY" ] && adb shell input tap $XY; }

adb shell settings put system screen_off_timeout 1800000
adb install -r armeniabot-Activities.apk
adb shell pm grant $PKG android.permission.POST_NOTIFICATIONS
sleep 20     # (the emulator settles first)
adb shell am start -W -n $PKG/.MainActivity
sleep 40
shot 01-open
adb shell dumpsys package $PKG | grep -E "versionCode|versionName" | head -2
# Discord's sign-in, inside the app
press "Sign in with Discord"
sleep 12
shot 01b-discord-sign-in
adb shell input keyevent KEYCODE_BACK
sleep 5
# the Daily reminder, as it shows
adb shell am start -n $PKG/.MainActivity --ez test_reminder true
sleep 4
adb shell cmd statusbar expand-notifications
sleep 3
shot 02-reminder
adb shell cmd statusbar collapse
sleep 1
# the real reminder path: ask the bot whether today's Daily is finished first (not signed in here: it can't tell, so it shows)
adb shell am start -n $PKG/.MainActivity --ez test_reminder_check true
sleep 10
adb logcat -d | grep "Daily reminder: today" | tail -3
adb shell cmd statusbar expand-notifications
sleep 3
shot 02b-reminder-after-asking-the-bot
adb shell cmd statusbar collapse
sleep 1
# the file picker with a ROM input like the games' (accept=".gba"): Android's picker must let the .gba be chosen
head -c 1048576 /dev/urandom > boundless-test.gba
adb push boundless-test.gba /sdcard/Download/boundless-test.gba
adb shell content call --uri content://media --method scan_volume --arg external_primary >/dev/null 2>&1 || true
adb shell am start -n $PKG/.MainActivity --ez test_picker true
sleep 5
shot 06-picker-test-page
press "Choose ROM"
sleep 6
shot 07-android-file-picker
if [ -z "$(tap_text boundless-test.gba)" ]; then press "Show roots"; sleep 2; press "Downloads"; sleep 4; shot 07b-downloads; fi
press "boundless-test.gba"
sleep 6
shot 08-picked
adb logcat -d | grep "PICKER TEST" | tail -2
# Procedural Crystal's native port: LÖVE in the app, the game's files from the bot, a made-up pass (so no save from the
# bot: after 70 s the game plays this phone's own copy) and no ROM: it stops at its ROM screen
adb logcat -c
adb shell am start -n $PKG/.MainActivity --es test_crystal 123456789012345678.test
sleep 25
shot 09-crystal-downloading
sleep 90
shot 10-crystal-rom-screen
adb shell dumpsys activity activities | grep -E "LoveActivity|PickActivity" | head -5
# its button opens Android's file picker; in it, a made-up .gbc: the game must turn it down with a message
head -c 2097152 /dev/urandom > crystal-test.gbc
adb push crystal-test.gbc /sdcard/Download/crystal-test.gbc
adb shell content call --uri content://media --method scan_volume --arg external_primary >/dev/null 2>&1 || true
adb shell wm size
SIZE=$(adb shell wm size | grep -o '[0-9]*x[0-9]*' | tail -1)
W=${SIZE%x*}; H=${SIZE#*x}
adb shell input tap $((W * 35 / 100)) $((H * 595 / 1000))
sleep 5
shot 11-crystal-rom-picker
if [ -z "$(tap_text crystal-test.gbc)" ]; then press "Show roots"; sleep 2; press "Downloads"; sleep 4; fi
press "crystal-test.gbc"
sleep 6
shot 12-crystal-not-a-rom
adb logcat -d | grep -iE "armeniabot|love|SDL|crystal" | grep -viE "chatty" | tail -120
adb shell am start -n $PKG/.MainActivity
sleep 5
shot 13-library-again
# ---- home screen shortcuts for each game (Shortcuts.java). Gold Guy Drop's cover handed to the app as if the bot had
# sent it (the emulator isn't signed in, so no /api/state covers); Daily and PVP Battles keep their lettered icons.
read W H < <(adb shell wm size | grep -oE '[0-9]+x[0-9]+' | tail -1 | tr x ' ')
echo "screen $W x $H"
adb shell am start -n $PKG/.MainActivity --es test_art "drop:$(base64 -w0 android/ci/drop-cover.jpg)"
sleep 4
adb shell dumpsys shortcut | grep -E "ShortcutInfo \{id=game-" | head -10
# long-press the app's icon (in the all-apps list): every game ready here
adb shell input keyevent KEYCODE_HOME
sleep 2
adb shell input swipe $((W / 2)) $((H * 9 / 10)) $((W / 2)) $((H / 5)) 300
sleep 3
XY=$(tap_text "armeniabot Activities")
echo "app icon at $XY"
if [ -n "$XY" ]; then
  set -- $XY
  adb shell input swipe $1 $2 $1 $2 1600
  sleep 2
  shot 21-long-press-app-icon
fi
adb shell input keyevent KEYCODE_BACK
adb shell input keyevent KEYCODE_HOME
sleep 2
# the library's "Add to home screen": Android's own box
adb shell am start -n $PKG/.MainActivity --es test_pin drop --es test_pin_title "'Gold Guy Drop'"
sleep 5
shot 22-add-to-home-screen-box
press "Add to home screen" || true
sleep 3
adb shell input keyevent KEYCODE_HOME
sleep 3
shot 23-home-screen-with-shortcut
adb shell dumpsys shortcut | grep -E "game-drop" | head -5
# tap it: the app opens straight into Gold Guy Drop (not signed in here, so the library's sign-in shows after a moment)
adb shell am force-stop $PKG
sleep 1
press "Gold Guy Drop"
sleep 3
shot 24-opening-from-shortcut
sleep 12
shot 25-after-opening
adb logcat -d | grep -iE "shortcut" | tail -10
# the update offer: an older build (1) of the same app sees this one
if [ "$RUN" -gt 1 ]; then
  adb uninstall $PKG
  adb install old-build-1.apk
  adb shell am start -W -n $PKG/.MainActivity
  sleep 30
  shot 03-update-offer
  adb logcat -d | grep "updates: " | tail -5
  adb shell appops set $PKG REQUEST_INSTALL_PACKAGES allow
  press "Install"
  sleep 2
  shot 04-downloading
  sleep 25
  shot 05-android-installer
fi
adb logcat -d | grep -iE "armeniabot|CONSOLE|AndroidRuntime|Killing" | tail -80
