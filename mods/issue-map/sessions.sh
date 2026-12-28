#!/bin/sh
# Prints, as one JSON array, the headless agent sessions of the last $1 days on this Mac:
# Claude Code (`claude -p`), Codex (`codex exec`) and the Cursor agent CLI. For each:
# { tool, id, file, cwd, branch, at, live, first, last } -- where it ran, when it last
# wrote, whether it still runs, how it was asked and the last thing it said.
# Read-only: the tools' own records are only looked at. $2 is a file to keep what was read in: a
# record that hasn't changed since is taken from it (reading them all takes over 10 s).
days="${1:-3}"
kept="${2:-/dev/null}"
tab=$(printf '\t')
mkdir -p "$(dirname "$kept")"
# The first $1 bytes, without the half of a character left at the cut; cut_text on one line.
cut_bytes() { head -c "$1" | iconv -c -f UTF-8 -t UTF-8 2>/dev/null; }
cut_text() { tr '\n' ' ' | cut_bytes "$1"; }

# Each record to look at: "<stamp>\t<tool>\t<file>\t<transcript>", the stamp its time and size (after
# this script's own time: changed, it reads them all again).
ours=$(stat -f %m "$0")
records() {
  cd "$HOME/.claude/projects" 2>/dev/null &&
    find "$PWD" -mindepth 2 -maxdepth 2 -name '*.jsonl' -mtime "-$days" -exec stat -f "$ours %m %z${tab}claude${tab}%N${tab}" {} +
  [ -d "$HOME/.codex/sessions" ] &&
    find "$HOME/.codex/sessions" -name 'rollout-*.jsonl' -mtime "-$days" -exec stat -f "$ours %m %z${tab}codex${tab}%N${tab}" {} +
  # A Cursor chat's meta.json, with its transcript (under ~/.cursor/projects, named by the chat's id).
  cd "$HOME/.cursor" 2>/dev/null && [ -d chats ] && {
    find "$PWD/projects" -path '*/agent-transcripts/*' -name '*.jsonl' -exec stat -f "T${tab}%m %z${tab}%N" {} + 2>/dev/null
    find "$PWD/chats" -mindepth 3 -maxdepth 3 -name meta.json -mtime "-$days" -exec stat -f "M${tab}$ours %m %z${tab}%N" {} +
  } | awk -F '\t' -v OFS='\t' '
    { n = split($3, part, "/") }
    $1 == "T" { id = part[n]; sub(/\.jsonl$/, "", id); if (part[n - 1] == id) { stamp[id, ++files[id]] = $2; file[id, files[id]] = $3 }; next }
    { id = part[n - 1]; s = $2; f = ""; for (i = 1; i <= files[id]; i++) { s = s " " stamp[id, i]; f = f (i > 1 ? "|" : "") file[id, i] }; print s, "cursor", $3, f }'
}

# One record's JSON, without `live` (set at the end); nothing when it isn't a headless session.
read_record() {
  f="$2"
  case "$1" in
  claude)
    line=$(grep -m1 '"entrypoint":"sdk-cli"' "$f") || return
    first=$(jq -rn 'first(inputs | select(.type == "user" and .isMeta != true and .isCompactSummary != true) | .message.content | if type == "string" then . else (map(select(.type == "text") | .text) | join(" ")) end | select(test("\\S")))' "$f" 2>/dev/null | cut_text 300)
    last=$(tail -n 80 "$f" | jq -rs '[.[] | select(.type=="assistant") | .message.content[]? | select(.type=="text") | .text] | last // ""' 2>/dev/null | cut_bytes 700)
    printf '%s' "$line" | jq -c --arg id "$(basename "$f" .jsonl)" --arg file "$f" --argjson at "$(stat -f %m "$f")" --arg first "$first" --arg last "$last" \
      '{tool: "claude", id: $id, file: $file, cwd: (.cwd // ""), branch: (.gitBranch // ""), at: ($at * 1000), live: false, first: $first, last: $last}' ;;
  codex)
    # Headless runs only.
    meta=$(head -n 1 "$f" | jq -c 'select(.type == "session_meta" and .payload.source == "exec") | .payload | {id, cwd, branch: (.git.branch // "")}' 2>/dev/null)
    [ -n "$meta" ] || return
    first=$(jq -rn 'first(inputs | select(.type == "response_item" and .payload.type == "message" and .payload.role == "user") | .payload.content[]? | select(.type == "input_text") | .text | select((startswith("<") or startswith("# AGENTS.md")) | not))' "$f" 2>/dev/null | cut_text 300)
    last=$(tail -n 60 "$f" | jq -rs '[.[] | select(.type == "response_item" and .payload.type == "message" and .payload.role == "assistant") | .payload.content[]? | select(.type == "output_text") | .text] | last // ""' 2>/dev/null | cut_bytes 700)
    printf '%s' "$meta" | jq -c --arg file "$f" --argjson at "$(stat -f %m "$f")" --arg first "$first" --arg last "$last" \
      '{tool: "codex", id, file: $file, cwd, branch, at: ($at * 1000), live: false, first: $first, last: $last}' ;;
  cursor)
    cwd=$(jq -r 'select(.hasConversation) | .cwd // empty' "$f" 2>/dev/null)
    # Chats in the temp folder are other tools probing Cursor, not work.
    case "$cwd" in ''|/private/tmp|/tmp) return ;; esac
    id=$(basename "$(dirname "$f")")
    at=$(stat -f %m "$f")
    f="$HOME/.cursor/projects/$(printf '%s' "$cwd" | sed -E 's|^/||; s|[^A-Za-z0-9]|-|g')/agent-transcripts/$id/$id.jsonl"
    first=""; last=""
    if [ -f "$f" ]; then
      at=$(stat -f %m "$f")
      first=$(jq -rn 'first(inputs | select(.role == "user") | .message.content[]? | select(.type == "text") | .text)' "$f" 2>/dev/null | sed -E 's/<timestamp>[^<]*<\/timestamp>//; s/<\/?user_query>//g' | cut_text 300)
      last=$(tail -n 40 "$f" | jq -rs '[.[] | select(.role == "assistant") | .message.content[]? | select(.type == "text") | .text] | last // ""' 2>/dev/null | cut_bytes 700)
    else f=""; fi
    jq -cn --arg id "$id" --arg file "$f" --arg cwd "$cwd" --argjson at "$at" --arg first "$first" --arg last "$last" \
      '{tool: "cursor", id: $id, file: $file, cwd: $cwd, branch: "", at: ($at * 1000), live: false, first: $first, last: $last}' ;;
  esac
}

# "<stamp>\t<tool>\t<file>\t<JSON, or empty>" for each record: what was kept of it, else read now.
now_kept=$(records | LC_ALL=C awk -F '\t' -v OFS='\t' '
    FILENAME != "-" { json[$1 FS $2 FS $3] = $4; have[$1 FS $2 FS $3] = 1; next }
    { k = $1 FS $2 FS $3; print (k in have) ? "K" : "R", $1, $2, $3, json[k] }' "$([ -f "$kept" ] && echo "$kept" || echo /dev/null)" - |
  while IFS= read -r row; do
    case "$row" in
      (K*) printf '%s\n' "${row#K$tab}" ;;
      (*) rest="${row#R$tab}"; stamp="${rest%%$tab*}"; rest="${rest#*$tab}"; tool="${rest%%$tab*}"; rest="${rest#*$tab}"; file="${rest%%$tab*}"
         printf '%s\t%s\t%s\t%s\n' "$stamp" "$tool" "$file" "$(read_record "$tool" "$file")" ;;
    esac
  done)
if [ "$kept" != /dev/null ]; then printf '%s\n' "$now_kept" > "$kept.$$" && mv "$kept.$$" "$kept"; fi

# Claude Code's running sessions register themselves under ~/.claude/sessions; another tool's
# record written within the last minute and a half counts as still running.
running=$(for f in "$HOME"/.claude/sessions/*.json; do
  [ -f "$f" ] || continue
  kill -0 "$(jq -r '.pid' "$f")" 2>/dev/null && jq -r '.sessionId' "$f"
done)
printf '%s\n' "$now_kept" | cut -f 4 | grep . | jq -cs --arg running "$running" --argjson now "$(date +%s)" '
  ($running | split("\n")) as $on
  | map(.live = (if .tool == "claude" then .id as $id | any($on[]; . == $id) else $now - .at / 1000 < 90 end)) | sort_by(-.at)'
