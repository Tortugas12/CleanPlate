# Handoff

Read this first. Keep it short and current: replace old content, do not pile it up.

Last green commit: 1a00829637c0d43d6f864b07e66efd665aef79c4

## Current branch
`chore-agent-rules`: adds the shared rules and checks. No pull request yet.

## Next step
Not recorded yet. Ask the owner.

## Known problems and what was not tested
- The rule guard and the release workflow do not run until they are on `main`.
- Releases now start only when a merge changes `VERSION` (`chore-release-on-version-change`).
