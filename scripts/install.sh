#!/bin/bash
# OpenComs installer. Run from a clone of the repository:
#
#   ./scripts/install.sh
#
# Installs or updates Homebrew packages (Node, Ollama), downloads the local AI models,
# builds OpenComs.app into ~/Applications and opens it. The internet is used only here,
# to download software and models; OpenComs itself works offline.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEST="$HOME/Applications/OpenComs.app"
CHAT_MODEL="${OPENCOMS_CHAT_MODEL:-gemma4:12b}"
EMBED_MODEL="${OPENCOMS_EMBED_MODEL:-qwen3-embedding:0.6b}"

bold() { printf '\n\033[1m%s\033[0m\n' "$1"; }
ok() { printf '  \033[32m✓\033[0m %s\n' "$1"; }
warn() { printf '  \033[33m!\033[0m %s\n' "$1"; }
die() { printf '  \033[31m✗\033[0m %s\n' "$1"; exit 1; }

[ "$(uname -s)" = "Darwin" ] || die "OpenComs runs on macOS only."
MACOS_MAJOR="$(sw_vers -productVersion | cut -d. -f1)"
[ "$MACOS_MAJOR" -ge 14 ] || die "OpenComs needs macOS 14 (Sonoma) or newer."

bold "1/5  System tools"
if ! command -v brew >/dev/null 2>&1; then
  warn "Homebrew is not installed. Installing it (it will ask for your password)…"
  /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
  eval "$(/opt/homebrew/bin/brew shellenv 2>/dev/null || /usr/local/bin/brew shellenv)"
fi
ok "Homebrew $(brew --version | head -1 | cut -d' ' -f2)"
xcode-select -p >/dev/null 2>&1 || die "Xcode Command Line Tools are needed to build the app: run  xcode-select --install  and try again."
ok "Xcode tools at $(xcode-select -p)"

bold "2/5  Node.js and Ollama (latest)"
brew update --quiet
for pkg in node ollama; do
  if brew list --versions "$pkg" >/dev/null 2>&1; then
    brew upgrade "$pkg" 2>/dev/null || true
  else
    brew install "$pkg"
  fi
  ok "$pkg $(brew list --versions "$pkg" | awk '{print $NF}')"
done
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
[ "$NODE_MAJOR" -ge 24 ] || die "Node 24 or newer is needed (found $(node -v))."

bold "3/5  Local AI models"
if ! curl -fsS http://127.0.0.1:11434/api/version >/dev/null 2>&1; then
  (OLLAMA_FLASH_ATTENTION=1 OLLAMA_KV_CACHE_TYPE=q8_0 ollama serve >/dev/null 2>&1 &)
  for _ in $(seq 1 30); do curl -fsS http://127.0.0.1:11434/api/version >/dev/null 2>&1 && break; sleep 1; done
fi
# The same weights on Hugging Face, for networks that block Ollama's download servers.
mirror_for() {
  case "$1" in
    gemma4:12b) echo "hf.co/google/gemma-4-12B-it-qat-q4_0-gguf" ;;
    qwen3-embedding:0.6b) echo "hf.co/Qwen/Qwen3-Embedding-0.6B-GGUF:Q8_0" ;;
  esac
}
use_model() { # remember a mirror name in OpenComs' settings: use_model chatModel|embedModel name
  mkdir -p "$HOME/.opencoms"
  node -e 'const fs=require("fs"),f=process.argv[1];let s={};try{s=JSON.parse(fs.readFileSync(f,"utf8"))}catch{};s[process.argv[2]]=process.argv[3];fs.writeFileSync(f,JSON.stringify(s,null,2))' \
    "$HOME/.opencoms/settings.json" "$1" "$2"
}
installed() { ollama list 2>/dev/null | awk 'NR>1 {print $1}' | grep -qx -e "$1" -e "$1:latest"; }
for m in "$EMBED_MODEL" "$CHAT_MODEL"; do
  done_ok=""
  # Already here (under its own name or as the Hugging Face copy): nothing to download.
  if installed "$m"; then ok "$m (already installed)"; continue; fi
  if [ -n "$(mirror_for "$m")" ] && installed "$(mirror_for "$m")"; then ok "$m (already installed from Hugging Face)"; continue; fi
  for attempt in 1 2 3; do
    if ollama pull "$m"; then ok "$m"; done_ok=1; break; fi
    sleep 5
  done
  if [ -z "$done_ok" ] && [ -n "$(mirror_for "$m")" ]; then
    warn "Ollama's servers didn't respond; downloading $m from Hugging Face instead."
    if ollama pull "$(mirror_for "$m")"; then
      ok "$m (from Hugging Face)"; done_ok=1
      if [ "$m" = "$CHAT_MODEL" ]; then use_model chatModel "$(mirror_for "$m")"; else use_model embedModel "$(mirror_for "$m")"; fi
    fi
  fi
  [ -z "$done_ok" ] && warn "Couldn't download $m. Open OpenComs later and press Download on the setup screen."
done

bold "4/5  Building OpenComs.app"
"$ROOT/scripts/build-app.sh"

bold "5/5  Installing"
mkdir -p "$HOME/Applications"
osascript -e 'quit app "OpenComs"' >/dev/null 2>&1 || true
rm -rf "$DEST"
cp -R "$ROOT/build/OpenComs.app" "$DEST"
ok "Installed to $DEST"
open "$DEST"

cat <<'EOF'

  OpenComs is in your menu bar.

  One more step: macOS blocks apps from reading Documents until you allow it.
    System Settings › Privacy & Security › Full Disk Access › turn on OpenComs
    (press + and pick ~/Applications/OpenComs.app if it isn't listed),
    then quit OpenComs from the menu bar and open it again.

EOF
