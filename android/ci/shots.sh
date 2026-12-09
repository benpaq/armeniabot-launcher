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
# Procedural Crystal's native port: LÖVE in the app, the game's files from the bot, a made-up pass (so no save from the
# bot: after 70 s the game plays this phone's own copy) and no ROM: it stops at its ROM screen
adb logcat -c
adb shell am start -n $PKG/.MainActivity --es test_crystal 123456789012345678.test
sleep 25
shot 06-crystal-downloading
sleep 90
shot 07-crystal-rom-screen
adb shell dumpsys activity activities | grep -E "LoveActivity|PickActivity" | head -5
# its button opens Android's file picker
adb shell wm size
SIZE=$(adb shell wm size | grep -o '[0-9]*x[0-9]*' | tail -1)
W=${SIZE%x*}; H=${SIZE#*x}
adb shell input tap $((W * 35 / 100)) $((H * 595 / 1000))
sleep 5
shot 07b-crystal-rom-picker
adb shell input keyevent KEYCODE_BACK
sleep 4
shot 07c-back-in-the-game
adb logcat -d | grep -iE "armeniabot|love|SDL|crystal" | grep -viE "chatty" | tail -120
adb shell am start -n $PKG/.MainActivity
sleep 5
shot 08-library-again
# the update offer: an older build (1) of the same app sees this one
if [ "$RUN" -gt 1 ]; then
  adb uninstall $PKG
  adb install old-build-1.apk
  adb shell am start -W -n $PKG/.MainActivity
  sleep 30
  shot 03-update-offer
  adb shell appops set $PKG REQUEST_INSTALL_PACKAGES allow
  press "Install"
  sleep 2
  shot 04-downloading
  sleep 25
  shot 05-android-installer
fi
adb logcat -d | grep -iE "armeniabot|CONSOLE|AndroidRuntime|Killing" | tail -80
