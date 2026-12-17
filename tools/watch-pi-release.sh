#!/usr/bin/env bash
#
# Local poke for the "Watch pi Release" workflow (GitHub's scheduler is unreliable).
# Checks the newest @earendil-works/pi-coding-agent version on npm against the
# releases in Nanako0129/prismantis-pi and dispatches watch-pi-release.yml only
# when a release for that version is missing.
#
# Install as a LaunchAgent (hourly, runs once at load):
#   bash tools/watch-pi-release.sh --install
# Logs to ~/Library/Logs/prismantis-pi-watch-poke.log.
set -uo pipefail

REPO="${PRISMANTIS_PI_WATCH_REPO:-Nanako0129/prismantis-pi}"
WORKFLOW="watch-pi-release.yml"
LABEL="com.prismantis-pi.watch-poke"
LOG_FILE="$HOME/Library/Logs/prismantis-pi-watch-poke.log"

export PATH="/opt/homebrew/bin:/usr/local/bin:$(dirname "$(command -v node 2>/dev/null || echo /usr/bin/node)"):/usr/bin:/bin:/usr/sbin:/sbin"

log() { printf '%s %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$*" >> "$LOG_FILE"; }

xml_escape() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }

install_agent() {
  local script_path plist_path
  script_path="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")"
  plist_path="$HOME/Library/LaunchAgents/$LABEL.plist"
  mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
  cat > "$plist_path" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>/bin/bash</string><string>$(xml_escape "$script_path")</string></array>
  <key>EnvironmentVariables</key><dict><key>PRISMANTIS_PI_WATCH_REPO</key><string>$(xml_escape "$REPO")</string></dict>
  <key>StartInterval</key><integer>3600</integer>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>$(xml_escape "$LOG_FILE")</string>
  <key>StandardErrorPath</key><string>$(xml_escape "$LOG_FILE")</string>
</dict>
</plist>
PLIST
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null
  launchctl bootstrap "gui/$(id -u)" "$plist_path" || { echo "failed to bootstrap $LABEL" >&2; return 1; }
  echo "installed $plist_path (hourly, runs once now)"
}

if [ "${1:-}" = "--install" ]; then install_agent; exit $?; fi

for tool in gh npm node; do command -v "$tool" >/dev/null 2>&1 || { log "missing $tool on PATH"; exit 1; }; done

VERSION="$(npm view @earendil-works/pi-coding-agent dist-tags --json --silent 2>/dev/null | node "$(dirname "${BASH_SOURCE[0]}")/../scripts/newest-dist-tag-version.mjs" 2>/dev/null | awk '{print $NF}')"
if [ -z "$VERSION" ]; then log "npm did not return an upstream version; skipping"; exit 0; fi

if ! RELEASE_TAGS="$(gh api --paginate "repos/${REPO}/releases" --jq '.[].tag_name' 2>/dev/null)"; then
  log "could not list releases for $REPO; skipping this tick"
  exit 0
fi

if printf '%s\n' "$RELEASE_TAGS" | grep -qE "^v${VERSION}(-[0-9]+)?$"; then
  log "upstream $VERSION already released; no dispatch"
  exit 0
fi

ACTIVE="$(gh run list --repo "$REPO" --workflow "$WORKFLOW" --limit 10 --json status --jq '[.[] | select(.status != "completed")] | length' 2>/dev/null || echo 0)"
if [ "$ACTIVE" != "0" ]; then
  log "watch workflow already active; no dispatch"
  exit 0
fi

if gh workflow run "$WORKFLOW" --repo "$REPO"; then
  log "dispatched $WORKFLOW for upstream $VERSION"
else
  log "dispatch failed for upstream $VERSION"
  exit 1
fi
