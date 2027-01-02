"""Print 'full=false' only when a push adds nothing but docs on top of a commit that already passed."""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "guard"))

from github import ci_passed  # noqa: E402  Reason: the path must be set first.
from paths import is_docs  # noqa: E402  Reason: the path must be set first.
from repo import Repo  # noqa: E402  Reason: the path must be set first.


def needs_full_run(before, head, repository):
    try:
        repo = Repo(".", before, head)
        if repo.base != repo.git("rev-parse", before).strip():
            return True
        if not all(is_docs(path) for path in repo.paths_between(before, head)):
            return True
        return not ci_passed(repository, repo.base)
    except Exception as error:  # Reason: any doubt means running everything.
        print(f"Running everything: {error}", file=sys.stderr)
        return True


if __name__ == "__main__":
    full = needs_full_run(os.environ.get("BEFORE", ""), "HEAD", os.environ.get("GITHUB_REPOSITORY", ""))
    print(f"full={'true' if full else 'false'}")
