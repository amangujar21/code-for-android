#!/usr/bin/env bash
# spike.sh preset <name> | cmd '<script>' | send '<line>'   [timeout seconds]
# Starts it in the spike app, then prints the app's log from that point until "[exit" or the timeout.
ADB="$LOCALAPPDATA/Android/Sdk/platform-tools/adb.exe"; export MSYS_NO_PATHCONV=1 ANDROID_SERIAL=${ANDROID_SERIAL:-192.168.0.173:42647}
"$ADB" devices | grep -q "^$ANDROID_SERIAL[[:space:]]*device" || "$ADB" connect $ANDROID_SERIAL >/dev/null
# Set ANDROID_SERIAL to the phone's current wireless-debugging address (adb mdns services).
kind=$1; arg=$2; timeout=${3:-120}
pkg=dev.amang.codeandroid.spike
logn() { "$ADB" shell "run-as $pkg sh -c 'wc -l < files/spike.log'" 2>/dev/null | tr -d '\r '; }
start=$(logn); start=${start:-0}
# Quote for the device shell: wrap in single quotes, escaping embedded ones.
q=$(printf '%s' "$arg" | sed "s/'/'\\''/g")
"$ADB" shell "am start -n $pkg/.SpikeActivity --es $kind '$q'" >/dev/null
end=$((SECONDS + timeout))
while [ $SECONDS -lt $end ]; do
  sleep 3
  out=$("$ADB" shell "run-as $pkg sh -c 'tail -n +$((start + 1)) files/spike.log'" | tr -d '\r')
  if [ "$kind" = send ] || grep -q '^\[exit' <<<"$out"; then break; fi
done
printf '%s\n' "$out"
