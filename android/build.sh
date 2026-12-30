#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
mkdir -p output
# Keep the previous installable APK intact until the new one passes every check.
stage=$(mktemp -d output/.apk-build.XXXXXXXX)
trap 'rm -rf "$stage"' EXIT
apk="$stage/Vave.apk"
bash android/build-media.sh "$stage"
python3 -B android/pack.py "$apk" "$stage/classes.dex"
key=output/debug.p12
if [ ! -f "$key" ]; then
  keytool -genkeypair -alias vave -keystore "$key" -storepass android -keyalg RSA -keysize 2048 -validity 3650 -dname "CN=Vave Debug"
fi
if command -v apksigner >/dev/null; then
  apksigner sign --ks "$key" --ks-key-alias vave --ks-pass pass:android --v1-signing-enabled false --v2-signing-enabled true --v3-signing-enabled false "$apk"
else
  java android/SignV2.java "$key" "$apk"
fi
python3 -B android/check.py "$apk"
if command -v apksigner >/dev/null; then
  apksigner verify --verbose "$apk"
fi
mv -f "$apk" output/Vave.apk
rm -f output/Vave-*.apk
echo "Updated output/Vave.apk"
