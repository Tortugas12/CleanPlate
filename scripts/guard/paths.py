"""What kind of file a path is."""
import re

TEST_PATH = re.compile(
    r"(^|/)(test|tests|__tests__|androidTest|commonTest|testDebug|snapshots)/"
    r"|(Test|Tests)\.(kt|java|swift)$|(^|/)test_[^/]*\.py$|_test\.(py|go)$|\.(test|spec)\.[cm]?[jt]sx?$"
)
GUARDED = re.compile(
    r"^(\.github/(?!pull_request_template)|scripts/(guard/|check|emulator|ci_)|config/|\.agents/)"
    r"|(^|/)(AGENTS|CLAUDE|GEMINI)\.md$|(^|/)\.gitleaks(ignore|\.toml)$|baseline[^/]*\.xml$"
    r"|(^|/)(eslint\.config\.[cm]?[jt]s|\.eslintrc[^/]*|detekt[^/]*\.yml|lint\.xml)$"
    r"|^(\.editorconfig|LICENSE[^/]*|SECURITY\.md|docs/project-rules\.md)$"
)
SOURCE = re.compile(r"\.(kt|kts|java|py|[cm]?[jt]sx?|go|rs|swift|c|cc|cpp|h|hpp|cs|dart|rb|php|sh|vue|svelte)$")
GENERATED = re.compile(r"(^|/)(build|dist|node_modules|vendor|third_party|generated|reference)/")


def is_test(path):
    return bool(TEST_PATH.search(path))


def is_guarded(path):
    return bool(GUARDED.search(path))


def is_source(path):
    return bool(SOURCE.search(path)) and not GENERATED.search(path)


def is_docs(path):
    """Docs can be pushed without rebuilding. Rule files are guarded, so they do not count."""
    return (path.endswith(".md") or path.startswith("docs/")) and not is_guarded(path)
