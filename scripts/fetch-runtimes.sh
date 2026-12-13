#!/bin/bash
# Download the official, self-contained Node.js and Ollama builds that ship inside OpenComs.app.
# Always the newest stable release of each, checked against the publisher's SHA-256 list.
# Cached in build/cache; a release is only downloaded once.
#
#   ./scripts/fetch-runtimes.sh            # prints the two folders it prepared
#   NODE_VERSION=v26.15.0 OLLAMA_VERSION=v0.40.22 ./scripts/fetch-runtimes.sh   # pin versions
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CACHE="$ROOT/build/cache"
mkdir -p "$CACHE"

say() { printf '  %s\n' "$1" >&2; }
fetch() { curl -fL --retry 3 --connect-timeout 20 -o "$2" "$1"; }
sha_ok() { # sha_ok <file> <expected-hex>
  [ "$(shasum -a 256 "$1" | awk '{print $1}')" = "$2" ]
}

# ---- Node.js (nodejs.org, newest stable, Apple Silicon) ----
if [ -z "${NODE_VERSION:-}" ]; then
  NODE_VERSION="$(curl -fsSL https://nodejs.org/dist/index.json |
    /usr/bin/python3 -c 'import sys,json; print(next(r["version"] for r in json.load(sys.stdin) if "-" not in r["version"]))')"
fi
NODE_DIR="$CACHE/node-$NODE_VERSION"
if [ ! -x "$NODE_DIR/bin/node" ]; then
  say "Downloading Node.js $NODE_VERSION"
  TARBALL="node-$NODE_VERSION-darwin-arm64.tar.gz"
  TMP="$(mktemp -d "$CACHE/tmp.XXXX")"
  fetch "https://nodejs.org/dist/$NODE_VERSION/$TARBALL" "$TMP/$TARBALL"
  fetch "https://nodejs.org/dist/$NODE_VERSION/SHASUMS256.txt" "$TMP/SHASUMS256.txt"
  EXPECTED="$(awk -v f="$TARBALL" '$2==f {print $1}' "$TMP/SHASUMS256.txt")"
  sha_ok "$TMP/$TARBALL" "$EXPECTED" || { echo "Node.js checksum mismatch" >&2; exit 1; }
  mkdir -p "$NODE_DIR/bin"
  tar -xzf "$TMP/$TARBALL" -C "$TMP"
  cp "$TMP/node-$NODE_VERSION-darwin-arm64/bin/node" "$NODE_DIR/bin/node"
  cp "$TMP/node-$NODE_VERSION-darwin-arm64/LICENSE" "$NODE_DIR/LICENSE"
  rm -rf "$TMP"
fi

# ---- Ollama (GitHub releases, newest stable, macOS) ----
if [ -z "${OLLAMA_VERSION:-}" ]; then
  OLLAMA_VERSION="$(curl -fsSL https://api.github.com/repos/ollama/ollama/releases/latest |
    /usr/bin/python3 -c 'import sys,json; print(json.load(sys.stdin)["tag_name"])')"
fi
OLLAMA_DIR="$CACHE/ollama-$OLLAMA_VERSION"
if [ ! -x "$OLLAMA_DIR/ollama" ]; then
  say "Downloading Ollama $OLLAMA_VERSION"
  BASE="https://github.com/ollama/ollama/releases/download/$OLLAMA_VERSION"
  TMP="$(mktemp -d "$CACHE/tmp.XXXX")"
  fetch "$BASE/ollama-darwin.tgz" "$TMP/ollama-darwin.tgz"
  fetch "$BASE/sha256sum.txt" "$TMP/sha256sum.txt"
  EXPECTED="$(awk '$2 ~ /ollama-darwin\.tgz$/ {print $1}' "$TMP/sha256sum.txt")"
  sha_ok "$TMP/ollama-darwin.tgz" "$EXPECTED" || { echo "Ollama checksum mismatch" >&2; exit 1; }
  mkdir -p "$OLLAMA_DIR"
  tar -xzf "$TMP/ollama-darwin.tgz" -C "$OLLAMA_DIR"
  rm -rf "$TMP"
fi

echo "$NODE_DIR"
echo "$OLLAMA_DIR"
