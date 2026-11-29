#!/usr/bin/env bash
# Builds installer/build/BAC-Setup-<version>.exe (needs makensis; downloads node.exe once).
set -euo pipefail
cd "$(dirname "$0")"
ROOT=..
VERSION=$(node -p "require('$ROOT/package.json').version")
NODE_VERSION=v22.23.5

mkdir -p build/runtime
if [ ! -f build/runtime/node.exe ]; then
  curl -sSL -o build/node.zip "https://nodejs.org/dist/$NODE_VERSION/node-$NODE_VERSION-win-x64.zip"
  expected=$(curl -sSL "https://nodejs.org/dist/$NODE_VERSION/SHASUMS256.txt" | grep "win-x64.zip" | cut -d' ' -f1)
  echo "$expected  build/node.zip" | sha256sum -c -
  unzip -q -j -o build/node.zip "node-$NODE_VERSION-win-x64/node.exe" "node-$NODE_VERSION-win-x64/LICENSE" -d build/runtime
  rm build/node.zip
fi

# Stage the app files (no git, data, build tools or Android sources).
rm -rf build/app && mkdir -p build/app
cp $ROOT/server.js $ROOT/package.json $ROOT/*.html $ROOT/*.css $ROOT/mobile.js $ROOT/staff.js $ROOT/app.js \
   $ROOT/local-sync.js "$ROOT/bac - logo.png" build/app/
cp -r $ROOT/lib $ROOT/assets build/app/
mkdir -p build/app/downloads && cp $ROOT/downloads/*.apk build/app/downloads/
mkdir -p "build/app/BAC DRINKS"
find "$ROOT/BAC DRINKS" -maxdepth 1 -type f -exec cp {} "build/app/BAC DRINKS/" \;

makensis -V2 -DVERSION="$VERSION" bac-setup.nsi
ls -la build/*.exe
