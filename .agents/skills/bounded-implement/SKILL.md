---
name: bounded-implement
description: Implements exactly one bounded task from TASKS.md with tests first, strict file scope, CONSTRAINTS.md checks, local commit, and /compact handoff. Don't use for multi-phase auto-runs or architecture planning.
---
# Bounded Implement

1. Select only the next single unchecked task in `TASKS.md`.
2. Write or update failing unit tests matching that task's acceptance criteria first.
3. Edit only the files scoped to that task while obeying every floor rule in `CONSTRAINTS.md` (no unexplained `@SuppressLint`, no `TODO()` stubs, no deleted tests, no root-host high-frequency state streams).
4. Run `./gradlew checkFast`, then `./gradlew checkTask` (plus `android preview` for Jetpack Compose UI changes).
5. When green, mark the task complete in `TASKS.md`, create a clean local commit, and instruct the session to run `/compact <next-task>` before starting the next slice.
