from __future__ import annotations

import importlib.util
import json
import math
import shutil
import subprocess
from pathlib import Path

import pytest

import pytycho as ty

ROOT = Path(__file__).resolve().parents[1]
ORBITS = json.loads((ROOT / "spec" / "objects" / "orbits.json").read_text())["orbits"]
IMAGE = "https://github.com/user-attachments/assets/3a760809-61b1-472b-a787-a1f03eeb581e"
VIDEO = "https://github.com/user-attachments/assets/90806fb1-3561-40b3-9fa0-910f86fe08f4"
ATTACHED = "https://github.com/user-attachments/files/123456/orbit.json"
URL = "https://github.com/beeson-group/tycho/pull/300"


def _module():
    spec = importlib.util.spec_from_file_location("contribute", ROOT / ".github" / "contribute.py")
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


contribute = _module()


def orbit(name, **parameters):
    obj = {"kind": "periodic-orbit", "recipe": ORBITS[name]["recipe"]}
    if parameters:
        obj["parameters"] = parameters
    return obj


def text(*objects):
    return json.dumps({"format": "tycho-objects", "version": "1.0", "objects": list(objects)})


def form(obj="", author="Ada Lovelace", credit="", method="Differential correction", files=f"![orbit]({IMAGE})", license=True):
    values = {
        "Object": f"```json\n{obj}\n```" if obj else "_No response_",
        "Author": author or "_No response_",
        "Credit": credit or "_No response_",
        "Method": method or "_No response_",
        "Files": files or "_No response_",
        "License": f"- [{'X' if license else ' '}] I agree to publish the data of this object under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).",
    }
    return "\n\n".join(f"### {name}\n\n{value}" for name, value in values.items())


class Runner:
    def __init__(self, branches=(), refuse="", failing=()):
        self.calls = []
        self.branches = set(branches)
        self.refuse = refuse
        self.failing = list(failing)
        self.code = None

    def __call__(self, args, *, input=None, check=True):
        assert isinstance(args, list)
        assert all(isinstance(a, str) for a in args)
        self.calls.append((args, input))
        code, out, err = 0, "", ""
        if args[:2] == ["git", "ls-remote"]:
            code = 0 if args[-1].removeprefix("contribution/") in self.branches else 2
        elif args[:3] == ["gh", "pr", "create"]:
            code, out, err = (1, "", self.refuse) if self.refuse else (0, URL + "\n", "")
        if self.failing and args[: len(self.failing)] == self.failing:
            code, err = 1, "the command failed"
        if check and code != 0:
            raise subprocess.CalledProcessError(code, args, out, err)
        return subprocess.CompletedProcess(args, code, out, err)

    def named(self, *prefix):
        return [(args, data) for args, data in self.calls if args[: len(prefix)] == list(prefix)]

    def comment(self):
        (_, data), *_ = self.named("gh", "issue", "comment")
        return data


class Submit:
    def __init__(self, folder):
        self.folder = folder

    def __call__(self, body, *, runner=None, fetch=None, repository="beeson-group/tycho", existing=()):
        shutil.rmtree(self.folder, ignore_errors=True)
        if existing:
            self.folder.mkdir()
            for obj in existing:
                ty.write(self.folder / f"{ty.identifier(obj)}.tyo", [obj])
        event = self.folder.parent / "event.json"
        issue = {"number": 7, "title": "Object x", "body": body, "user": {"login": "ada-l", "id": 4242}}
        event.write_text(json.dumps({"issue": issue, "repository": {"default_branch": "main"}}))
        runner = runner or Runner()
        env = {"GITHUB_EVENT_PATH": str(event), "GITHUB_REPOSITORY": repository}
        runner.code = contribute.main(env, runner, fetch or (lambda url: pytest.fail(f"downloaded {url}")), self.folder)
        return runner


@pytest.fixture
def submit(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    return Submit(tmp_path / "contributions")


def test_a_valid_periodic_orbit_is_opened_as_a_pull_request_with_the_author_as_co_author(submit):
    halo = orbit("earth-moon-halo")
    ident = ty.identifier(halo)
    runner = submit(form(text(halo), files=f'<img width="800" alt="orbit" src="{IMAGE}" />\n\n{VIDEO}\n'))
    assert runner.code == 0
    assert ty.read(submit.folder / f"{ident}.tyo") == [halo]
    credit = json.loads((submit.folder / f"{ident}.credit.json").read_text())
    assert credit == {
        "author": "Ada Lovelace",
        "credit": "",
        "method": "Differential correction",
        "login": "ada-l",
        "issue": 7,
        "license": "CC-BY-4.0",
    }
    assert sorted(p.name for p in submit.folder.iterdir()) == sorted([f"{ident}.tyo", f"{ident}.credit.json"])
    (_, message), *_ = runner.named("git", "-c")
    assert message.splitlines()[0] == f"feat(contributions): add the object {ident} of #7"
    assert message.splitlines()[-1] == "Co-authored-by: ada-l <4242+ada-l@users.noreply.github.com>"
    assert runner.named("git", "push", "origin", f"contribution/{ident}")
    (args, body), *_ = runner.named("gh", "pr", "create")
    assert args[args.index("--base") + 1] == "main"
    assert body.startswith("Closes #7\n\n")
    assert f"(https://tycho.observer/o/{ty.encode_link([halo])})" in body
    assert f"\n\n![Figure of the contribution]({IMAGE})\n\n{VIDEO}\n\n" in body
    assert "is not a candidate, its Jacobi constant is not given, and it is a new orbit" in body
    assert f"closes to {ty.closure(halo['recipe']):.3g} after one period" in body
    assert URL in runner.comment()


def test_the_jacobi_constant_is_the_recomputed_one(submit):
    recipe = ORBITS["earth-moon-dro"]["recipe"]
    jacobi = float(ty.jacobi(recipe["state"], recipe["mass_ratio"]))
    runner = submit(form(text(orbit("earth-moon-dro", jacobi=jacobi))))
    assert runner.code == 0
    assert "its Jacobi constant agrees with the one computed from its state" in runner.named("gh", "pr", "create")[0][1]
    runner = submit(form(text(orbit("earth-moon-dro", jacobi=jacobi + 1e-6))))
    assert (runner.code, runner.named("gh", "pr", "create")) == (0, [])
    assert "differs by 1e-06 from the one computed from its state" in runner.comment()


def test_an_object_attached_as_json_is_downloaded_and_opened(submit):
    halo = orbit("earth-moon-halo")
    fetched = []
    runner = submit(
        form(files=f"[orbit.json]({ATTACHED})\n![orbit]({IMAGE})"), fetch=lambda url: fetched.append(url) or text(halo).encode()
    )
    assert runner.code == 0
    assert fetched == [ATTACHED]
    assert (submit.folder / f"{ty.identifier(halo)}.tyo").exists()


def test_an_attachment_that_cannot_be_downloaded_is_refused(submit):
    def fail(_):
        raise OSError("refused")

    runner = submit(form(files=f"[orbit.json]({ATTACHED})"), fetch=fail)
    assert runner.code == 0
    assert "could not be downloaded" in runner.comment()
    assert not runner.named("gh", "pr")


@pytest.mark.parametrize(
    "url",
    [
        "https://github.com/user-attachments/files/1/orbit.json",
        "https://objects.githubusercontent.com/github-production-repository-file-5c1aeb/1/orbit.json",
        "https://github-production-user-asset-6210df.s3.amazonaws.com/1/2.png",
        "https://github-production-repository-file-5c1aeb.s3.amazonaws.com/1/orbit.json?X-Amz=1",
    ],
)
def test_attachments_are_downloaded_from_the_hosts_of_github(url):
    assert contribute._allowed(url)


@pytest.mark.parametrize(
    "url",
    [
        "http://github.com/user-attachments/files/1/orbit.json",
        "https://github.com.evil.example/orbit.json",
        "https://evil.example/github.com/orbit.json",
        "https://github.com:8443/user-attachments/files/1/orbit.json",
        "https://user@evil.example/orbit.json",
        "https://s3.amazonaws.com/github-production-user-asset-6210df/orbit.json",
        "file:///etc/passwd",
    ],
)
def test_attachments_are_not_downloaded_from_other_hosts(url):
    assert not contribute._allowed(url)
    with pytest.raises(contribute.Refused):
        contribute.download(url)


def test_a_zip_is_left_to_a_maintainer(submit):
    runner = submit(form(files=f"[orbit.zip](https://github.com/user-attachments/files/9/orbit.zip)\n![orbit]({IMAGE})"))
    assert runner.code == 0
    assert "`.zip`" in runner.comment()
    assert "A maintainer adds it by hand." in runner.comment()
    assert not runner.named("git", "push")


HOSTILE = '$(touch pwned) `touch pwned` "; rm -rf ~; echo " @octocat <script>alert(1)</script> ![x](https://evil.example/x.png) ```'


def test_hostile_text_in_every_field_is_kept_as_data(submit, tmp_path):
    halo = {**orbit("earth-moon-halo"), "source": {"name": "../../.github/workflows/ci.yml", "note": HOSTILE}}
    files = f"![x](https://evil.example/x.png)\n[a](https://github.com/user-attachments/files/1/../../x.json)\n{HOSTILE}\n![orbit]({IMAGE})"
    runner = submit(form(text(halo), author=HOSTILE, credit=HOSTILE + "\n" + HOSTILE, method="../../etc/passwd " + HOSTILE, files=files))
    assert runner.code == 0
    assert not list(tmp_path.rglob("pwned"))
    ident = ty.identifier(halo)
    assert sorted(p.name for p in submit.folder.iterdir()) == sorted([f"{ident}.tyo", f"{ident}.credit.json"])
    assert json.loads((submit.folder / f"{ident}.credit.json").read_text())["author"] == HOSTILE
    for args, _ in runner.calls:
        assert not any("pwned" in a or "evil" in a for a in args)
    (_, body), *_ = runner.named("gh", "pr", "create")
    assert f"````text\n{HOSTILE}\n````" in body
    outside = body.split("### Author")[0]
    assert "evil.example" not in outside
    assert "@octocat" not in outside


def test_a_body_of_several_megabytes_is_refused(submit):
    runner = submit(form(text(orbit("earth-moon-halo")), method="x" * 5_000_000))
    assert runner.code == 0
    assert "longer than 65536 characters" in runner.comment()
    assert not runner.named("git", "push")


@pytest.mark.parametrize("obj", ["not json", "{", '{"format": "tycho-objects", "version": "1.0", "objects": [{"kind": "@octocat"}]}'])
def test_text_that_is_not_an_object_is_refused_and_quoted_as_code(submit, obj):
    runner = submit(form(obj))
    assert runner.code == 0
    assert "is not a valid `.tyo` text" in runner.comment()
    assert "```text\n" in runner.comment()
    assert not runner.named("git", "push")


def test_an_object_longer_than_the_limit_is_refused(submit):
    big = {**orbit("earth-moon-halo"), "source": {"note": "x" * (2**20)}}
    runner = submit(form(files=f"[orbit.json]({ATTACHED})"), fetch=lambda _: text(big).encode())
    assert "longer than 1048576 bytes" in runner.comment()


def test_a_long_message_of_pytycho_is_cut_to_fit_a_comment(submit):
    long = {**orbit("earth-moon-halo"), "kind": "x" * 900_000}
    runner = submit(form(files=f"[orbit.json]({ATTACHED})"), fetch=lambda _: text(long).encode())
    assert runner.code == 0
    assert "is not a valid `.tyo` text" in runner.comment()
    assert "cut after 2000 characters" in runner.comment()
    assert len(runner.comment()) < 4000


def test_a_candidate_is_refused(submit):
    runner = submit(form(text(orbit("earth-moon-halo-other-mass-ratio"))))
    assert runner.code == 0
    assert "is a candidate" in runner.comment()
    assert not runner.named("git", "push")


def collinear_point(mass_ratio, low, high):
    for _ in range(200):
        middle = (low + high) / 2
        if ty.derivative([middle, 0, 0, 0, 0, 0], mass_ratio)[3] > 0:
            high = middle
        else:
            low = middle
    return [low, 0.0, 0.0, 0.0, 0.0, 0.0]


@pytest.mark.parametrize("period", [1e-300, 1e-11])
def test_an_orbit_too_short_to_leave_its_initial_state_is_refused(submit, period):
    point = {"kind": "periodic-orbit", "recipe": {**ORBITS["earth-moon-halo"]["recipe"], "period": period}}
    assert not ty.is_candidate(point["recipe"])
    runner = submit(form(text(point)))
    assert runner.code == 0
    assert "is a point and not an orbit" in runner.comment()
    assert not runner.named("git", "push")


@pytest.mark.parametrize("period", [1.0, 6.28, 20.0])
def test_an_equilibrium_point_with_a_period_is_refused(submit, period):
    mass_ratio = ORBITS["earth-moon-halo"]["recipe"]["mass_ratio"]
    recipe = {"model": "cr3bp/1", "mass_ratio": mass_ratio, "state": collinear_point(mass_ratio, 0.7, 0.95), "period": period}
    assert 0.83 < recipe["state"][0] < 0.84
    runner = submit(form(text({"kind": "periodic-orbit", "recipe": recipe})))
    assert runner.code == 0
    assert "is a point and not an orbit" in runner.comment()
    assert not runner.named("git", "push")


def long_unstable_arc():
    return {**ORBITS["earth-moon-halo"]["recipe"], "period": 30.0}


def small_arc_beside_a_collinear_point():
    mass_ratio = ORBITS["earth-moon-halo"]["recipe"]["mass_ratio"]
    state = collinear_point(mass_ratio, 0.7, 0.95)
    state[2] = 1e-6
    return {"model": "cr3bp/1", "mass_ratio": mass_ratio, "state": state, "period": 6.28}


def arc_with_a_close_approach():
    mass_ratio = ORBITS["earth-moon-halo"]["recipe"]["mass_ratio"]
    period = 3 * 2 * math.pi * math.sqrt(0.005**3 / mass_ratio)
    return {"model": "cr3bp/1", "mass_ratio": mass_ratio, "state": [1 - mass_ratio + 0.01, 0.0, 0.0, 0.0, 0.0, 0.0], "period": period}


@pytest.mark.parametrize(
    "recipe",
    [long_unstable_arc(), small_arc_beside_a_collinear_point(), arc_with_a_close_approach()],
    ids=["long", "small", "close approach"],
)
def test_an_arc_that_is_not_a_candidate_but_misses_its_initial_state_is_left_to_a_maintainer(submit, recipe):
    assert not ty.is_candidate(recipe)
    runner = submit(form(text({"kind": "periodic-orbit", "recipe": recipe})))
    assert runner.code == 0
    (_, body), *_ = runner.named("gh", "pr", "create")
    assert f"misses its initial state by {ty.closure(recipe):.3g} after one period, more than 0.01 of its extent" in body
    assert "although it is not a candidate, and a maintainer verifies it by hand" in body
    assert "it is a new orbit" not in body


def test_an_object_already_contributed_is_refused(submit):
    halo = orbit("earth-moon-halo")
    runner = submit(form(text(halo)), existing=[halo])
    assert f"`{ty.identifier(halo)}` is already in `contributions/`" in runner.comment()


def test_an_object_already_contributed_is_said_so_while_its_branch_is_still_there(submit):
    halo = orbit("earth-moon-halo")
    runner = submit(form(text(halo)), existing=[halo], runner=Runner(branches=[ty.identifier(halo)]))
    assert "is already in `contributions/`" in runner.comment()


def test_an_object_in_the_pull_request_of_another_contribution_is_refused(submit):
    halo = orbit("earth-moon-halo")
    runner = submit(form(text(halo)), runner=Runner(branches=[ty.identifier(halo)]))
    assert "already in the pull request of another contribution" in runner.comment()
    assert not runner.named("git", "push")


def test_the_same_orbit_from_another_point_is_refused(submit):
    halo, later = orbit("earth-moon-halo"), orbit("earth-moon-halo-later")
    assert ty.identifier(halo) != ty.identifier(later)
    runner = submit(form(text(later)), existing=[halo])
    assert f"is the same orbit as `{ty.identifier(halo)}`" in runner.comment()
    runner = submit(form(text(orbit("earth-moon-halo-neighbor"))), existing=[halo])
    assert runner.named("gh", "pr", "create")


def test_the_same_orbit_twice_in_one_contribution_is_refused(submit):
    runner = submit(form(text(orbit("earth-moon-halo"), orbit("earth-moon-halo-later"))))
    assert "is the same orbit as" in runner.comment()


def test_a_system_is_opened_for_a_maintainer_to_verify_by_hand(submit):
    system = {"kind": "system", "recipe": {"model": "cr3bp/1", "mass_ratio": 0.01215058560962404}}
    runner = submit(form(text(system)))
    assert runner.code == 0
    assert "a system, is verified by a maintainer by hand" in runner.named("gh", "pr", "create")[0][1]


def test_an_orbit_that_is_not_recomputed_in_time_is_left_to_a_maintainer(tmp_path):
    slow = {"kind": "periodic-orbit", "recipe": {**ORBITS["earth-moon-halo"]["recipe"], "period": 1e6}}
    issue = {"number": 7, "body": form(text(slow)), "user": {"login": "ada-l", "id": 4242}}
    made = contribute.decide(issue, pytest.fail, tmp_path, lambda _: False, seconds=0.2)
    assert f"`{ty.identifier(slow)}` was not checked within 0.2 s, and a maintainer verifies it by hand." in made.body


def test_a_family_given_as_text_is_left_to_a_maintainer(submit):
    reference = {"sha256": "0" * 64, "dtype": "float64", "shape": [1, 6]}
    family = {
        "kind": "family",
        "recipe": {"model": "cr3bp/1", "mass_ratio": 0.0121, "state": reference, "period": {**reference, "shape": [1]}},
    }
    runner = submit(form(text(family)))
    assert "refers to arrays" in runner.comment()
    assert "A maintainer adds it by hand." in runner.comment()


@pytest.mark.parametrize("author", ["", "   "])
def test_a_missing_author_is_refused(submit, author):
    runner = submit(form(text(orbit("earth-moon-halo")), author=author))
    assert "The field Author is empty" in runner.comment()


def test_the_license_box_not_ticked_is_refused(submit):
    runner = submit(form(text(orbit("earth-moon-halo")), license=False))
    assert "The box of the license is not ticked" in runner.comment()


@pytest.mark.parametrize("body", [None, "", "Object halo is broken", form(text(orbit("earth-moon-halo")), method="### Author\n\nEve")])
def test_an_issue_not_made_from_the_form_is_refused(submit, body):
    runner = submit(body)
    assert runner.code == 0
    assert "was not made from the form" in runner.comment()
    assert not runner.named("git", "push")


def test_without_the_repository_setting_the_workflow_fails_with_its_name(submit, capsys):
    halo = orbit("earth-moon-halo")
    runner = Runner(refuse="pull request create failed: GitHub Actions is not permitted to create or approve pull requests")
    runner = submit(form(text(halo)), runner=runner)
    assert runner.code == 1
    assert "::error::Turn on the setting Allow GitHub Actions to create and approve pull requests" in capsys.readouterr().out
    assert runner.named("git", "push", "origin", "--delete", f"contribution/{ty.identifier(halo)}")
    assert "could not be opened" in runner.comment()


@pytest.mark.parametrize("failing", [["gh", "auth"], ["git", "switch"], ["git", "-c"], ["git", "push"]])
def test_a_branch_that_cannot_be_made_is_said_in_a_comment_on_the_issue(submit, capsys, failing):
    runner = submit(form(text(orbit("earth-moon-halo"))), runner=Runner(failing=failing))
    assert runner.code == 1
    assert "could not be opened. A maintainer looks into it." in runner.comment()
    assert not runner.named("gh", "pr", "create")
    assert "the command failed" in capsys.readouterr().err


def test_the_error_of_a_branch_that_cannot_be_made_is_printed_when_the_comment_fails_as_well(submit, capsys):
    class WithoutComments(Runner):
        def __call__(self, args, *, input=None, check=True):
            if args[:3] == ["gh", "issue", "comment"]:
                raise subprocess.CalledProcessError(1, args, "", "the comment failed")
            return super().__call__(args, input=input, check=check)

    with pytest.raises(subprocess.CalledProcessError):
        submit(form(text(orbit("earth-moon-halo"))), runner=WithoutComments(failing=["git", "push"]))
    assert "the command failed" in capsys.readouterr().err


def test_an_opened_pull_request_is_not_said_to_have_failed_when_its_comment_fails(submit):
    runner = Runner(failing=["gh", "issue", "comment"])
    with pytest.raises(subprocess.CalledProcessError):
        submit(form(text(orbit("earth-moon-halo"))), runner=runner)
    assert runner.named("gh", "pr", "create")
    assert ["Thank you!" in data for _, data in runner.named("gh", "issue", "comment")] == [True]


def test_a_branch_that_cannot_be_deleted_is_named_in_the_comment(submit):
    halo = orbit("earth-moon-halo")
    runner = submit(form(text(halo)), runner=Runner(refuse="refused", failing=["git", "push", "origin", "--delete"]))
    assert runner.code == 1
    assert f"Its branch `contribution/{ty.identifier(halo)}` could not be deleted" in runner.comment()


def test_the_description_of_the_pull_request_fits_in_a_pull_request(submit):
    systems = [{"kind": "system", "recipe": {"model": "cr3bp/1", "mass_ratio": (k + 1) / 5000}} for k in range(2000)]
    figures = "\n".join(f"![orbit]({IMAGE[:-4]}{k:04x})" for k in range(40))
    runner = submit(form(files=f"[orbit.json]({ATTACHED})\n{figures}"), fetch=lambda _: text(*systems).encode())
    assert runner.code == 0
    (_, body), *_ = runner.named("gh", "pr", "create")
    assert len(body) <= 65536
    assert "cut after 2000 characters" in body
    assert body.count("![Figure of the contribution]") == 10
    long = "x" * 21000
    runner = submit(form(text(orbit("earth-moon-halo")), author=long, credit=long, method=long, files=figures[:1000]))
    (_, body), *_ = runner.named("gh", "pr", "create")
    assert len(body) <= 65536
    assert json.loads((submit.folder / f"{ty.identifier(orbit('earth-moon-halo'))}.credit.json").read_text())["author"] == long


def test_an_issue_of_a_bot_is_refused(submit):
    event = submit.folder.parent / "event.json"
    issue = {"number": 7, "body": form(text(orbit("earth-moon-halo"))), "user": {"login": "dependabot[bot]", "id": 4242}}
    event.write_text(json.dumps({"issue": issue, "repository": {"default_branch": "main"}}))
    runner = Runner()
    code = contribute.main({"GITHUB_EVENT_PATH": str(event), "GITHUB_REPOSITORY": "beeson-group/tycho"}, runner, pytest.fail, submit.folder)
    assert code == 0
    assert "was not opened by a person" in runner.comment()
    assert not runner.named("git", "push")


def test_the_workflow_keeps_no_run_pending_behind_another():
    workflow = (ROOT / ".github" / "workflows" / "contribute.yml").read_text()
    assert "concurrency" not in workflow


def test_contributions_are_taken_only_in_the_repository(submit):
    runner = submit(form(text(orbit("earth-moon-halo"))), repository="someone/tycho")
    assert (runner.code, runner.calls) == (1, [])


def test_every_contribution_passes_the_checks_of_the_workflow():
    assert contribute.check_folder(contribute.FOLDER) == []


def test_the_check_of_the_folder_names_each_broken_file(tmp_path):
    halo, later = orbit("earth-moon-halo"), orbit("earth-moon-halo-later")
    for obj in (halo, later):
        ty.write(tmp_path / f"{ty.identifier(obj)}.tyo", [obj])
        (tmp_path / f"{ty.identifier(obj)}.credit.json").write_text('{"author": "Ada"}')
    ty.write(tmp_path / "renamed.tyo", [orbit("earth-moon-dro")])
    (tmp_path / "renamed.credit.json").write_text('{"author": ""}')
    (tmp_path / "figure.png").write_bytes(b"")
    problems = contribute.check_folder(tmp_path)
    assert len(problems) == 4
    assert "figure.png is neither a `.tyo` file nor the credit of one." in problems
    assert sum("is the same orbit as" in p for p in problems) == 2
    assert any(p.startswith("renamed.tyo: the name of the file is not") for p in problems)


@pytest.mark.parametrize("credit", ["[]", '"Ada"', "{", '{"author": 7}'])
def test_the_check_of_the_folder_names_a_credit_that_is_not_an_object_with_an_author(tmp_path, credit):
    halo = orbit("earth-moon-halo")
    ty.write(tmp_path / f"{ty.identifier(halo)}.tyo", [halo])
    (tmp_path / f"{ty.identifier(halo)}.credit.json").write_text(credit)
    (problem,) = contribute.check_folder(tmp_path)
    assert problem.startswith(f"{ty.identifier(halo)}.tyo: its credit")
