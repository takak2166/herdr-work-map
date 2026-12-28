#!/bin/sh
# Prints one headless session's transcript as a JSON array of its last turns:
# { role: "user" | "assistant" | "tool", text }. $1 is the tool (claude, codex, cursor),
# $2 its record file. Read-only.
case "$2" in "$HOME"/.claude/projects/*.jsonl|"$HOME"/.codex/sessions/*.jsonl|"$HOME"/.cursor/projects/*.jsonl) ;; *) echo '[]'; exit 0 ;; esac
[ -f "$2" ] || { echo '[]'; exit 0; }
case "$1" in
  claude) turns='
    select(.type == "user" or .type == "assistant") | select(.isSidechain != true and .isMeta != true and .isCompactSummary != true)
    | .type as $role | .timestamp as $at
    | (.message.content | if type == "string" then [{type: "text", text: .}] else . end)[]?
    | if .type == "text" then {role: $role, text: (.text | gsub("</?command-[a-z]+>"; " ")), at: $at}
      elif .type == "tool_use" then {role: "tool", text: (.name + "  " + ((.input.description // .input.command // .input.file_path // .input.pattern // .input.prompt // "") | tostring)), at: $at}
      else empty end' ;;
  codex) turns='
    select(.type == "response_item") | .timestamp as $at | .payload
    | if .type == "message" and (.role == "user" or .role == "assistant") then
        .role as $role | .content[]? | select(.type == "input_text" or .type == "output_text")
        | select((.text | startswith("<")) or (.text | startswith("# AGENTS.md")) | not) | {role: $role, text, at: $at}
      elif .type == "custom_tool_call" or .type == "function_call" or .type == "local_shell_call" then
        {role: "tool", text: ((.name // .type) + "  " + ((.input // .arguments // "") | tostring)), at: $at}
      else empty end' ;;
  cursor) turns='
    select(.role == "user" or .role == "assistant") | .role as $role | .message.content[]?
    | if .type == "text" then {role: $role, text: (.text | gsub("<timestamp>[^<]*</timestamp>"; "") | gsub("</?user_query>"; ""))}
      elif .type == "tool_use" then {role: "tool", text: (.name + "  " + ((.input.description // .input.command // .input.path // .input.file_path // .input.pattern // .input.query // "") | tostring))}
      else empty end' ;;
  *) echo '[]'; exit 0 ;;
esac
jq -c -n "[inputs | $turns
  | .text |= (gsub(\"^\\\\s+|\\\\s+\$\"; \"\") | if . == \"\" then . else . end)
  | select(.text | test(\"\\\\S\"))
  | if .role == \"tool\" then .text |= .[0:160] else .text |= .[0:6000] end]
  | .[-80:]" "$2"
