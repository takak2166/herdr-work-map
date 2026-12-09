#!/bin/sh
# Observation only: appends one line about Grok Bot's cached roster to a log, to learn how
# fresh that cache is kept. Reads names of fields and counts, never conversation text.
# Columns: now, roster file's last write, newest activity in it, bots with unread, bots awaiting a reply.
dir="$HOME/Library/Application Support/Grok Bot/sand-client-persistence"
log="$HOME/.config/herdr-app/data/issue-map/grokbot-watch.tsv"
for f in "$dir"/*.blob; do
  [ -f "$f" ] || continue
  name=$(basename "$f" .blob | tr 'a-z' 'A-Z' | awk '{l=length($0)%8; p=""; if(l) for(i=l;i<8;i++) p=p"="; print $0 p}' | base32 -d 2>/dev/null)
  case "$name" in *roster.last-roster)
    jq -r --arg now "$(date '+%m-%d %H:%M')" --arg wrote "$(date -r "$f" '+%m-%d %H:%M')" \
      '.value.rows | [$now, $wrote, ((map(.lastActivityAt) | max) / 1000 | strflocaltime("%m-%d %H:%M")), (map(select(.hasUnread)) | length), (map(select(.awaitingUserResponse)) | length)] | @tsv' "$f" >> "$log"
    exit 0 ;;
  esac
done
printf '%s\tno roster file\n' "$(date '+%m-%d %H:%M')" >> "$log"
