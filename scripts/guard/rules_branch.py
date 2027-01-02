"""Branch name, version bump and required documents."""
import re

PREFIXES = ("feat", "UI", "fix", "chore", "release")
BRANCH = re.compile(rf"^({'|'.join(PREFIXES)})-[A-Za-z0-9._-]+$")
VERSION = re.compile(r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$")


def branch_kind(branch):
    match = BRANCH.match(branch)
    return match.group(1) if match else None


def check_branch(context):
    if context.kind:
        return []
    return [f"Branch '{context.branch}' must be named feat-*, UI-*, fix-*, chore-* or release-*."]


def parse_version(text):
    match = VERSION.match((text or "").strip())
    return tuple(int(part) for part in match.groups()) if match else None


def allowed_versions(kind, old):
    major, minor, patch = old
    if kind == "feat":
        return [(major, minor + 1, 0), (major + 1, 0, 0)]
    if kind in ("fix", "UI"):
        return [(major, minor, patch + 1)]
    if kind == "release":
        return [old, (major, minor, patch + 1), (major, minor + 1, 0), (major + 1, 0, 0)]
    return [old]


def check_version(context):
    repo = context.repo
    new = parse_version(repo.read(repo.head, "VERSION"))
    if new is None:
        return ["VERSION must exist and look like 1.4.2."]
    old = parse_version(repo.read(repo.base, "VERSION"))
    if old is None or not context.kind:
        return []
    allowed = allowed_versions(context.kind, old)
    if new in allowed:
        return []
    wanted = " or ".join(".".join(map(str, version)) for version in allowed)
    return [f"VERSION is {'.'.join(map(str, new))}; a {context.kind}- branch needs {wanted}."]


def check_documents(context):
    changed = {change.path for change in context.changes if change.status != "D"}
    required = ["docs/handoff.md"]
    if context.kind != "chore":
        required.append("CHANGELOG.md")
    return [f"{path} was not updated in this branch." for path in required if path not in changed]
