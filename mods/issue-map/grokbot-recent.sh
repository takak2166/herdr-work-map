#!/bin/sh
# Prints what each Grok Bot said and was told in the last $1 hours (default 24), from Grok Bot's
# cached conversations, as one JSON object: { "<bot id>": [{ at, who, text }] }, oldest first.
# `who`: "user" (the person or someone writing to the bot), "bot" (its replies), "slack" (what it
# posted to Slack), "approval" (an approval it asked for). Texts are cut to 300 characters.
# Grok Bot's files are only read.
hours="${1:-24}"
dir="$HOME/Library/Application Support/Grok Bot/sand-client-persistence"
since=$(( ($(date +%s) - hours * 3600) * 1000 ))
for f in "$dir"/*.blob; do
  [ -f "$f" ] || continue
  name=$(basename "$f" .blob | tr 'a-z' 'A-Z' | awk '{l=length($0)%8; p=""; if(l) for(i=l;i<8;i++) p=p"="; print $0 p}' | base32 -d 2>/dev/null)
  case "$name" in
    (*transcript.replicas.*)
      jq -c --arg id "${name##*replicas.}" --argjson since "$since" '{key: $id, value: [.value.entries[]?
        | select((.timestampMs // 0) >= $since)
        | if .kind == "message" then {at: .timestampMs, who: (if .role == "assistant" then "bot" else "user" end), text: (.content // "")}
          elif .kind == "send-message" and .message.type == "text" then {at: .timestampMs, who: (if (.message.channel // "" | startswith("slack:")) then "slack" else "bot" end), text: (.message.content // "")}
          elif .kind == "send-message" and .message.type == "auto-review-approval" then {at: .timestampMs, who: "approval", text: ((.message.approval.summary // .message.approval.cardDescription // "") | tostring)}
          else empty end
        | select(.text | type == "string" and length > 0)
        | .text |= (gsub("\\s+"; " ") | .[0:300])]}' "$f" 2>/dev/null ;;
  esac
done | jq -cs 'map(select(.value | length > 0)) | from_entries'
