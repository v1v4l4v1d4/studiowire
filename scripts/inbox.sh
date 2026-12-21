#!/bin/sh
# Antigravity starts this worker with its own agentapi environment.
set -eu
umask 077
cd "${ANTIGRAVITY_EXECUTABLE_DATA_DIR:?Sidecar data directory required}"
command -v agentapi >/dev/null
while :; do
  : > alive
  for job in request-*; do
    [ -d "$job" ] && [ -f "$job/ready" ] || continue
    mv "$job/ready" "$job/claimed" 2>/dev/null || continue
    code=0
    if [ -f "$job/create-project" ]; then
      project_id=$(cat "$job/create-project")
      curl -fsS --max-time 20 -X POST \
        "http://${ANTIGRAVITY_LS_ADDRESS:?LS address required}/product.v1.ConversationService/CreateConversation" \
        -H "Content-Type: application/json" \
        -H "Connect-Protocol-Version: 1" \
        -H "x-antigravity-csrf-token: ${ANTIGRAVITY_CSRF_TOKEN:-}" \
        -d "{\"projectId\":\"$project_id\"}" > "$job/result" 2>&1 || code=$?
    else
      destination=$(cat "$job/id")
      set -- send-message
      if [ -f "$job/title" ]; then set -- "$@" "--title=$(cat "$job/title")"; fi
      if [ -f "$job/as-user" ]; then set -- "$@" --as-user; fi
      agentapi "$@" "$destination" "$(cat "$job/claimed")" > "$job/result" 2>&1 || code=$?
    fi
    printf '%s\n' "$code" > "$job/pending-status"
    mv "$job/pending-status" "$job/status"
  done
  sleep 1
done
