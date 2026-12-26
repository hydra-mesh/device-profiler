#!/usr/bin/env bash
set -euo pipefail
out=$(mktemp -d)
tools="$ANDROID_HOME/build-tools/35.0.0"
platform="$ANDROID_HOME/platforms/android-35/android.jar"
mkdir -p "$out/classes" reports
javac --release 11 -classpath "$platform" -d "$out/classes" tests/android/Probe.java
"$tools/d8" --lib "$platform" --min-api 29 --output "$out" "$out"/classes/mesh/profiler/test/*.class
"$tools/aapt" package -M tests/android/AndroidManifest.xml -I "$platform" -F "$out/base.apk"
(cd "$out" && zip -q base.apk classes.dex)
"$tools/zipalign" 4 "$out/base.apk" "$out/app.apk"
keytool -genkeypair -keystore "$out/test.jks" -storepass ephemeral -keypass ephemeral \
  -alias test -keyalg RSA -validity 2 -dname CN=Test
"$tools/apksigner" sign --ks "$out/test.jks" --ks-pass pass:ephemeral "$out/app.apk"
node scripts/serve.mjs . 4173 &
server=$!
trap 'kill "$server" || true; adb reverse --remove tcp:4173 || true' EXIT
adb reverse tcp:4173 tcp:4173
adb install -r "$out/app.apk"
adb logcat -c
adb shell am start -W -n mesh.profiler.test/.Probe
for attempt in {1..120}; do
  adb logcat -d -s HydraProbe:I AndroidRuntime:E > reports/android.log
  if grep -q SPIKE_OK reports/android.log; then grep SPIKE_OK reports/android.log; exit 0; fi
  if grep -qE 'SPIKE_FAILED|FATAL EXCEPTION' reports/android.log; then break; fi
  sleep 1
done
tail -40 reports/android.log
exit 1
