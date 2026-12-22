#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
mkdir -p output
python3 android/pack.py
key=output/debug.p12
if [ ! -f "$key" ]; then
  keytool -genkeypair -alias vave -keystore "$key" -storepass android -keyalg RSA -keysize 2048 -validity 3650 -dname "CN=Vave Debug"
fi
jarsigner -sigalg SHA256withRSA -digestalg SHA-256 -keystore "$key" -storepass android output/Vave.apk vave
jarsigner -verify output/Vave.apk
python3 android/check.py
