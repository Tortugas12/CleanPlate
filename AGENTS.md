# Working rules for CleanPlate

The single source of rules for every coding agent (Claude, Antigravity and any other) in this repository.
GitHub checks these rules. Several models work here, and shortcuts are caught.

## Start of every session
1. Read `docs/handoff.md` before anything else. Pick up where it left off.
2. Run `git status` and `git log --oneline -10`. If they disagree with the handoff, say so and trust git.
3. Read `docs/roadmap.md`, `docs/testing.md`, `docs/decisions/` and the project section at the end of this file.

## Working with the owner
- Explain things plainly. The owner has little programming experience.
- The budget is zero. Suggest free tools only.
- Plan larger changes with the owner before editing. Do not redo settled decisions.

## Branches
Start each piece of work on its own branch from an up-to-date `main`. Never commit to `main`.

| Prefix | Use | Version bump |
|---|---|---|
| `feat-` | New feature | minor (`1.4.2` to `1.5.0`), or major (`2.0.0`) when a roadmap section is finished |
| `fix-` | Bug fix | patch (`1.4.2` to `1.4.3`) |
| `UI-` | Interface change | patch |
| `chore-` | Tooling, cleanup, docs | none |
| `release-` | Publish a release | none, or raise it if that version is already released |

The version lives in `VERSION` (`major.minor.patch`). Only merging a `release-` branch publishes a
release, tagged `v<VERSION>`. Open one only when the owner asks for a release.

## While working
- Work in small steps. Every step that adds or changes behavior adds tests, and you confirm each new test
  fails without the change.
- After each push, wait for CI to finish. When it is green, write that commit's hash in `docs/handoff.md` as
  `Last green commit: <hash>`, update the rest of the handoff, then commit and push it.
- If you may be stopping (long task, limits, errors), update the handoff first, including what is broken.

## Fit the existing app
Every update must feel like part of the same solid, polished app.
- Before writing, read the code next to your change and follow its architecture: layers, folder layout, naming,
  state handling and error handling.
- Reuse existing components, theme colors, type, spacing, icons, motion and wording. No one-off styles.
- Match how similar screens and actions already behave, including loading, empty and error states.
- Compare new screens with existing ones during the audit. A mismatch is an issue to fix.
- A new pattern, restyle or restructure needs the owner's agreement first and a record in `docs/decisions/`.

## UI quality
How the app looks and moves matters as much as what it does. Working but plain or unfinished is not done.
- Every screen looks professional and complete: clear hierarchy, consistent spacing and alignment, and designed
  loading, empty, error, pressed and disabled states. No placeholder art or unstyled default controls.
- Do not settle for an element because it works. If it does not look good, improve or replace it.
- If Compose shapes or CSS cannot give a polished result, use real image files (vector, or high-resolution
  raster). Use only your own or free-licensed art, record its source and license in `docs/decisions/`, and
  keep file sizes small.
- Nothing appears, disappears or jumps without a transition: screens, popups, menus, lists, content and state
  changes all animate.
- Use rich motion: animated toggles, popups that drop and settle with gravity or spring physics, animated
  collapsible dropdowns and sections, and press feedback.
- Build these once as shared components with shared timing and easing, then reuse them.
- Motion stays quick and smooth, never blocks input, and respects the system's reduced-motion setting.
- Audit motion with animations switched on (screen recording or by hand). The GitHub emulator run switches
  them off, so it cannot judge this. If you could not watch it, say so and ask the owner to check.
- This applies to all UI you add or touch. Propose upgrades to other screens to the owner first.

## Tests are a contract
- Do not change, delete, rename or skip an existing test unless the requested change makes its expectation wrong.
- If a valid test fails, fix the code.
- If a test really must change, explain why in the PR and ask the owner to add the `test-change-approved` label.

## Before a pull request (all steps, in order)
1. Run the full test suite: `scripts/check.sh`.
2. Run the full audit described in the project section.
3. Audit the results: screenshots, logcat, crashes, freezes, layout problems and new warnings. A passing run
   with a visible problem still fails the audit. Projects without Android: run the app and use the new and
   nearby features the same way.
4. If anything fails or looks wrong, fix the code, then rerun the targeted test to confirm each fix.
5. Then run steps 1 to 3 again in full. Repeat steps 4 and 5 until a full run is clean with no issues.
6. Update the documentation (below), record the last green commit, push.
7. Only now create the PR, and fill in every part of its template with real results.

Any code change after the clean run means running the full suite and audit again.

## Documentation, updated in the same branch before the PR
- `CHANGELOG.md`: what changed, in plain language (`feat-`, `fix-`, `UI-`).
- `docs/handoff.md`: where things stand and what is next.
- `docs/roadmap.md`: status of the step.
- `docs/testing.md`, `README.md` and any other document the change made wrong.
- `docs/decisions/`: a short record for any choice that would be hard to undo.
- This file, if a rule changed (needs the owner's `guard-change-approved` label).

Read the documents again yourself. No check can tell whether they are accurate.

## Code limits
| What | Limit |
|---|---|
| File | 300 lines (checked by the rule guard) |
| Class | 200 lines |
| Function | 40 lines, or 60 for UI functions |
| Complexity of a function | 10 |
| Nesting | 4 levels |
| Parameters | 6 |

- Apart from file length, these are targets. Where this project's linter has its own limits, those are enforced.
- At a limit, split by responsibility. No god-files. Do not raise limits or add a baseline file.
- Files already over 300 lines may shrink but not grow, so split one when you need to add to it.
- A suppression needs a `Reason:` comment on the same line or the line above. Treat it as a last resort.
- Keep code efficient: remove dead code and reuse before writing new.
- Add a library only when it is free and maintained, and record why in `docs/decisions/`.

## Never
- Skip, disable, weaken or fake a test or check, or write code that only detects the test.
- Report a check as passing when you did not run it. Say what was not tested.
- Add an approval label yourself, or edit workflows, guard scripts or limits to get a green result.
- Force-push shared branches, push to `main`, or merge a PR unless the owner asks.
- Commit keys, passwords or tokens.

When you are stuck, stop, write it in the handoff and tell the owner.

## Project section

CleanPlate is a self-hosted Next.js web app, published as a Docker image.

`README.md` describes what the project does.

There are no instrumented tests run by `scripts/emulator.sh` here. For step 2 of "Before a pull request", audit with by running the app and using the new and nearby features, and say what was not tried.
