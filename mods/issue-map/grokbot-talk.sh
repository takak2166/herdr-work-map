#!/bin/sh
# Prints one Grok Bot's conversation as Grok Bot keeps it cached (its latest entries, about 70),
# oldest first, as JSON: [{ at, who, text, name?, status?, target? }]. `who`:
#   "user"     the person, or another bot writing to it (`name`: that bot)
#   "bot"      its replies and messages (`name`: the bot it answered, when it answered one)
#   "slack"    what it posted to Slack
#   "draft"    a Slack message it drafted for the person (`target`: the channel)
#   "approval" an approval it asked for (`status`: pending, approved, expired, ...)
#   "file"     a file it attached; "choice" a question with options; "note" Grok Bot's own notes
#   (automations changed, a task stopped)
# Grok Bot's files are only read. An id without a cached conversation prints [].
#   grokbot-talk.sh <bot id>
id=$1
dir="$HOME/Library/Application Support/Grok Bot/sand-client-persistence"
for f in "$dir"/*.blob; do
  [ -f "$f" ] || continue
  name=$(basename "$f" .blob | tr 'a-z' 'A-Z' | awk '{l=length($0)%8; p=""; if(l) for(i=l;i<8;i++) p=p"="; print $0 p}' | base32 -d 2>/dev/null)
  [ "${name##*transcript.replicas.}" = "$id" ] || continue
  exec jq -c '[.value.entries[]?
    | (.timestampMs // 0 | tonumber) as $at
    | if .kind == "message" then {at: $at, who: (if .role == "assistant" then "bot" else "user" end), text: (.content // ""), name: (.fromAgent.name // .toAgent.name // null)}
      elif .kind == "send-message" then .message as $m
        | if $m.type == "text" then {at: $at, who: (if ($m.channel // "" | startswith("slack:")) then "slack" else "bot" end), text: ($m.content // "")}
          elif $m.type == "auto-review-approval" then {at: $at, who: "approval", text: (($m.approval.summary // $m.approval.cardDescription // "") | tostring), status: ($m.approval.status // "unknown")}
          elif $m.type == "slack-draft" then ($m.draft | (try fromjson catch {})) as $d | {at: $at, who: "draft", text: ($d.body // ""), target: ($d.target // null)}
          elif $m.type == "attachment" then {at: $at, who: "file", text: ([$m.file_name, $m.alt] | map(select(. != null and . != "")) | join(" — "))}
          elif $m.type == "widget" then ($m.widget | (try fromjson catch {})) as $w | {at: $at, who: "choice", text: ([$w.prompt // empty] + [($w.options // [])[] | "- " + (.label // .value // "" | tostring)] | join("\n"))}
          elif $m.type == "slack-connect" then {at: $at, who: "note", text: ("Slack につなぐ: " + ($m.reason // ""))}
          else empty end
      elif .kind == "event" and .event.type == "automation-changed" then {at: $at, who: "note", text: ("自動化「" + (.event.automationName // "") + "」を " + (.event.action // ""))}
      elif .kind == "notice" then {at: $at, who: "note", text: (.text // "")}
      else empty end
    | select(.text | type == "string" and length > 0)]' "$f"
done
echo '[]'
