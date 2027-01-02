"""Check a branch against the rules in AGENTS.md. Usage: python3 scripts/guard --base main --branch feat-x"""
import argparse
import sys
from dataclasses import dataclass

from repo import Repo
from rules_branch import branch_kind, check_branch, check_documents, check_version
from rules_files import check_file_size, check_guarded_files
from rules_handoff import check_handoff
from rules_tests import check_existing_tests, check_suppressions, check_tests_added, check_weakened_build

CHECKS = (
    check_branch, check_version, check_documents, check_tests_added, check_existing_tests,
    check_weakened_build, check_suppressions, check_guarded_files, check_file_size, check_handoff,
)


@dataclass
class Context:
    repo: Repo
    branch: str
    kind: str
    labels: set
    repository: str
    changes: list


def run(args):
    repo = Repo(args.root, args.base, args.head)
    labels = {label for label in args.labels.split(",") if label}
    kind = branch_kind(args.branch)
    context = Context(repo, args.branch, kind, labels, args.repository, repo.changes())
    return [problem for check in CHECKS for problem in check(context)]


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("--base", required=True)
    parser.add_argument("--head", default="HEAD")
    parser.add_argument("--branch", required=True)
    parser.add_argument("--labels", default="")
    parser.add_argument("--repository", default="", help="owner/name; verifies the green commit on GitHub")
    parser.add_argument("--root", default=".")
    problems = run(parser.parse_args(argv))
    for problem in problems:
        print(f"FAIL: {problem}")
    print(f"{len(problems)} problem(s).")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
