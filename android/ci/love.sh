#!/bin/bash
# LÖVE 11.5 for Android, the engine the app's native ports run on (Procedural Crystal first, 2026-12-09), built from
# LÖVE's own Android source (github.com/love2d/love-android, tag 11.5a, zlib licence) into android/app/libs/love.aar.
# android.yml runs this only when its cache has no copy for this file's hash (the native build takes a while).
# Two changes to upstream, both in love/build.gradle: the release library isn't minified (the app subclasses its
# GameActivity and SDL's native code calls its Java methods by name), and it also builds x86_64 (emulators, Chromebooks).
#   bash android/ci/love.sh <where the .aar goes>
set -euo pipefail
TAG=11.5a
COMMIT=55feb38f            # (what 11.5a is: checked, so a moved tag can't slip in something else)
DEST="$(realpath -m "$1")"
WORK="${RUNNER_TEMP:-/tmp}/love-android"
rm -rf "$WORK"
git clone -q --depth 1 --branch "$TAG" --recurse-submodules --shallow-submodules https://github.com/love2d/love-android "$WORK"
cd "$WORK"
git rev-parse HEAD | grep -q "^$COMMIT" || { echo "love-android $TAG is not $COMMIT"; exit 1; }
sed -i "s/abiFilters 'armeabi-v7a', 'arm64-v8a'$/abiFilters 'armeabi-v7a', 'arm64-v8a', 'x86_64'/" love/build.gradle
sed -i 's/minifyEnabled true/minifyEnabled false/' love/build.gradle
grep -q "'arm64-v8a', 'x86_64'" love/build.gradle || { echo "abiFilters not patched"; exit 1; }
SDKM="${ANDROID_HOME:-$ANDROID_SDK_ROOT}/cmdline-tools/latest/bin/sdkmanager"
set +o pipefail          # (yes ends on a broken pipe once the licences are taken)
yes 2>/dev/null | "$SDKM" --install "ndk;25.2.9519653" | tail -3
set -o pipefail
NDK="${ANDROID_HOME:-$ANDROID_SDK_ROOT}/ndk/25.2.9519653"
[ -x "$NDK/ndk-build" ] || { echo "NDK 25.2.9519653 is missing"; exit 1; }
chmod +x gradlew
./gradlew --no-daemon -q :love:assembleNormalRelease
mkdir -p "$(dirname "$DEST")"
cp love/build/outputs/aar/love-normal-release.aar "$DEST"
cp license.txt "$(dirname "$DEST")/love-license.txt"
unzip -l "$DEST" | grep -E "jni/.*\.so$"
