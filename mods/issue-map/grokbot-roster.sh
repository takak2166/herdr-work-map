#!/bin/sh
# Prints Grok Bot's cached list of bots as JSON:
#   { at, bots: [{ id, name, photo, color, at, unread, awaiting, talkAt, pending: [{ summary, status, at }] }] }
# `at` is when Grok Bot last wrote the list (ms); `talkAt` when it last wrote that bot's
# conversation cache (null: none). `pending` are approval requests in that conversation that
# are neither approved nor closed. `photo` is the bot's icon as a path under ~/.config/herdr-app
# (null: it has none, or Grok Bot hasn't downloaded it); `color` the color name Grok Bot gives
# an icon without a photo ("" when it chose none). Bots removed from Grok Bot's sidebar are left
# out. Of the conversations only approval requests are read (their state and summary).
# Grok Bot's files are only read. The one write is copying the icons Grok Bot downloaded
# (roster-avatars/<key>, PNG) into data/issue-map/avatars/<key>.png, where the app can show them.
base="$HOME/Library/Application Support/Grok Bot"
dir="$base/sand-client-persistence"
avatars="$HOME/.config/herdr-app/data/issue-map/avatars"
mkdir -p "$avatars"
for a in "$base"/roster-avatars/*; do
  [ -f "$a" ] || continue
  [ -f "$avatars/$(basename "$a").png" ] || cp "$a" "$avatars/$(basename "$a").png"
done
talks=$(for f in "$dir"/*.blob; do
  [ -f "$f" ] || continue
  name=$(basename "$f" .blob | tr 'a-z' 'A-Z' | awk '{l=length($0)%8; p=""; if(l) for(i=l;i<8;i++) p=p"="; print $0 p}' | base32 -d 2>/dev/null)
  case "$name" in
    (*roster.last-roster) echo "ROSTER $f" ;;
    (*transcript.replicas.*)
      jq -c --arg id "${name##*replicas.}" --argjson at "$(stat -f %m "$f")" '{id: $id, talkAt: ($at * 1000), pending: [.value.entries[]?
        | select(.kind == "send-message" and .message.type == "auto-review-approval")
        | {status: (.message.approval.status // "unknown"), at: (.timestampMs // null), summary: ((.message.approval.summary // .message.approval.cardDescription // .message.approval.reason // "") | tostring | .[0:160])}
        | select(.status | ascii_downcase | test("^(approved|auto[-_ ]?approved|expired|denied|rejected|declined|cancell?ed|dismissed|resolved|superseded)$") | not)]}' "$f" 2>/dev/null ;;
  esac
done)
roster=$(printf '%s\n' "$talks" | sed -n 's/^ROSTER //p' | head -n 1)
[ -n "$roster" ] || { echo 'null'; exit 0; }
# The icons there are, by key: a photo Grok Bot hasn't downloaded yet is left out.
have=$(ls "$avatars" 2>/dev/null | sed -n 's/\.png$//p' | jq -Rsc 'split("\n") | map(select(. != ""))')
printf '%s\n' "$talks" | grep -v '^ROSTER ' | jq -cs --slurpfile r "$roster" --argjson at "$(stat -f %m "$roster")" --argjson have "$have" '
  (map({key: .id, value: .}) | from_entries) as $talk
  | ($have | map({key: ., value: true}) | from_entries) as $has
  | {at: ($at * 1000), bots: [$r[0].value.rows[]
      | select((.isRemovedFromSidebar or .isHiddenFromSidebar) | not)
      | {id, name, photo: (.avatarPhoto.key // null | if . != null and $has[.] then "data/issue-map/avatars/\(.).png" else null end),
         color: (.avatarColor // ""),
         at: (.lastActivityAt // 0), unread: (if .hasUnread then (.unreadCount // 1) else 0 end), awaiting: (.awaitingUserResponse == true),
         talkAt: ($talk[.id].talkAt // null), pending: ($talk[.id].pending // [])}]}'
