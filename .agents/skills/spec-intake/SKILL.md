---
name: spec-intake
description: Validates SPEC.md contracts, inspects live Android/Linux repos with android describe, and slices approved tasks into TASKS.md via /plan /grill-me. Don't use for tiny fixes under 3 files with no schema or UI flow changes.
---
# Spec Intake

1. Read `SPEC.md`, `CONSTRAINTS.md`, and `ARCHITECTURE.md` (if present).
2. Verify `SPEC.md` defines observable outcomes, explicit non-goals, 5-touchpoint entity lifecycles (if persisting data), failure modes, and testable acceptance criteria.
3. Inspect the live repo on disk (`android describe` for Android repos, `rg` for symbols/callers)—never rely on stale line numbers.
4. Interview the user one question at a time with a recommended default to resolve any remaining code-level trade-offs.
5. Produce a formal Implementation Plan and slice work into small, independently compilable tasks in `TASKS.md`, then pause for human approval (`Ctrl+R`) before editing any file.
