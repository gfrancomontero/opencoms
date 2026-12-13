#!/bin/bash
# Build a self-contained OpenComs.app: the Swift menu-bar app and helper, the web UI, the server
# sources, and the official Node.js and Ollama runtimes (Apple Silicon). Nothing else needs to be
# installed on the Mac that runs it.
#
#   ./scripts/build-app.sh                                   # ad-hoc signed
#   SIGN_IDENTITY="OpenComs Local" ./scripts/build-app.sh    # stable signature: Full Disk Access survives rebuilds
#   INCLUDE_MLX=1 ./scripts/build-app.sh                     # also bundle Ollama's MLX engine (+400 MB)
#
# Building needs Xcode (or its Command Line Tools) and Node.js; running the result needs neither.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/build/OpenComs.app"
SIGN_IDENTITY="${SIGN_IDENTITY:--}"
VERSION="$(node -p "require('$ROOT/package.json').version")"

step() { printf '\n\033[1;36m▸ %s\033[0m\n' "$1"; }

# Copy a Mach-O file keeping only its Apple Silicon slice (the publisher's signature stays valid).
copy_arm64() {
  if lipo -archs "$1" 2>/dev/null | grep -qw x86_64 && lipo -archs "$1" | grep -qw arm64; then
    lipo -thin arm64 "$1" -output "$2"
  else
    cp "$1" "$2"
  fi
}

step "Fetching the newest Node.js and Ollama"
RUNTIMES="$("$ROOT/scripts/fetch-runtimes.sh")"
NODE_DIR="$(sed -n 1p <<<"$RUNTIMES")"
OLLAMA_DIR="$(sed -n 2p <<<"$RUNTIMES")"
printf '  %s\n  %s\n' "$(basename "$NODE_DIR")" "$(basename "$OLLAMA_DIR")"

step "Installing JavaScript dev dependencies"
[ -x "$ROOT/node_modules/.bin/vite" ] || npm --prefix "$ROOT" install --no-fund --no-audit

step "Building the interface"
npm --prefix "$ROOT" run build:web --silent

step "Building the Mac app and helper (Swift)"
swift build -c release --package-path "$ROOT/native"
BIN="$(swift build -c release --package-path "$ROOT/native" --show-bin-path)"

step "Drawing the app icon"
ICONSET="$ROOT/build/AppIcon.iconset"
rm -rf "$ICONSET"
swift "$ROOT/scripts/make-icon.swift" "$ICONSET" >/dev/null

step "Assembling OpenComs.app"
rm -rf "$OUT"
C="$OUT/Contents"
mkdir -p "$C/MacOS" "$C/Helpers/ollama" "$C/Resources/server" "$C/Resources/licenses"
cp "$BIN/OpenComs" "$BIN/opencoms-helper" "$C/MacOS/"
iconutil -c icns "$ICONSET" -o "$C/Resources/AppIcon.icns"
cp -R "$ROOT/server/src" "$C/Resources/server/src"
cp "$ROOT/server/package.json" "$C/Resources/server/"
cp -R "$ROOT/web/dist" "$C/Resources/web"

# Node.js: one binary.
cp "$NODE_DIR/bin/node" "$C/Helpers/node"
cp "$NODE_DIR/LICENSE" "$C/Resources/licenses/Node.js-LICENSE"

# Ollama: the engine and the llama.cpp server it runs GGUF models (Gemma, Qwen) with.
# The release also carries Intel-only libraries, which an Apple Silicon Mac never loads, and the
# libraries for Ollama's separate MLX engine (~400 MB), which OpenComs' models don't use.
# INCLUDE_MLX=1 keeps those, for MLX-format models.
copy_arm64 "$OLLAMA_DIR/ollama" "$C/Helpers/ollama/ollama"
copy_arm64 "$OLLAMA_DIR/llama-server" "$C/Helpers/ollama/llama-server"
[ "${INCLUDE_MLX:-0}" = 1 ] && for d in "$OLLAMA_DIR"/mlx_metal_*; do
  mkdir -p "$C/Helpers/ollama/$(basename "$d")"
  for f in "$d"/*; do
    case "$f" in
      *.dylib) copy_arm64 "$f" "$C/Helpers/ollama/$(basename "$d")/$(basename "$f")" ;;
      *) cp "$f" "$C/Helpers/ollama/$(basename "$d")/" ;;
    esac
  done
done
for f in "$OLLAMA_DIR"/*LICENSE*; do cp "$f" "$C/Resources/licenses/Ollama-$(basename "$f")"; done

cat > "$C/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>com.opencoms.app</string>
  <key>CFBundleName</key><string>OpenComs</string>
  <key>CFBundleDisplayName</key><string>OpenComs</string>
  <key>CFBundleExecutable</key><string>OpenComs</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${VERSION}</string>
  <key>CFBundleVersion</key><string>${VERSION}</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>LSArchitecturePriority</key><array><string>arm64</string></array>
  <key>LSRequiresNativeExecution</key><true/>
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
# Node.js and Ollama keep their publishers' signatures; only our own code is signed here.
codesign --force --sign "$SIGN_IDENTITY" --identifier com.opencoms.helper "$C/MacOS/opencoms-helper"
codesign --force --sign "$SIGN_IDENTITY" --identifier com.opencoms.app "$OUT"
codesign --verify --strict --deep "$OUT"

printf '\n\033[1;32m✓ Built %s (%s)\033[0m\n' "$OUT" "$(du -sh "$OUT" | cut -f1)"
