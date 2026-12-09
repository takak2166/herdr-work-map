#!/bin/sh
# Prints the Slack threads each Grok Bot posted in, from Grok Bot's cached conversations (each bot's
# latest entries), as JSON: [{ bot, channel, ts, started, post }]. `ts` is the thread's parent post;
# `started` is true when the bot posted that parent itself, false when it replied in the thread;
# `post` is the bot's own post (the parent, or its reply), null when Grok Bot didn't record it.
# Grok Bot's files are only read.
dir="$HOME/Library/Application Support/Grok Bot/sand-client-persistence"
for f in "$dir"/*.blob; do
  [ -f "$f" ] || continue
  name=$(basename "$f" .blob | tr 'a-z' 'A-Z' | awk '{l=length($0)%8; p=""; if(l) for(i=l;i<8;i++) p=p"="; print $0 p}' | base32 -d 2>/dev/null)
  case "$name" in
    (*transcript.replicas.*)
      jq -c --arg bot "${name##*replicas.}" '.value.entries[]?
        | select(.kind == "send-message" and (.message.channel // "" | startswith("slack:")))
        | (.message.channel | split(":")) as $c
        | if ($c | length) > 2 then {bot: $bot, channel: $c[1], ts: $c[2], started: false, post: (.channelMessageIds[0] // null)}
          elif (.channelMessageIds // [] | length) > 0 then {bot: $bot, channel: $c[1], ts: .channelMessageIds[0], started: true, post: .channelMessageIds[0]}
          else empty end' "$f" 2>/dev/null ;;
  esac
done | jq -cs 'unique_by([.bot, .channel, .ts, .started, .post])'
