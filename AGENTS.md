# Repository Agent Constitution

## Workflow Contract
1. **Plan First (`/plan /grill-me`):** Read `SPEC.md`, `CONSTRAINTS.md`, and live code (`rg`, `android describe`) before editing. Slice work into small, independently compilable tasks in `TASKS.md` and wait for human approval (`Ctrl+R`).
2. **One Bounded Task at a Time:** Implement only the files scoped to the active task in `TASKS.md`. Write or update unit tests first, clear `checkFast` and `checkTask`, commit locally, and run `/compact <next-task>`.
3. **2-Retry Circuit Breaker:** If a build, lint, or test failure repeats twice, stop patching. Under Orchestrator (Neon), let Neon revise the plan; on standalone Hydrogen, `/rewind` and escalate to `android-debugger` (Neon).
4. **Independent Audit Before Shipping:** Run `./gradlew checkFull`, invoke the read-only `code-auditor` subagent on the diff, sync `SPEC.md` with what shipped, and archive/delete disposable `TASKS.md`.
5. **Manual Push Only:** Never run `git push`. Output `git status --short`, verification pass counts, and a suggested conventional commit message for manual review.

## Key Files
- `SPEC.md` — Active feature contract, non-goals, and acceptance criteria.
- `CONSTRAINTS.md` — Mechanical Gradle quality gates, Compose/hardware rules, and banned shortcuts.
- `ARCHITECTURE.md` — Module boundaries and invariants (updated post-testing via `repo-ship`).
- `gradle/gradle-daemon-jvm.properties` — Pinned JDK 21 Gradle daemon toolchain (do not delete).
