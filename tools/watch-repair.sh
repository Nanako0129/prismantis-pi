#!/usr/bin/env bash
#
# Background watcher for the prismantis-pi release loop (calico-claude watcher.sh
# pattern). Silent until an event:
#   - a new upstream @earendil-works/pi-coding-agent version appears on any npm dist-tag
#   - a new failed/timed_out/cancelled GitHub Actions run in watch-pi-release.yml or patch-pi.yml
#   - 10 consecutive gh/npm read failures (so dead credentials are not mistaken for quiet)
# Exits (and therefore wakes a Monitor/loop agent) only on those.
cd "$(dirname "${BASH_SOURCE[0]}")/.." || exit 1
REPO="${PRISMANTIS_PI_REPO:-Nanako0129/prismantis-pi}"
SEEN="$(mktemp "${TMPDIR:-/tmp}/prismantis-pi-watch.XXXXXX")"
LAST="${TMPDIR:-/tmp}/prismantis-pi-watcher-last.txt"
report() { printf '%s\n' "$1"; printf '%s pid=%s %s\n' "$(date '+%F %T')" "$$" "$1" >> "$LAST"; }
trap 'rm -f "$SEEN"' EXIT
: >| "$SEEN"; rm -f "$SEEN.hits"

t() { perl -e 'alarm shift; exec @ARGV' 60 "$@"; }

newest() {
  t npm view @earendil-works/pi-coding-agent dist-tags --json --silent 2>/dev/null \
    | node "$(dirname "${BASH_SOURCE[0]}")/../scripts/newest-dist-tag-version.mjs" 2>/dev/null | awk '{print $NF}'
}

base=$(newest)
[ -n "$base" ] || { report "WATCHER ABORT: could not read the upstream version at startup"; exit 1; }
printf 'NPM %s\n' "$base" >> "$SEEN"
for wf in patch-pi.yml watch-pi-release.yml; do
  ids=$(t gh run list --repo "$REPO" --workflow="$wf" --limit 40 --json databaseId,conclusion \
        --jq '.[] | select(.conclusion=="failure" or .conclusion=="timed_out" or .conclusion=="cancelled") | .databaseId') \
    || { report "WATCHER ABORT: baseline read failed for $wf"; exit 1; }
  printf '%s\n' "$ids" | grep -E '^[0-9]+$' | sed 's/^/CI /' >> "$SEEN"
done

fails=0
while true; do
  sleep 120
  hit=""
  v=$(newest)
  if [ -z "$v" ]; then
    fails=$((fails + 1))
  else
    if [ "$v" != "$base" ]; then
      report "UPSTREAM NEW VERSION $v (was $base)"
      exit 0
    fi
    ok=1
    for wf in patch-pi.yml watch-pi-release.yml; do
      if ! runs=$(t gh run list --repo "$REPO" --workflow="$wf" --limit 20 --json databaseId,conclusion,displayTitle \
            --jq '.[] | select(.conclusion=="failure" or .conclusion=="timed_out" or .conclusion=="cancelled") | "\(.databaseId) \(.conclusion) \(.displayTitle)"'); then
        ok=0; continue
      fi
      while IFS= read -r line; do
        [ -n "$line" ] || continue
        id="${line%% *}"
        grep -qx "CI $id" "$SEEN" && continue
        printf 'CI %s\n' "$id" >> "$SEEN"
        hit="${hit}CI ${wf}: ${line}"$'\n'
      done <<< "$runs"
    done
    if [ "$ok" = 1 ]; then fails=0; else fails=$((fails + 1)); fi
    if [ -n "$hit" ]; then
      report "NEW CI FAILURE"$'\n'"${hit%$'\n'}"
      exit 0
    fi
  fi
  if [ "$fails" -ge 10 ]; then
    report "WATCHER ABORT: $fails consecutive gh/npm read failures"
    exit 1
  fi
done
