# 1. Shared agent rules and checks

- Status: accepted
- Decision: use the owner's generic rules and GitHub checks, as used in their other projects.
- Why: several models work here, so GitHub checks the rules instead of trusting them.
- Consequences: branches are named `feat-`, `fix-`, `UI-` or `chore-`. `VERSION` is the app version, and a release
  is tagged when it changes on `main`. Existing workflows are unchanged.
