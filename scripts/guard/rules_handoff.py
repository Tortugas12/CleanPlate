"""The handoff must name a green commit that covers all the code in the branch."""
import re

from github import ci_passed
from paths import is_docs

GREEN_LINE = re.compile(r"^Last green commit:\s*`?([0-9a-f]{7,40})`?\s*$", re.MULTILINE)


def check_handoff(context):
    repo = context.repo
    match = GREEN_LINE.search(repo.read(repo.head, "docs/handoff.md") or "")
    if not match:
        return ["docs/handoff.md needs a line 'Last green commit: <hash>'."]
    sha = match.group(1)
    if not repo.is_ancestor(sha, repo.head) or repo.is_ancestor(sha, repo.base):
        return [f"Last green commit {sha} is not one of this branch's commits."]
    later = [path for path in repo.paths_between(sha, repo.head) if not is_docs(path)]
    if later:
        return [f"Code changed after the recorded green commit {sha}: {', '.join(later[:5])}"]
    full_sha = repo.git("rev-parse", sha).strip()
    if context.repository and not ci_passed(context.repository, full_sha):
        return [f"CI has not passed on the recorded commit {sha}."]
    return []
