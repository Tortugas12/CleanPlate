---
name: pr-ship
description: Runs full checkFull gates (lintDebug, unit tests, redacted gitleaks), invokes read-only code-auditor, syncs SPEC.md, archives TASKS.md, and prepares manual git push summary. Don't use mid-feature before tasks pass.
---
# PR Ship

1. Run `./gradlew checkFull` (full Android `lintDebug`, all unit tests, and `gitleaks detect --redact --no-banner`).
2. Invoke the read-only `code-auditor` subagent to review the full diff against `SPEC.md` and `CONSTRAINTS.md`.
3. Fix any blocking audit findings without weakening tests or adding suppressions.
4. Sync `SPEC.md` to match what actually shipped, delete or archive disposable `TASKS.md`, and do **not** rewrite human-authored docs (`README.md`, `docs/integrations/*.md`)—defer doc generation to Gemini's `repo-ship` skill.
5. Never run `git push`. Output active branch, `git status --short`, verification pass counts, and a suggested conventional commit message for manual push.
