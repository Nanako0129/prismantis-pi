#!/usr/bin/env bash
#
# prismantis-pi installer for macOS (and Linux updater-only):
#   1. copies the updater into ~/.pi/agent/prismantis-pi-update/update.sh
#   2. writes ~/.pi/agent/prismantis-pi-update/config (repo, node/npm/pi paths)
#   3. runs the updater once with --force (installs the patched npm package globally)
#   4. macOS: installs and loads the hourly launchd agent com.prismantis-pi.auto-update
#
# The patched pi extension (prismantis-pi) calls update.sh --hook from its
# session_start handler, so pi sessions also trigger a throttled update check.
#
# Usage: bash install-prismantis-pi.sh [--with-ffmpeg | --no-ffmpeg] [--uninstall]
#
set -euo pipefail

WITH_FFMPEG="ask"
UNINSTALL=false
for arg in "$@"; do
  case "$arg" in
    --uninstall) UNINSTALL=true ;;
    --with-ffmpeg) WITH_FFMPEG="yes" ;;
    --no-ffmpeg) WITH_FFMPEG="no" ;;
    *) echo "Unknown option: $arg" >&2; exit 1 ;;
  esac
done

REPO="${PRISMANTIS_PI_REPO:-Nanako0129/prismantis-pi}"
LABEL="com.prismantis-pi.auto-update"
STATE_DIR="${HOME}/.pi/agent/prismantis-pi-update"
UPDATER="${STATE_DIR}/update.sh"
CONFIG="${STATE_DIR}/config"
PLIST="${HOME}/Library/LaunchAgents/${LABEL}.plist"
LOG="${HOME}/Library/Logs/prismantis-pi-auto-update.log"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LOCAL_UPDATER="${SCRIPT_DIR}/examples/local-auto-update/update.sh"
LOCAL_PLIST="${SCRIPT_DIR}/examples/local-auto-update/com.prismantis-pi.auto-update.plist"

if [[ "$UNINSTALL" == "true" ]]; then
  if [[ "$(uname -s)" == "Darwin" ]]; then
    launchctl bootout "gui/$(id -u)/${LABEL}" 2>/dev/null || true
    rm -f "$PLIST"
  fi
  rm -rf "$STATE_DIR"
  echo "Removed ${STATE_DIR}${PLIST:+ and ${PLIST}}. The patched pi npm package is left installed; reinstall official @earendil-works/pi-coding-agent to revert."
  exit 0
fi

NODE_BIN="$(command -v node || true)"
NPM_BIN="$(command -v npm || true)"
PI_BIN="$(command -v pi || true)"
[[ -n "$NODE_BIN" && -n "$NPM_BIN" && -n "$PI_BIN" ]] || { echo "Error: node, npm and pi must be on PATH" >&2; exit 1; }
NODE_DIR="$(dirname "$NODE_BIN")"
NPM_DIR="$(dirname "$NPM_BIN")"

mkdir -p "$STATE_DIR" "$(dirname "$LOG")"
if [[ -f "$LOCAL_UPDATER" ]]; then
  cp "$LOCAL_UPDATER" "$UPDATER"
else
  curl -fsSL "https://raw.githubusercontent.com/${REPO}/main/examples/local-auto-update/update.sh" -o "$UPDATER"
fi
chmod 0755 "$UPDATER"

{
  printf 'repo=%s\n' "$REPO"
  printf 'node=%s\n' "$NODE_BIN"
  printf 'npm=%s\n' "$NPM_BIN"
  printf 'pi_bin=%s\n' "$PI_BIN"
} > "$CONFIG"
chmod 0644 "$CONFIG"
chmod 0755 "$UPDATER"

if [[ "$(uname -s)" == "Darwin" ]]; then
  mkdir -p "$(dirname "$PLIST")"
  esc() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }
  PATH_ESCAPED="$(esc "/opt/homebrew/bin:/usr/local/bin:${NODE_DIR}:${NPM_DIR}:/usr/bin:/bin:/usr/sbin:/sbin")"
  HOME_ESCAPED="$(esc "$HOME")"
  if [[ -f "$LOCAL_PLIST" ]]; then
    TPL="$(cat "$LOCAL_PLIST")"
  else
    TPL="$(curl -fsSL "https://raw.githubusercontent.com/${REPO}/main/examples/local-auto-update/com.prismantis-pi.auto-update.plist")"
  fi
  printf '%s\n' "$TPL" | sed -e "s|__HOME__|${HOME_ESCAPED}|g" -e "s|__PATH__|${PATH_ESCAPED}|g" > "$PLIST"
  chmod 0644 "$PLIST"
  launchctl bootout "gui/$(id -u)/${LABEL}" </dev/null 2>/dev/null || true
  launchctl bootstrap "gui/$(id -u)" "$PLIST" </dev/null || { echo "launchctl bootstrap failed" >&2; exit 1; }
fi

install_optional_ffmpeg() {
  if command -v ffmpeg >/dev/null 2>&1; then
    echo "Optional dependency: ffmpeg found ($(command -v ffmpeg))"
    return 0
  fi
  if [[ "$WITH_FFMPEG" == "no" ]]; then
    echo "Optional dependency: ffmpeg not installed (skipped; read_media still works for files <=14 MiB without trimming)."
    return 0
  fi
  local should_install="$WITH_FFMPEG"
  if [[ "$should_install" == "ask" ]]; then
    if [[ -t 0 ]]; then
      printf "Optional dependency ffmpeg (for read_media trimming & >14 MiB audio/video compression) is not installed. Install now? [y/N] "
      read -r answer || answer=""
      case "$answer" in
        [yY]|[yY][eE][sS]) should_install="yes" ;;
        *) should_install="no" ;;
      esac
    else
      should_install="no"
    fi
  fi
  if [[ "$should_install" != "yes" ]]; then
    echo "Optional dependency: ffmpeg not installed. Install later for trimming/>14 MiB media (macOS: brew install ffmpeg; Linux: apt/dnf/pacman install ffmpeg)."
    return 0
  fi
  if [[ "$(uname -s)" == "Darwin" ]] && command -v brew >/dev/null 2>&1; then
    brew install ffmpeg || echo "Warning: brew install ffmpeg failed; continuing without ffmpeg." >&2
  elif command -v apt-get >/dev/null 2>&1; then
    sudo apt-get update && sudo apt-get install -y ffmpeg || echo "Warning: apt-get install ffmpeg failed; continuing without ffmpeg." >&2
  elif command -v dnf >/dev/null 2>&1; then
    sudo dnf install -y ffmpeg || echo "Warning: dnf install ffmpeg failed; continuing without ffmpeg." >&2
  elif command -v pacman >/dev/null 2>&1; then
    sudo pacman -S --noconfirm ffmpeg || echo "Warning: pacman install ffmpeg failed; continuing without ffmpeg." >&2
  else
    echo "Warning: no supported package manager found to install ffmpeg automatically. Install ffmpeg manually if you need >14 MiB compression or trimming." >&2
  fi
}

echo "==> Running initial update (--force)"
/bin/bash "$UPDATER" --force
install_optional_ffmpeg
echo "Installed. Updater: $UPDATER"
echo "Config:  $CONFIG"
[[ "$(uname -s)" == "Darwin" ]] && echo "LaunchAgent: $PLIST (hourly); log: $LOG"
echo "Uninstall: curl -fsSL https://raw.githubusercontent.com/${REPO}/main/install-prismantis-pi.sh | bash -s -- --uninstall"
