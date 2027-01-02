#!/usr/bin/env bash
# Every check, the same locally and in CI: the rule guard's tests, then this project's own checks.
set -euo pipefail
cd "$(dirname "$0")/.."
python3 -m unittest discover -q -s scripts/guard
version="$(tr -d '[:space:]' < VERSION)"
grep -q "\"version\": \"$version\"" package.json ||
  { echo "ERROR: VERSION is $version, but package.json says something else."; exit 1; }
npm ci
npm run typecheck
npm run lint
npm test
npm run build
echo "All checks passed."
