"""New work brings tests; existing tests are not weakened."""
import re

from paths import is_source, is_test

SKIP_MARKER = re.compile(
    r"@Ignore\b|@Disabled\b|\b(it|test|describe)\.(skip|only|todo)\b|\bx(it|describe)\(|pytest\.mark\.(skip|xfail)"
    r"|@unittest\.skip|\bt\.Skip\(|assume(True)?\(false"
)
WEAKENED_BUILD = re.compile(r"ignoreFailures|abortOnError\s*=?\s*false|passWithNoTests|continue-on-error")
PACKAGE_CHECK = re.compile(r'^\s*"(test|lint|typecheck|build)"\s*:')
SUPPRESSION = re.compile(r"@Suppress\b|eslint-disable|#\s*noqa|@ts-ignore|@ts-nocheck")


def check_tests_added(context):
    if context.kind not in ("feat", "fix"):
        return []
    if any(is_test(change.path) and change.added for change in context.changes):
        return []
    return [f"A {context.kind}- branch must add tests."]


def check_existing_tests(context):
    if "test-change-approved" in context.labels:
        return []
    problems = []
    for change in context.changes:
        if change.status != "A" and is_test(change.old_path):
            if change.status in "DR" or change.removed or change.binary:
                problems.append(f"Existing test changed, moved or deleted: {change.old_path}")
        if is_test(change.path) and any(SKIP_MARKER.search(line) for line in change.added):
            problems.append(f"Test skip or focus marker added: {change.path}")
    return [f"{problem} (needs the test-change-approved label)" for problem in problems]


def check_weakened_build(context):
    if "guard-change-approved" in context.labels:
        return []
    problems = []
    for change in context.changes:
        if is_source(change.path) and any(WEAKENED_BUILD.search(line) for line in change.added):
            if not change.path.startswith("scripts/guard/"):
                problems.append(f"{change.path} switches off a failure (needs guard-change-approved).")
        if change.path.endswith("package.json") and any(PACKAGE_CHECK.match(line) for line in change.removed):
            problems.append(f"{change.path} changes a check script (needs guard-change-approved).")
    return problems


def check_suppressions(context):
    problems = []
    for change in context.changes:
        if not is_source(change.path) or change.path.startswith("scripts/guard/"):
            continue
        lines = (context.repo.read(context.repo.head, change.path) or "").splitlines()
        added = set(change.added)
        for number, line in enumerate(lines):
            nearby = "\n".join(lines[max(0, number - 1):number + 1])
            if line in added and SUPPRESSION.search(line) and "Reason:" not in nearby:
                problems.append(f"{change.path}:{number + 1} suppression without a 'Reason:' comment.")
    return problems
