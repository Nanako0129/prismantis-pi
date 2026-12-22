#!/usr/bin/env bash
# Build a patched @earendil-works/pi-coding-agent npm tarball from upstream v<version>
# source with patches/pi.patch applied.
#
# Usage: bash scripts/build-pi-release.sh --version 1.11.0 [--out work/dist] [--preflight]
set -euo pipefail

VERSION=""
OUT="work/dist"
PREFLIGHT_ONLY=false
while [[ $# -gt 0 ]]; do
  case "$1" in
    --version) VERSION="${2:-}"; shift 2 ;;
    --out) OUT="${2:-}"; shift 2 ;;
    --preflight) PREFLIGHT_ONLY=true; shift ;;
    *) echo "Unknown option: $1" >&2; exit 1 ;;
  esac
done
if [[ -z "$VERSION" ]]; then
  echo "Usage: $0 --version <x.y.z> [--out <dir>]" >&2
  exit 1
fi

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PATCH="$ROOT/patches/pi.patch"
OUT_ABS="$OUT"
if [[ "$OUT_ABS" != /* ]]; then OUT_ABS="$PWD/$OUT"; fi
mkdir -p "$OUT_ABS"

WORK_RAW="$(mktemp -d "${TMPDIR:-/tmp}/prismantis-pi-build.XXXXXX")"
WORK="$(cd "$WORK_RAW" && pwd -P)"
cleanup() { rm -rf "$WORK"; }
trap cleanup EXIT

SRC="$WORK/pi-$VERSION"
echo "==> Fetching upstream pi v$VERSION source"
curl -fsSL "https://github.com/earendil-works/pi/archive/refs/tags/v${VERSION}.tar.gz" -o "$WORK/upstream.tar.gz"
tar -xzf "$WORK/upstream.tar.gz" -C "$WORK"

echo "==> Applying patches/pi.patch"
(
  cd "$SRC"
  # git apply works outside a repository for plain unified diffs; fall back to patch(1).
  # No fuzz there: a hunk placed by guesswork can build and still be wrong.
  if ! git apply --whitespace=nowarn "$PATCH"; then
    patch -p1 --batch --forward -F 0 < "$PATCH"
  fi
)

if [[ "$PREFLIGHT_ONLY" == "true" ]]; then
  echo "==> Patch applies cleanly to v$VERSION (preflight)"
  exit 0
fi

cd "$SRC"
echo "==> Installing dependencies"
npm ci --ignore-scripts --no-audit --no-fund

echo "==> Building pi"
npm run build

echo "==> Bundling patched @earendil-works/pi-tui into standalone @earendil-works/pi-coding-agent staging dir"
(cd packages/tui && npm pack --pack-destination "$WORK" >/dev/null)
TUI_TGZ="$(echo "$WORK"/earendil-works-pi-tui-*.tgz)"
if [[ ! -f "$TUI_TGZ" ]]; then
  echo "Expected @earendil-works/pi-tui tarball not found under $WORK" >&2
  exit 1
fi
STAGE="$WORK/pack-stage"
mkdir -p "$STAGE"
(cd packages/coding-agent && npm pack --pack-destination "$WORK" >/dev/null)
CODING_TGZ="$(echo "$WORK"/earendil-works-pi-coding-agent-*.tgz)"
tar -xzf "$CODING_TGZ" --strip-components=1 -C "$STAGE"

TUI_DST="$STAGE/node_modules/@earendil-works/pi-tui"
mkdir -p "$TUI_DST/node_modules"
tar -xzf "$TUI_TGZ" --strip-components=1 -C "$TUI_DST"
for dep in get-east-asian-width marked marked-cjk-friendly; do
  if [[ -d "$SRC/node_modules/$dep" ]]; then
    cp -R "$SRC/node_modules/$dep" "$TUI_DST/node_modules/$dep"
  fi
done
node -e '
  const fs = require("fs");
  const p = process.argv[1];
  const pkg = JSON.parse(fs.readFileSync(p, "utf8"));
  const deps = new Set([...(pkg.bundleDependencies || []), "@earendil-works/pi-tui"]);
  pkg.bundleDependencies = [...deps];
  fs.writeFileSync(p, JSON.stringify(pkg, null, 2) + "\n");
' "$STAGE/package.json"

echo "==> Packing patched @earendil-works/pi-coding-agent (with bundled @earendil-works/pi-tui)"
(cd "$STAGE" && npm pack --pack-destination "$OUT_ABS" >/dev/null)
TARBALL="$OUT_ABS/earendil-works-pi-coding-agent-${VERSION}.tgz"
if [[ ! -f "$TARBALL" ]]; then
  echo "Expected tarball not found: $TARBALL" >&2
  exit 1
fi
FINAL="$OUT_ABS/prismantis-pi-coding-agent-${VERSION}.tgz"
mv -f "$TARBALL" "$FINAL"

echo "==> Smoke-testing the packed tarball"
PREFIX="$WORK/prefix"
npm install -g --prefix "$PREFIX" --no-audit --no-fund "$FINAL" > "$WORK/smoke-npm.log" 2>&1 || {
  cat "$WORK/smoke-npm.log" >&2
  echo "Installing the packed tarball failed" >&2
  exit 1
}
GOT="$("$PREFIX/bin/pi" --version)"
echo "    pi --version => $GOT"
if [[ "$GOT" != "${VERSION} (prismantis)" ]]; then
  echo "Version marker mismatch: expected '${VERSION} (prismantis)', got '$GOT'" >&2
  exit 1
fi
PKG_DIR="$PREFIX/lib/node_modules/@earendil-works/pi-coding-agent"
node --input-type=module -e "
  const tui = await import('$PKG_DIR/node_modules/@earendil-works/pi-tui/dist/index.js');
  if (typeof tui.highlightShellLine !== 'function') {
    throw new Error('bundled @earendil-works/pi-tui missing highlightShellLine');
  }
  const bash = await import('$PKG_DIR/dist/core/tools/renderers/bash.js');
  if (typeof bash.createShellRenderers !== 'function') {
    throw new Error('unbundled bash.js failed to load');
  }
"
echo "    unbundled pi-tui & bash renderer verified"

echo "==> Done: $FINAL"
