import os
import re
import subprocess
import textwrap
from pathlib import Path

import pytest

WORKFLOW = (Path(__file__).parents[1] / ".github/workflows/ci.yml").read_text()


def job(name):
    block = re.search(rf"^  {name}:\n((?:    .*\n|\n)+)", WORKFLOW, re.MULTILINE)
    assert block is not None
    return block[1]


@pytest.fixture
def web_runs(tmp_path):
    block = re.search(r"^        id: paths\n(?:        .*\n)*?        run: \|\n((?:          .*\n|\n)+)", job("changes"), re.MULTILINE)
    assert block is not None
    script = 'git() { printf "%s\\n" "$*" > git-call; printf "%s" "$TEST_CHANGED"; }\n' + textwrap.dedent(block[1])

    def run(changed, *, event="pull_request"):
        output = tmp_path / "output"
        output.write_text("")
        result = subprocess.run(
            ["bash", "-e", "-c", script],
            cwd=tmp_path,
            env={**os.environ, "EVENT": event, "GITHUB_OUTPUT": str(output), "TEST_CHANGED": "\n".join(changed)},
            capture_output=True,
            check=False,
            text=True,
            timeout=10,
        )
        assert result.returncode == 0, result.stderr
        if event == "pull_request":
            assert (tmp_path / "git-call").read_text() == "diff --name-only HEAD^1 HEAD\n"
        return {"web=true\n": True, "web=false\n": False}[output.read_text()]

    return run


@pytest.mark.parametrize(
    "changed",
    [
        ["web/src/x.ts"],
        ["spec/scene.schema.json"],
        ["site/build.py"],
        ["src/pytycho/scene.py"],
        ["examples/zeta/build.py"],
        ["docs/format.md"],
        ["talk/brand/logo.svg"],
        [".github/workflows/ci.yml"],
        ["pyproject.toml"],
        ["uv.lock"],
        ["hatch_build.py"],
        ["THIRD_PARTY_NOTICES.md"],
        ["README.md", "web/package.json"],
    ],
)
def test_a_pull_request_that_changes_a_path_read_by_the_runtime_tests_runs_them(web_runs, changed):
    assert web_runs(changed)


@pytest.mark.parametrize(
    "changed",
    [
        ["README.md"],
        ["CHANGELOG.md", "GLOSSARY.md"],
        ["tests/test_scene.py"],
        ["talk/editor/x.js"],
        [".github/workflows/pages.yml"],
        ["websites/x"],
        [],
    ],
)
def test_a_pull_request_that_changes_only_other_paths_skips_the_runtime_tests(web_runs, changed):
    assert not web_runs(changed)


@pytest.mark.parametrize("event", ["push", "workflow_dispatch"])
def test_a_push_and_a_manual_run_run_the_runtime_tests(web_runs, event):
    assert web_runs([], event=event)


def test_the_runtime_job_runs_only_when_the_paths_ask_for_it():
    assert "    needs: [changes]\n    if: needs.changes.outputs.web == 'true'\n" in job("web")


def test_the_required_check_allows_only_a_skip_of_the_runtime_job_and_needs_every_job():
    needed = re.search(r"^    needs: \[(.*)\]$", job("pass"), re.MULTILINE)
    assert needed is not None
    jobs = set(re.findall(r"^  ([a-z-]+):$", WORKFLOW.split("\njobs:\n")[1], re.MULTILINE)) - {"pass"}
    assert set(needed[1].split(", ")) == jobs
    assert re.findall(r"^          allowed-skips: (.*)$", job("pass"), re.MULTILINE) == ["web"]


def test_the_tests_over_every_tracked_file_run_on_every_pull_request_by_the_npm_script_that_developers_run():
    assert "if:" not in job("repository")
    assert "      - run: npm run test:repository\n" in job("repository")
