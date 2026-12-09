#!/bin/sh
# Prints, as one JSON array, the headless agent sessions of the last $1 days on this Mac:
# Claude Code (`claude -p`), Codex (`codex exec`) and the Cursor agent CLI. For each:
# { tool, id, file, cwd, branch, at, live, first, last } -- where it ran, when it last
# wrote, whether it still runs, how it was asked and the last thing it said.
# Read-only: the tools' own records are only looked at.
days="${1:-3}"
cut_text() { tr '\n' ' ' | head -c "$1"; }

# A record written within the last minute and a half counts as still running.
recent() { [ $(( $(date +%s) - $1 )) -lt 90 ] && echo true || echo false; }

scan() {
# ---- Claude Code: ~/.claude/projects/<folder>/<session>.jsonl
if cd "$HOME/.claude/projects" 2>/dev/null; then
  # Sessions that are running now register themselves under ~/.claude/sessions.
  running=$(for f in "$HOME"/.claude/sessions/*.json; do
    [ -f "$f" ] || continue
    kill -0 "$(jq -r '.pid' "$f")" 2>/dev/null && jq -r '.sessionId' "$f"
  done)
  find . -mindepth 2 -maxdepth 2 -name '*.jsonl' -mtime "-$days" | while read -r f; do
    line=$(grep -m1 '"entrypoint":"sdk-cli"' "$f") || continue
    id=$(basename "$f" .jsonl)
    live=false
    case "$running" in *"$id"*) live=true ;; esac
    first=$(jq -rn 'first(inputs | select(.type == "user" and .isMeta != true) | .message.content | if type == "string" then . else (map(select(.type == "text") | .text) | join(" ")) end | select(test("\\S")))' "$f" 2>/dev/null | cut_text 300)
    last=$(tail -n 80 "$f" | jq -rs '[.[] | select(.type=="assistant") | .message.content[]? | select(.type=="text") | .text] | last // ""' 2>/dev/null | head -c 700)
    printf '%s' "$line" | jq -c --arg id "$id" --arg file "$PWD/${f#./}" --argjson at "$(stat -f %m "$f")" --argjson live "$live" --arg first "$first" --arg last "$last" \
      '{tool: "claude", id: $id, file: $file, cwd: (.cwd // ""), branch: (.gitBranch // ""), at: ($at * 1000), live: $live, first: $first, last: $last}'
  done
fi

# ---- Codex: ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl, headless runs only
if [ -d "$HOME/.codex/sessions" ]; then
  find "$HOME/.codex/sessions" -name 'rollout-*.jsonl' -mtime "-$days" | while read -r f; do
    meta=$(head -n 1 "$f" | jq -c 'select(.type == "session_meta" and .payload.source == "exec") | .payload | {id, cwd, branch: (.git.branch // "")}' 2>/dev/null)
    [ -n "$meta" ] || continue
    at=$(stat -f %m "$f")
    first=$(jq -rn 'first(inputs | select(.type == "response_item" and .payload.type == "message" and .payload.role == "user") | .payload.content[]? | select(.type == "input_text") | .text | select((startswith("<") or startswith("# AGENTS.md")) | not))' "$f" 2>/dev/null | cut_text 300)
    last=$(tail -n 60 "$f" | jq -rs '[.[] | select(.type == "response_item" and .payload.type == "message" and .payload.role == "assistant") | .payload.content[]? | select(.type == "output_text") | .text] | last // ""' 2>/dev/null | head -c 700)
    printf '%s' "$meta" | jq -c --arg file "$f" --argjson at "$at" --argjson live "$(recent "$at")" --arg first "$first" --arg last "$last" \
      '{tool: "codex", id, file: $file, cwd, branch, at: ($at * 1000), live: $live, first: $first, last: $last}'
  done
fi

# ---- Cursor agent CLI: ~/.cursor/chats/<workspace>/<chat>/meta.json, transcript under ~/.cursor/projects
if cd "$HOME/.cursor" 2>/dev/null && [ -d chats ]; then
  find chats -mindepth 3 -maxdepth 3 -name meta.json -mtime "-$days" | while read -r m; do
    cwd=$(jq -r 'select(.hasConversation) | .cwd // empty' "$m" 2>/dev/null)
    # Chats in the temp folder are other tools probing Cursor, not work.
    case "$cwd" in ''|/private/tmp|/tmp) continue ;; esac
    id=$(basename "$(dirname "$m")")
    f="$PWD/projects/$(printf '%s' "$cwd" | sed -E 's|^/||; s|[^A-Za-z0-9]|-|g')/agent-transcripts/$id/$id.jsonl"
    at=$(stat -f %m "$m")
    first=""; last=""
    if [ -f "$f" ]; then
      at=$(stat -f %m "$f")
      first=$(jq -rn 'first(inputs | select(.role == "user") | .message.content[]? | select(.type == "text") | .text)' "$f" 2>/dev/null | sed -E 's/<timestamp>[^<]*<\/timestamp>//; s/<\/?user_query>//g' | cut_text 300)
      last=$(tail -n 40 "$f" | jq -rs '[.[] | select(.role == "assistant") | .message.content[]? | select(.type == "text") | .text] | last // ""' 2>/dev/null | head -c 700)
    else f=""; fi
    jq -cn --arg id "$id" --arg file "$f" --arg cwd "$cwd" --argjson at "$at" --argjson live "$(recent "$at")" --arg first "$first" --arg last "$last" \
      '{tool: "cursor", id: $id, file: $file, cwd: $cwd, branch: "", at: ($at * 1000), live: $live, first: $first, last: $last}'
  done
fi
}

scan | jq -cs 'sort_by(-.at)'
