#!/bin/bash
# Compile the MediaSession and Custom Tabs adapters. Keep SDK tools out of the APK and git.
set -eu
stage=$1
cache="${XDG_CACHE_HOME:-$HOME/.cache}/vave-android"
mkdir -p "$cache" "$stage/classes"
verified() {
  [ -s "$1" ] && [ "$(shasum -a 256 "$1" | cut -d' ' -f1)" = "$2" ]
}
platform=d9eb9da824d9e247a352f570f01e1169e725b2954bca9e283a71786c59b59f9a
compiler=6f0c51d85f266ffdd6e428cc384bc83ece01ade6b3a5fbebbb2fefa4858fc78b
if ! verified "$cache/android.jar" "$platform"; then
  curl -fsSL --retry 2 https://dl.google.com/android/repository/platform-36_r02.zip -o "$stage/platform.zip"
  verified "$stage/platform.zip" 37607369a28c5b640b3a7998868d45898ebcb777565a0e85f9acf36f29631d2e
  unzip -p "$stage/platform.zip" '*/android.jar' > "$stage/android.jar"
  verified "$stage/android.jar" "$platform"
  mv "$stage/android.jar" "$cache/android.jar"
fi
if ! verified "$cache/r8.jar" "$compiler"; then
  curl -fsSL --retry 2 https://storage.googleapis.com/r8-releases/raw/8.11.18/r8.jar -o "$stage/r8.jar"
  verified "$stage/r8.jar" "$compiler"
  mv "$stage/r8.jar" "$cache/r8.jar"
fi
javac --release 8 -cp "$cache/android.jar" -d "$stage/classes" android/NetflixControls.java android/BrowserTab.java android/PageBrowser.java android/VoicePermissions.java
java -cp "$cache/r8.jar" com.android.tools.r8.D8 --min-api 26 --lib "$cache/android.jar" \
  --output "$stage" "$stage"/classes/app/vave/*.class
