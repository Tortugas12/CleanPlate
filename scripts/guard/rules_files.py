"""Protected files and file size."""
from paths import is_guarded, is_source

MAX_LINES = 300


def check_guarded_files(context):
    if "guard-change-approved" in context.labels:
        return []
    touched = {path for change in context.changes for path in (change.path, change.old_path) if is_guarded(path)}
    return [f"Protected file changed: {path} (needs the guard-change-approved label)" for path in sorted(touched)]


def check_file_size(context):
    problems = []
    for change in context.changes:
        if change.status == "D" or not is_source(change.path):
            continue
        length = len((context.repo.read(context.repo.head, change.path) or "").splitlines())
        if length <= MAX_LINES:
            continue
        before = (context.repo.read(context.repo.base, change.old_path) or "").splitlines()
        # Files that were already too big may shrink, never grow.
        if len(before) <= MAX_LINES or length > len(before):
            problems.append(f"{change.path} has {length} lines; the limit is {MAX_LINES}. Split it.")
    return problems
