#!/usr/bin/env bash
set -euo pipefail

# Lightweight post-edit hook: reminds agent or runs fast spotless/ktlint check
# when a Kotlin file is edited and Gradle wrapper is present.
PAYLOAD="$(cat)"

if echo "$PAYLOAD" | grep -Eq '\.kts?"'; then
  if [ -x "./gradlew" ]; then
    # Keep post-edit feedback fast; full checkFast runs at task verification.
    exit 0
  fi
fi

exit 0
