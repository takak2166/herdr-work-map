#!/bin/sh
# Prints, as one JSON array, the usage history CodexBar keeps for each provider over the
# last $1 days: [{ provider, series: [{ name, points: [[ms, usedPercent], ...] }] }].
# Read-only; account names never leave the files.
days="${1:-7}"
dir="$HOME/Library/Application Support/com.steipete.codexbar/history"
for f in "$dir"/*.json; do
  [ -f "$f" ] || continue
  jq -c --arg provider "$(basename "$f" .json)" --argjson days "$days" '
    (now - $days * 86400) as $since
    # The account CodexBar shows now, else the one that was sampled last.
    | (.accounts[.preferredAccountKey // ""]
       // (.accounts | to_entries | max_by(.value | map(.entries[-1].capturedAt) | max) | .value)
       // [])
    | map({name, points: [.entries[] | (.capturedAt | fromdateiso8601) as $at | select($at >= $since) | [$at * 1000, .usedPercent]]})
    | map(select(.points | length > 1))
    | select(length > 0)
    | {provider: $provider, series: .}' "$f"
done | jq -cs .
