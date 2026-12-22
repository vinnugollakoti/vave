#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
mkdir -p output
python3 -B android/pack.py
key=output/debug.p12
if [ ! -f "$key" ]; then
  keytool -genkeypair -alias vave -keystore "$key" -storepass android -keyalg RSA -keysize 2048 -validity 3650 -dname "CN=Vave Debug"
fi
if command -v apksigner >/dev/null; then
  apksigner sign --ks "$key" --ks-key-alias vave --ks-pass pass:android --v1-signing-enabled false --v2-signing-enabled true --v3-signing-enabled false output/Vave.apk
else
  java android/SignV2.java "$key" output/Vave.apk
fi
python3 -B android/check.py
if command -v apksigner >/dev/null; then
  apksigner verify --verbose output/Vave.apk
fi
