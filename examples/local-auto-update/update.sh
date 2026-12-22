#!/usr/bin/env bash
#
# prismantis-pi update.sh — unattended local updater for the patched pi npm package
# published by a prismantis-pi release repo (default: Nanako0129/prismantis-pi).
#
# Modes:
#   --hook            Throttled entry point (called from the prismantis-pi extension on pi
#                     session_start). Never blocks: exits at once, spawning a detached
#                     --unattended-run at most once per THROTTLE_SECONDS.
#   --unattended-run  What --hook spawns and what the launchd agent runs: reads repo and
#                     tool paths from ~/.pi/agent/prismantis-pi-update/config only.
#   --run             Update if a newer (or rebuilt) release exists. Verifies checksum and
#                     (when gh is authenticated) build provenance attestation before install.
#   --force           Like --run but skips the installed-tag equality gate.
#   --check           Report installed vs latest release; make no changes.
#
# Environment (interactive modes only; --hook/--unattended-run read the config file):
#   PRISMANTIS_PI_REPO, PRISMANTIS_PI_NPM, PRISMANTIS_PI_NODE, PRISMANTIS_PI_PI_BIN,
#   PRISMANTIS_PI_STATE_DIR, PRISMANTIS_PI_THROTTLE_SECONDS
#
set -euo pipefail

STATE_DIR="${HOME}/.pi/agent/prismantis-pi-update"
REPO="Nanako0129/prismantis-pi"
NPM_BIN="$(command -v npm || true)"
NODE_BIN="$(command -v node || true)"
PI_BIN="$(command -v pi || true)"
THROTTLE_SECONDS="${PRISMANTIS_PI_THROTTLE_SECONDS:-3600}"
CONFIG="${STATE_DIR}/config"
LOG_FILE="${STATE_DIR}/update.log"
LAST_CHECK_FILE="${STATE_DIR}/last-check"
INSTALLED_TAG_FILE="${STATE_DIR}/installed-tag"
LOCK_DIR="${STATE_DIR}/.lock"
RELEASES_DIR="${STATE_DIR}/releases"
EVENT_FILE="${STATE_DIR}/last-event"

log() { printf '%s [prismantis-pi] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" >&2; }
fail() { log "ERROR: $*"; exit 1; }

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT_PATH="${SCRIPT_DIR}/$(basename "${BASH_SOURCE[0]}")"

# Unattended entry points trust only the installer-written config, never environment overrides.
read_config() {
  STATE_DIR="${HOME}/.pi/agent/prismantis-pi-update"
  CONFIG="${STATE_DIR}/config"
  LOG_FILE="${STATE_DIR}/update.log"
  LAST_CHECK_FILE="${STATE_DIR}/last-check"
  INSTALLED_TAG_FILE="${STATE_DIR}/installed-tag"
  LOCK_DIR="${STATE_DIR}/.lock"
  RELEASES_DIR="${STATE_DIR}/releases"
  EVENT_FILE="${STATE_DIR}/last-event"
  if [[ -f "$CONFIG" ]]; then
    local line key val
    while IFS='=' read -r key val; do
      case "$key" in
        repo) [[ -n "$val" ]] && REPO="$val" ;;
        npm) [[ -n "$val" ]] && NPM_BIN="$val" ;;
        node) [[ -n "$val" ]] && NODE_BIN="$val" ;;
        pi_bin) [[ -n "$val" ]] && PI_BIN="$val" ;;
      esac
    done < "$CONFIG"
  fi
  export PATH="$(dirname "${NODE_BIN:-/usr/bin/node}" 2>/dev/null || echo /usr/bin):$(dirname "${NPM_BIN:-/usr/bin/npm}" 2>/dev/null || echo /usr/bin):/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:${PATH:-}"
  unset GH_HOST GH_REPO
}

MODE="${1:---run}"
FORCE=0
case "$MODE" in
  --hook)
    read_config
    mkdir -p "$STATE_DIR"
    now="$(date +%s)"
    last="$(cat "$LAST_CHECK_FILE" 2>/dev/null || true)"
    if [[ "$last" =~ ^[0-9]+$ ]] && (( now - last < THROTTLE_SECONDS )); then exit 0; fi
    printf '%s\n' "$now" > "$LAST_CHECK_FILE"
    ( /bin/bash "$SCRIPT_PATH" --unattended-run >> "$LOG_FILE" 2>&1 & ) 2>/dev/null || true
    exit 0
    ;;
  --unattended-run)
    read_config
    ;;
  --run|--force|--check)
    mkdir -p "$STATE_DIR"
    ;;
  *)
    echo "Usage: $0 [--hook|--unattended-run|--run|--force|--check]" >&2
    exit 2
    ;;
esac
if [[ "$MODE" == "--force" ]]; then FORCE=1; fi
mkdir -p "$STATE_DIR" "$RELEASES_DIR"
LOCK_FILE="$LOCK_DIR/pid"
cleanup() { rm -rf "${TMP_DIR:-}"; }
TMP_DIR=""
trap cleanup EXIT

log "repo=$REPO node=$NODE_BIN npm=$NPM_BIN pi_bin=$PI_BIN"

# --- single-flight lock (efficiency only) ---
if [[ "$MODE" != "--check" && "$MODE" != "--hook" ]]; then
  if ! mkdir "$LOCK_DIR" 2>/dev/null; then
    # A run killed between mkdir and writing the pid leaves only the directory. GNU stat first: it answers "-f %m" with
    # file system details, while BSD stat prints nothing for "-c".
    lock="$LOCK_FILE"
    [[ -f "$lock" ]] || lock="$LOCK_DIR"
    lock_age=$(( $(date +%s) - $(stat -c %Y "$lock" 2>/dev/null || stat -f %m "$lock" 2>/dev/null || date +%s) ))
    if (( lock_age < THROTTLE_SECONDS )); then log "another update is running; skip"; exit 0; fi
    rm -rf "$LOCK_DIR"
    mkdir "$LOCK_DIR" 2>/dev/null || exit 0
  fi
  printf '%s\n' "$$" > "$LOCK_FILE"
  trap 'rm -rf "${TMP_DIR:-}"; rm -rf "$LOCK_DIR"' EXIT
fi

[[ -x "$NODE_BIN" || -n "$(command -v "$NODE_BIN" 2>/dev/null)" ]] || fail "node not found: $NODE_BIN"
[[ -x "$NPM_BIN" || -n "$(command -v "$NPM_BIN" 2>/dev/null)" ]] || fail "npm not found: $NPM_BIN"

if [[ "$MODE" == "--check" || "$MODE" == "--run" || "$MODE" == "--force" || "$MODE" == "--unattended-run" ]]; then
  # --- query releases (token on stdin, never argv) ---
  TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/prismantis-pi-update.XXXXXX")"
  REL_JSON="$TMP_DIR/releases.json"
  curl_args=(-fsSL --max-time 30 -H "Accept: application/vnd.github+json" -H "User-Agent: prismantis-pi-updater")
  token="${GH_TOKEN:-${GITHUB_TOKEN:-}}"
  if [[ -z "$token" ]] && command -v gh >/dev/null 2>&1; then token="$(gh auth token 2>/dev/null || true)"; fi
  rc=0
  if [[ -n "$token" ]]; then
    printf 'Authorization: Bearer %s\n' "$token" | curl "${curl_args[@]}" -H @- \
      "https://api.github.com/repos/${REPO}/releases?per_page=100" -o "$REL_JSON" || rc=$?
  else
    curl "${curl_args[@]}" "https://api.github.com/repos/${REPO}/releases?per_page=100" -o "$REL_JSON" || rc=$?
  fi
  if (( rc != 0 )); then fail "could not query releases for ${REPO}"; fi

  # Pick the highest non-draft/non-prerelease release with our tarball asset;
  # rebuilt releases carry a numeric suffix (v1.10.0-2) ranked above the base tag.
  INFO="$("$NODE_BIN" - "$REL_JSON" <<'NODE'
const fs = require("node:fs");
const data = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const rank = (v) => v.split(".").map(Number);
let best = null;
for (const rel of Array.isArray(data) ? data : []) {
  if (!rel || rel.draft || rel.prerelease) continue;
  const m = /^v(\d+)\.(\d+)\.(\d+)(?:-(\d+))?$/.exec(rel.tag_name || "");
  if (!m) continue;
  const ver = `${m[1]}.${m[2]}.${m[3]}`;
  const rebuild = Number(m[4] || "1");
  const assetName = `prismantis-pi-coding-agent-${ver}.tgz`;
  let assetUrl = "", checksumsUrl = "";
  for (const a of rel.assets || []) {
    if (a.name === assetName) assetUrl = a.browser_download_url;
    if (a.name === "checksums.txt") checksumsUrl = a.browser_download_url;
  }
  if (!assetUrl || !checksumsUrl) continue;
  const a = rank(ver), key = [a[0], a[1], a[2], rebuild];
  let newer = !best;
  if (best) { for (let i = 0; i < 4; i++) { if (key[i] !== best.key[i]) { newer = key[i] > best.key[i]; break; } } }
  if (newer) best = { key, tag: rel.tag_name, version: ver, assetUrl, checksumsUrl };
}
if (!best) process.exit(1);
console.log(`${best.version}\t${best.tag}\t${best.assetUrl}\t${best.checksumsUrl}`);
NODE
)" || fail "no release with prismantis-pi-coding-agent tarball found"
  IFS=$'\t' read -r VERSION TAG ASSET_URL CHECKSUMS_URL <<<"$INFO"
  log "latest release: tag=$TAG version=$VERSION"
else
  VERSION=""; TAG=""; ASSET_URL=""; CHECKSUMS_URL=""
fi

if [[ "$MODE" == "--check" ]]; then
  installed="$(cat "$INSTALLED_TAG_FILE" 2>/dev/null || echo "(none)")"
  current="$("$PI_BIN" --version 2>/dev/null || echo "(not installed)")"
  echo "installed_tag=$installed"
  echo "installed_pi_version=$current"
  echo "latest_tag=$TAG latest_version=$VERSION"
  exit 0
fi

# True when the x.y.z of $1 is newer than that of $2. Anything unparsable is not newer.
version_newer() {
  "$NODE_BIN" -e '
    const [a, b] = process.argv.slice(1).map((v) => /^(\d+)\.(\d+)\.(\d+)(?:-|$)/.exec(v)?.slice(1).map(Number));
    const i = a && b ? a.findIndex((n, k) => n !== b[k]) : -1;
    process.exit(i >= 0 && a[i] > b[i] ? 0 : 1);
  ' "$1" "$2"
}

market_ok=1
cur=""
if [[ -x "$PI_BIN" || -n "$(command -v "$PI_BIN" 2>/dev/null)" ]]; then
  cur="$("$PI_BIN" --version 2>/dev/null || true)"
  if [[ "$cur" == *"(prismantis)"* ]]; then market_ok=1; else market_ok=0; fi
fi

installed_tag="$(cat "$INSTALLED_TAG_FILE" 2>/dev/null || true)"
if [[ "$installed_tag" == "$TAG" && "$FORCE" != "1" && "$market_ok" == "1" ]]; then
  log "up to date: $TAG"
  exit 0
fi
# A new upstream pi can be out before its patched release; replacing it would silently downgrade the user.
cur_version="${cur%% *}"
if [[ "$FORCE" != "1" ]] && version_newer "$cur_version" "$VERSION"; then
  log "installed pi $cur_version is newer than the latest patched release $VERSION; keeping it (--force installs $TAG)"
  exit 0
fi
if [[ "$market_ok" == "0" ]]; then log "installed pi is missing the (prismantis) marker (official npm install?); reinstalling"; fi

ASSET="prismantis-pi-coding-agent-${VERSION}.tgz"
TARBALL="$TMP_DIR/$ASSET"
log "downloading $ASSET"
curl -fsSL --max-time 180 "$ASSET_URL" -o "$TARBALL"
curl -fsSL --max-time 30 "$CHECKSUMS_URL" -o "$TMP_DIR/checksums.txt"
[[ -s "$TMP_DIR/checksums.txt" ]] || fail "checksums.txt is empty"
asset_re="${ASSET//./\\.}"
grep -E "[[:space:]]\*?${asset_re}\$" "$TMP_DIR/checksums.txt" > "$TMP_DIR/selected.txt" || fail "no checksum line for $ASSET"
if command -v sha256sum >/dev/null 2>&1; then
  ( cd "$TMP_DIR" && sha256sum -c selected.txt ) >/dev/null || fail "checksum verification failed"
else
  ( cd "$TMP_DIR" && shasum -a 256 -c selected.txt ) >/dev/null || fail "checksum verification failed"
fi
log "checksum verified"

if command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1; then
  if out="$(gh attestation verify "$TARBALL" --repo "$REPO" \
      --signer-workflow "${REPO}/.github/workflows/patch-pi.yml" \
      --source-ref refs/heads/main 2>&1)"; then
    log "attestation verified"
  elif [[ "$out" == *"unknown flag"* ]]; then
    fail "gh cannot pin signing workflow/ref; update gh"
  else
    fail "attestation verification failed for $ASSET"
  fi
else
  log "WARNING: gh unavailable or not authenticated; skipping attestation verification"
fi

# Verify by installing into a scratch prefix before touching the live global install.
SCRATCH="$TMP_DIR/prefix"
if ! "$NPM_BIN" install -g --prefix "$SCRATCH" --no-audit --no-fund "$TARBALL" >/dev/null 2>&1; then fail "scratch npm install failed"; fi
GOT="$("$SCRATCH/bin/pi" --version 2>/dev/null || true)"
[[ "$GOT" == "${VERSION} (prismantis)" ]] || fail "scratch build version mismatch: expected '${VERSION} (prismantis)', got '$GOT'"
log "scratch install verified: $GOT"

# Put back the release that was installed before, when its tarball is still cached.
roll_back() {
  local prev="$RELEASES_DIR/${installed_tag}.tgz"
  if [[ -z "$installed_tag" || "$installed_tag" == "$TAG" || ! -f "$prev" ]]; then
    prev="$(ls -1t "$RELEASES_DIR"/*.tgz 2>/dev/null | grep -v "/${TAG}\.tgz$" | head -n 1 || true)"
  fi
  if [[ -z "$prev" ]]; then log "no earlier tarball to roll back to"; return; fi
  if "$NPM_BIN" install -g --no-audit --no-fund "$prev" >/dev/null 2>&1 &&
    [[ "$("$PI_BIN" --version 2>/dev/null || true)" == *"(prismantis)"* ]]; then
    basename "$prev" .tgz > "$INSTALLED_TAG_FILE"
    log "rolled back to $(basename "$prev" .tgz)"
  else
    log "rolling back to $(basename "$prev" .tgz) failed"
  fi
}

# Global install over the existing @earendil-works/pi-coding-agent (npm-release delivery).
# The tag must name what is really installed: a stale one makes every later run report "up to date".
rm -f "$INSTALLED_TAG_FILE"
if ! "$NPM_BIN" install -g --no-audit --no-fund "$TARBALL" > "$TMP_DIR/npm.log" 2>&1; then
  tail -n 5 "$TMP_DIR/npm.log" >&2
  # npm may have removed the old package already. With the version unchanged the tag stays unknown: rebuilds of one
  # version print the same text.
  if [[ -z "$cur" || "$("$PI_BIN" --version 2>/dev/null || true)" != "$cur" ]]; then roll_back; fi
  fail "npm install -g failed"
fi
mkdir -p "$RELEASES_DIR"
cp -f "$TARBALL" "$RELEASES_DIR/${TAG}.tgz"
GOT="$("$PI_BIN" --version 2>/dev/null || true)"
if [[ "$GOT" != "${VERSION} (prismantis)" ]]; then
  log "post-install version check failed: got '$GOT'"
  roll_back
  fail "post-install verification failed"
fi
printf '%s\n' "$TAG" > "$INSTALLED_TAG_FILE"
printf '%s\n' "$(date +%s)" > "$LAST_CHECK_FILE"
log "installed tag=$TAG pi --version => $GOT"

# Keep the newest 3 cached release tarballs.
ls -1t "$RELEASES_DIR"/*.tgz 2>/dev/null | tail -n +4 | while IFS= read -r old; do rm -f "$old"; done
