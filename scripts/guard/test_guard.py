import contextlib
import importlib.util
import io
import os
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
SPEC = importlib.util.spec_from_file_location("guard_main", os.path.join(HERE, "__main__.py"))
guard = importlib.util.module_from_spec(SPEC)
sys.modules["guard_main"] = guard
SPEC.loader.exec_module(guard)

OLD_TEST = "def test_one():\n    assert 1 == 1\n"


class GuardTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.root = self.folder.name
        self.git("init", "-q", "-b", "main")
        self.write("VERSION", "1.4.2\n")
        self.write("CHANGELOG.md", "# Changelog\n")
        self.write("docs/handoff.md", "Last green commit: none\n")
        self.write("tests/test_old.py", OLD_TEST)
        self.commit()
        self.git("checkout", "-q", "-b", "work")

    def tearDown(self):
        self.folder.cleanup()

    def git(self, *args):
        identity = ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"]
        command = ["git", "-C", self.root, *identity, *args]
        return subprocess.run(command, check=True, capture_output=True, text=True).stdout.strip()

    def write(self, path, text):
        full = os.path.join(self.root, path)
        os.makedirs(os.path.dirname(full), exist_ok=True)
        with open(full, "w", encoding="utf-8") as handle:
            handle.write(text)

    def commit(self):
        self.git("add", "-A")
        self.git("commit", "-q", "-m", "c")
        return self.git("rev-parse", "HEAD")

    def good_feature(self, version="1.5.0", extra=()):
        """A branch that follows every rule, plus whatever the test adds."""
        self.write("src/app.py", "x = 1\n")
        self.write("tests/test_new.py", "def test_new():\n    assert True\n")
        self.write("VERSION", version + "\n")
        self.write("CHANGELOG.md", "# Changelog\n- new\n")
        for path, text in extra:
            self.write(path, text)
        green = self.commit()
        self.write("docs/handoff.md", f"Last green commit: {green}\n")
        self.commit()

    def check(self, branch="feat-x", labels=""):
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            guard.main(["--root", self.root, "--base", "main", "--branch", branch, "--labels", labels])
        return output.getvalue()

    def assert_fails(self, text, **kwargs):
        self.assertIn(text, self.check(**kwargs))

    def assert_clean(self, **kwargs):
        self.assertEqual("0 problem(s).\n", self.check(**kwargs))

    def test_good_feature_passes(self):
        self.good_feature()
        self.assert_clean()

    def test_major_bump_passes(self):
        self.good_feature("2.0.0")
        self.assert_clean()

    def test_release_branch_keeps_or_raises_the_version(self):
        self.good_feature("1.4.2")
        self.assert_clean(branch="release-1.4.2")
        self.write("VERSION", "1.4.1\n")
        self.commit()
        self.assert_fails("a release- branch needs", branch="release-1.4.2")

    def test_branch_name(self):
        self.good_feature()
        self.assert_fails("must be named", branch="feature/x")

    def test_version_bump_per_prefix(self):
        self.good_feature("1.4.3")
        self.assert_fails("needs 1.5.0")
        self.assert_clean(branch="fix-x")
        self.assert_clean(branch="UI-x")
        self.assert_fails("needs 1.4.2", branch="chore-x")

    def test_documents_required(self):
        self.write("src/app.py", "x = 1\n")
        self.commit()
        report = self.check()
        self.assertIn("CHANGELOG.md was not updated", report)
        self.assertIn("docs/handoff.md was not updated", report)
        self.assertIn("must add tests", report)

    def test_changed_old_test_needs_label(self):
        self.good_feature(extra=[("tests/test_old.py", OLD_TEST.replace("== 1", "== 2"))])
        self.assert_fails("Existing test changed")
        self.assert_clean(labels="test-change-approved")

    def test_appending_to_old_test_passes(self):
        self.good_feature(extra=[("tests/test_old.py", OLD_TEST + "\ndef test_two():\n    assert 2\n")])
        self.assert_clean()

    def test_deleted_old_test(self):
        os.remove(os.path.join(self.root, "tests/test_old.py"))
        self.good_feature()
        self.assert_fails("tests/test_old.py")

    def test_skip_marker(self):
        self.good_feature(extra=[("tests/test_skip.py", "@unittest.skip('later')\ndef test_x():\n    pass\n")])
        self.assert_fails("skip or focus marker")

    def test_weakened_build(self):
        self.good_feature(extra=[("app/build.gradle.kts", "tasks { ignoreFailures = true }\n")])
        self.assert_fails("switches off a failure")

    def test_suppression_needs_reason(self):
        self.good_feature(extra=[("src/a.kt", '@Suppress("x")\nfun a() = 1\n')])
        self.assert_fails("suppression without")

    def test_suppression_with_reason_passes(self):
        self.good_feature(extra=[("src/a.kt", '// Reason: generated API.\n@Suppress("x")\nfun a() = 1\n')])
        self.assert_clean()

    def test_protected_file_needs_label(self):
        self.good_feature(extra=[(".github/workflows/ci.yml", "name: x\n")])
        self.assert_fails("Protected file changed")
        self.assert_clean(labels="guard-change-approved")

    def test_long_file(self):
        self.good_feature(extra=[("src/big.py", "x = 1\n" * 301)])
        self.assert_fails("the limit is 300")

    def test_code_after_green_commit(self):
        self.good_feature()
        self.write("src/app.py", "x = 2\n")
        self.commit()
        self.assert_fails("Code changed after")

    def test_green_commit_from_main_rejected(self):
        self.good_feature()
        self.write("docs/handoff.md", f"Last green commit: {self.git('rev-parse', 'main')}\n")
        self.commit()
        self.assert_fails("not one of this branch's commits")


if __name__ == "__main__":
    unittest.main()
