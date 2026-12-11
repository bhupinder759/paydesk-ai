#!/bin/sh
# PreToolUse hook: block Read/Edit/Write on any .env file so secrets never enter Claude's context.
# Exit code 2 = block the tool call; stderr is shown to Claude as the reason.
if grep -Eq '"file_path" *: *"[^"]*(^|/)\.env"'; then
  echo "Blocked: .env holds secrets. Use .env.example instead." >&2
  exit 2
fi
exit 0
