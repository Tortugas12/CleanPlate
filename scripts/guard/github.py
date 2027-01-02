"""The one question asked of GitHub: did the CI job pass on a commit?"""
import json
import os
import urllib.request

CI_JOB = "verify"


def ci_passed(repository, sha):
    url = f"https://api.github.com/repos/{repository}/commits/{sha}/check-runs?check_name={CI_JOB}"
    headers = {"Accept": "application/vnd.github+json", "Authorization": f"Bearer {os.environ['GITHUB_TOKEN']}"}
    with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=30) as response:
        runs = json.load(response)["check_runs"]
    return any(run["conclusion"] == "success" and run["app"]["slug"] == "github-actions" for run in runs)
