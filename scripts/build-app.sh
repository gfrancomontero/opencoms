#!/bin/bash
# Build OpenComs.app: the Swift menu-bar app + helper, the web UI, and the server sources.
#
#   ./scripts/build-app.sh                 # ad-hoc signed (you re-grant Full Disk Access after each rebuild)
#   SIGN_IDENTITY="OpenComs Local" ./scripts/build-app.sh   # stable signature: the grant survives rebuilds
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/build/OpenComs.app"
SIGN_IDENTITY="${SIGN_IDENTITY:--}"
VERSION="$(node -p "require('$ROOT/package.json').version")"

step() { printf '\n\033[1;36m▸ %s\033[0m\n' "$1"; }

step "Installing JavaScript dev dependencies"
[ -d "$ROOT/node_modules" ] || npm --prefix "$ROOT" install --no-fund --no-audit

step "Building the interface"
npm --prefix "$ROOT" run build:web --silent

step "Building the Mac app and helper (Swift)"
swift build -c release --package-path "$ROOT/native"
BIN="$(swift build -c release --package-path "$ROOT/native" --show-bin-path)"

step "Assembling OpenComs.app"
rm -rf "$OUT"
mkdir -p "$OUT/Contents/MacOS" "$OUT/Contents/Resources/server"
cp "$BIN/OpenComs" "$BIN/opencoms-helper" "$OUT/Contents/MacOS/"
cp -R "$ROOT/server/src" "$OUT/Contents/Resources/server/src"
cp "$ROOT/server/package.json" "$OUT/Contents/Resources/server/"
cp -R "$ROOT/web/dist" "$OUT/Contents/Resources/web"

cat > "$OUT/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>com.opencoms.app</string>
  <key>CFBundleName</key><string>OpenComs</string>
  <key>CFBundleDisplayName</key><string>OpenComs</string>
  <key>CFBundleExecutable</key><string>OpenComs</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${VERSION}</string>
  <key>CFBundleVersion</key><string>${VERSION}</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>LSUIElement</key><true/>
  <key>LSApplicationCategoryType</key><string>public.app-category.productivity</string>
  <key>NSHumanReadableCopyright</key><string>MIT License. Runs entirely on this Mac.</string>
  <key>NSDesktopFolderUsageDescription</key><string>OpenComs tidies the files on your Desktop.</string>
  <key>NSDocumentsFolderUsageDescription</key><string>OpenComs learns how you file things in Documents.</string>
  <key>NSDownloadsFolderUsageDescription</key><string>OpenComs files what you download.</string>
</dict>
</plist>
PLIST

step "Signing (${SIGN_IDENTITY})"
codesign --force --sign "$SIGN_IDENTITY" --identifier com.opencoms.helper "$OUT/Contents/MacOS/opencoms-helper"
codesign --force --sign "$SIGN_IDENTITY" --identifier com.opencoms.app "$OUT"
codesign --verify --strict "$OUT"

printf '\n\033[1;32m✓ Built %s\033[0m\n' "$OUT"
