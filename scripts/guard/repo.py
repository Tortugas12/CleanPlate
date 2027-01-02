"""Read-only access to the git history being checked. Never checks out or runs the code under review."""
import subprocess
from dataclasses import dataclass, field


@dataclass
class Change:
    status: str  # A, M, D or R
    path: str
    old_path: str
    added: list = field(default_factory=list)
    removed: list = field(default_factory=list)
    binary: bool = False


class Repo:
    def __init__(self, root, base, head):
        self.root = root
        self.head = head
        self.base = self.git("merge-base", base, head).strip()

    def git(self, *args):
        command = ["git", "-C", self.root, "-c", "core.quotePath=false", *args]
        return subprocess.run(command, check=True, capture_output=True, text=True, errors="replace").stdout

    def read(self, ref, path):
        """File content at a commit, or None when the file does not exist there."""
        try:
            return self.git("show", f"{ref}:{path}")
        except subprocess.CalledProcessError:
            return None

    def is_ancestor(self, older, newer):
        command = ["git", "-C", self.root, "merge-base", "--is-ancestor", older, newer]
        return subprocess.run(command, capture_output=True).returncode == 0

    def paths_between(self, older, newer):
        return self.git("diff", "--name-only", "--no-renames", older, newer).splitlines()

    def changes(self):
        fields = self.git("diff", "--name-status", "-M", "-z", self.base, self.head).split("\0")
        items = iter(fields[:-1])
        result = []
        for status in items:
            old_path = next(items)
            path = next(items) if status[0] in "RC" else old_path
            result.append(self._load(Change(status[0], path, old_path)))
        return result

    def _load(self, change):
        paths = sorted({change.old_path, change.path})
        patch = self.git("diff", "-M", "--unified=0", self.base, self.head, "--", *paths)
        in_hunk = False
        for line in patch.splitlines():
            if line.startswith("@@"):
                in_hunk = True
            elif line.startswith("Binary files"):
                change.binary = True
            elif in_hunk and line.startswith("+"):
                change.added.append(line[1:])
            elif in_hunk and line.startswith("-"):
                change.removed.append(line[1:])
        return change
