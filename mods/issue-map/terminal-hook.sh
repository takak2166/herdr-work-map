#!/bin/sh
# Claude Code's SessionStart and Stop hook: notes which Herdr terminal runs which session, so the
# reply view can read that session's transcript. Writes data/issue-map/terminals/<terminal>.json
# as { terminal, session, transcript, cwd, at }. Reads the hook's JSON on stdin.
# Only a session a person runs in a terminal counts: a `claude -p` started inside it inherits the
# terminal's HC_TERMINAL_ID but has another entry point (sdk-cli).
[ "$CLAUDE_CODE_ENTRYPOINT" = cli ] || exit 0
case "$HC_TERMINAL_ID" in "" | *[!A-Za-z0-9_-]*) exit 0 ;; esac
dir="$HOME/.config/herdr-app/data/issue-map/terminals"
mkdir -p "$dir" || exit 1
tmp="$dir/.$HC_TERMINAL_ID.$$"
jq -c --arg t "$HC_TERMINAL_ID" \
  '{terminal: $t, session: .session_id, transcript: .transcript_path, cwd: .cwd, at: (now * 1000 | floor)}' > "$tmp" \
  && mv "$tmp" "$dir/$HC_TERMINAL_ID.json"
