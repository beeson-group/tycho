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
def jobs_that_run(tmp_path):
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
        asked = dict(line.split("=") for line in output.read_text().splitlines())
        assert set(asked.values()) <= {"true", "false"}
        return {name for name, runs in asked.items() if runs == "true"}

    return run


@pytest.mark.parametrize(
    "changed",
    [
        ["web/src/x.ts"],
        ["spec/scene.schema.json"],
        ["src/pytycho/scene.py"],
        ["examples/zeta/build.py"],
        ["docs/quickstart.md"],
        ["talk/brand/logo.svg"],
        [".github/workflows/ci.yml"],
        ["pyproject.toml"],
        ["uv.lock"],
        ["hatch_build.py"],
        ["THIRD_PARTY_NOTICES.md"],
        ["README.md", "web/package.json"],
        ["observer/build.py", "web/src/x.ts"],
    ],
)
def test_a_pull_request_that_changes_a_path_read_by_the_runtime_tests_runs_all_of_them(jobs_that_run, changed):
    assert jobs_that_run(changed) == {"web"}


@pytest.mark.parametrize(
    "changed",
    [
        ["observer/build.py"],
        ["observer/catalog/catalog.js", "AGENTS.md"],
        ["observer/observer.css", "tests/test_observer.py"],
    ],
)
def test_a_pull_request_that_changes_tycho_observer_and_no_other_path_of_the_runtime_tests_runs_only_those_that_read_tycho_observer(
    jobs_that_run, changed
):
    assert jobs_that_run(changed) == {"observer"}


@pytest.mark.parametrize(
    "changed",
    [
        ["README.md"],
        ["AGENTS.md", "LICENSING.md"],
        ["tests/test_scene.py"],
        ["talk/editor/x.js"],
        [".github/workflows/pages.yml"],
        ["websites/x"],
        ["tests/observer/x.py"],
        [],
    ],
)
def test_a_pull_request_that_changes_only_other_paths_skips_the_runtime_tests(jobs_that_run, changed):
    assert jobs_that_run(changed) == set()


@pytest.mark.parametrize("event", ["push", "workflow_dispatch"])
def test_a_push_and_a_manual_run_run_all_the_runtime_tests(jobs_that_run, event):
    assert jobs_that_run([], event=event) == {"web"}


@pytest.mark.parametrize("name", ["web", "observer"])
def test_each_job_of_runtime_tests_runs_only_when_the_paths_ask_for_it(name):
    assert f"    needs: [changes]\n    if: needs.changes.outputs.{name} == 'true'\n" in job(name)


def test_the_job_of_tycho_observer_runs_the_tests_that_read_tycho_observer_by_the_npm_script_that_developers_run():
    assert "      - run: npm run test:observer\n" in job("observer")


def test_every_runtime_test_is_in_one_part_of_the_job_of_the_runtime():
    assert "      - run: npm test -- ${{ matrix.tests }}\n" in job("web")
    parts = re.findall(r"^            tests: (.*)$", job("web"), re.MULTILINE)
    others = [part.removeprefix("--exclude 'test/layout-shift*' --shard=") for part in parts if part != "test/layout-shift"]
    assert len(others) == len(parts) - 1
    assert others == [f"{k}/{len(others)}" for k in range(1, len(others) + 1)]


def test_the_required_check_allows_only_a_skip_of_the_two_jobs_of_runtime_tests_and_needs_every_job():
    needed = re.search(r"^    needs: \[(.*)\]$", job("pass"), re.MULTILINE)
    assert needed is not None
    jobs = set(re.findall(r"^  ([a-z-]+):$", WORKFLOW.split("\njobs:\n")[1], re.MULTILINE)) - {"pass"}
    assert set(needed[1].split(", ")) == jobs
    assert re.findall(r"^          allowed-skips: (.*)$", job("pass"), re.MULTILINE) == ["web, observer"]


def test_the_tests_over_every_tracked_file_run_on_every_pull_request_by_the_npm_script_that_developers_run():
    assert "if:" not in job("repository")
    assert "      - run: npm run test:repository\n" in job("repository")
