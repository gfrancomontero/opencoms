#!/bin/bash
# Build OpenComs.app and pack it into a disk image: open it, drag OpenComs onto Applications.
#
#   ./scripts/build-dmg.sh        # → build/OpenComs-<version>.dmg
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VERSION="$(node -p "require('$ROOT/package.json').version")"
DMG="$ROOT/build/OpenComs-$VERSION.dmg"
STAGE="$ROOT/build/dmg"

"$ROOT/scripts/build-app.sh"

printf '\n\033[1;36m▸ %s\033[0m\n' "Packing the disk image"
rm -rf "$STAGE" "$DMG"
mkdir -p "$STAGE"
cp -R "$ROOT/build/OpenComs.app" "$STAGE/"
ln -s /Applications "$STAGE/Applications"
cp "$ROOT/build/OpenComs.app/Contents/Resources/AppIcon.icns" "$STAGE/.VolumeIcon.icns"
hdiutil create -quiet -volname "OpenComs" -srcfolder "$STAGE" -fs APFS -format ULFO -ov "$DMG"
rm -rf "$STAGE"

printf '\n\033[1;32m✓ %s (%s)\033[0m\n' "$DMG" "$(du -h "$DMG" | cut -f1)"
