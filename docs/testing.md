# Testing

`scripts/check.sh` runs everything CI's `verify` job runs. GitHub also scans for committed keys (`secrets`), checks
the rules on pull requests (`guard`), and publishes a release when a `release-` branch is merged.

## Settings only the owner can change
- Protect `main`: require a pull request, an up-to-date branch, and the `verify`, `secrets` and `guard` checks.
- Create the labels `test-change-approved` and `guard-change-approved`. Only the owner adds them.
