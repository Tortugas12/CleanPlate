#!/usr/bin/env bash
set -euo pipefail

# Reads tool payload JSON from stdin and deterministically blocks:
# 1. Unapproved git push commands (unless ALLOW_AGENT_GIT_PUSH=1 is exported)
# 2. Destructive git force-pushes
# 3. Staging/committing Android signing secrets or .env files

PAYLOAD="$(cat)"

if echo "$PAYLOAD" | grep -Eiq 'git[[:space:]]+push[[:space:]].*(--force|-f\b)'; then
  echo '{"decision":"deny","reason":"Destructive git force-push is blocked by .agents/hooks.json."}'
  exit 0
fi

if echo "$PAYLOAD" | grep -Eiq 'git[[:space:]]+push(\b|$)'; then
  if [ "${ALLOW_AGENT_GIT_PUSH:-0}" != "1" ]; then
    echo '{"decision":"deny","reason":"Manual git push policy enforced: verify on hardware and push manually (or set ALLOW_AGENT_GIT_PUSH=1)."}'
    exit 0
  fi
fi

if echo "$PAYLOAD" | grep -Eiq 'git[[:space:]]+(add|commit).*(\.(jks|keystore)|key\.properties|\.env)'; then
  echo '{"decision":"deny","reason":"Blocked attempt to stage or commit signing keys or .env secrets."}'
  exit 0
fi

echo '{"decision":"allow"}'
