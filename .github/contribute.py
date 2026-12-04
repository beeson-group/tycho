from __future__ import annotations

import json
import math
import os
import re
import signal
import subprocess
import sys
import urllib.parse
import urllib.request
from collections.abc import Callable, Generator, Mapping, Sequence
from contextlib import contextmanager
from pathlib import Path
from typing import Any, NamedTuple

import numpy as np

import pytycho as ty
from pytycho.links import LINK_LIMIT, SITE

ROOT = Path(__file__).resolve().parents[1]
FOLDER = ROOT / "contributions"
REPOSITORY = "beeson-group/tycho"
BODY_LIMIT = 65536
OBJECT_LIMIT = 2**20
JACOBI_TOLERANCE = 1e-9
CHECK_SECONDS = 600
QUOTE_LIMIT = 2000
MEDIA_LIMIT = 10
CLOSURE_LIMIT = 1e-2
HEADINGS = ("Object", "Author", "Credit", "Method", "Files", "License")
NO_RESPONSE = "_No response_"
LICENSE = re.compile(r"^- \[[xX]\] I agree to publish the data of this object under \[CC BY 4\.0\]", re.MULTILINE)
ATTACHMENT = re.compile(r"https://github\.com/user-attachments/files/[0-9]+/[A-Za-z0-9._-]+")
ASSET = r"https://github\.com/user-attachments/assets/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
IMAGE = re.compile(rf'<img\b[^>\n]*\bsrc="({ASSET})"|!\[[^\]\n]*\]\(({ASSET})\)')
VIDEO = re.compile(rf"^[ \t]*({ASSET})[ \t]*$", re.MULTILINE)
HOSTS = re.compile(
    r"github\.com|objects\.githubusercontent\.com|github-production-(?:user-asset|repository-file)-[0-9a-f]+\.s3\.amazonaws\.com"
)
LOGIN = re.compile(r"[A-Za-z0-9][A-Za-z0-9-]{0,38}")
BOT = ("github-actions[bot]", "41898282+github-actions[bot]@users.noreply.github.com")
NOT_PERMITTED = "not permitted to create or approve pull requests"
SETTING = "Allow GitHub Actions to create and approve pull requests"
NOT_OPENED = "The pull request of this contribution could not be opened. A maintainer looks into it."


class Refused(Exception):
    pass


class ByHand(Refused):
    pass


class OutOfTime(Exception):
    pass


class Contribution(NamedTuple):
    identifier: str
    objects: list[dict[str, Any]]
    credit: dict[str, Any]
    title: str
    message: str
    body: str


Run = Callable[..., subprocess.CompletedProcess]
Fetch = Callable[[str], bytes]


def cut(text: str) -> str:
    return text if len(text) <= QUOTE_LIMIT else f"{text[:QUOTE_LIMIT]}\n(cut after {QUOTE_LIMIT} characters)"


def fenced(text: str) -> str:
    fence = "`" * max(3, 1 + max((len(run) for run in re.findall(r"`+", text)), default=0))
    return f"{fence}text\n{text}\n{fence}"


def fields(body: str) -> dict[str, str]:
    if len(body) > BODY_LIMIT:
        raise Refused(f"The issue is longer than {BODY_LIMIT} characters, the most that an issue of GitHub holds.")
    parts = re.split(r"^### (.*?)[ \t]*$", body.replace("\r\n", "\n"), flags=re.MULTILINE)
    if parts[0].strip() or tuple(parts[1::2]) != HEADINGS:
        raise Refused(
            "The issue was not made from the form Contribute an object, or a field of it holds a line that starts with `###`. "
            "Open a new issue with the form, e.g. from `contribute` of pytycho."
        )
    values = (value.strip() for value in parts[2::2])
    return {name: "" if value == NO_RESPONSE else value for name, value in zip(HEADINGS, values, strict=True)}


def object_text(field: str) -> str:
    inner = re.fullmatch(r"```json\n(.*)\n```", field, re.DOTALL)
    return inner[1] if inner else field


def _allowed(url: str) -> bool:
    parts = urllib.parse.urlsplit(url)
    return parts.scheme == "https" and parts.port is None and HOSTS.fullmatch(parts.hostname or "") is not None


class _Redirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not _allowed(newurl):
            raise Refused("The attachment was sent from a host on which GitHub does not keep the attachments of issues.")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def download(url: str) -> bytes:
    if not _allowed(url):
        raise Refused("The attachment is not kept by GitHub.")
    opener = urllib.request.build_opener(_Redirects)
    with opener.open(url, timeout=60) as response:
        if not _allowed(response.geturl()):
            raise Refused("The attachment was sent from a host on which GitHub does not keep the attachments of issues.")
        return response.read(OBJECT_LIMIT + 1)


def references(obj: Mapping[str, Any]) -> bool:
    blocks = (obj["recipe"], obj.get("parameters", {}), obj.get("samples", {}))
    return any(isinstance(value, Mapping) for block in blocks for value in block.values())


def parse(data: bytes) -> list[dict[str, Any]]:
    if len(data) > OBJECT_LIMIT:
        raise Refused(f"The object is longer than {OBJECT_LIMIT} bytes, the most that a contribution without arrays holds.")
    try:
        objects = ty.read(data)
    except ty.ObjectError as exc:
        raise Refused("The object is not a valid `.tyo` text. pytycho says:\n\n" + fenced(cut(str(exc)))) from None
    if not objects:
        raise Refused("The `.tyo` text holds no object.")
    for obj in objects:
        if references(obj):
            raise ByHand(f"The object `{ty.identifier(obj)}` refers to arrays, which come only in the `.zip` that `contribute` writes.")
    return objects


def stored(folder: Path, leave_out: str | None = None) -> list[dict[str, Any]]:
    return [obj for path in sorted(folder.glob("*.tyo")) if path.stem != leave_out for obj in ty.read(path)]


@contextmanager
def budget(seconds: float) -> Generator[None]:
    if not hasattr(signal, "setitimer") or not math.isfinite(seconds):
        yield
        return

    def stop(*_):
        raise OutOfTime

    previous = signal.signal(signal.SIGALRM, stop)
    signal.setitimer(signal.ITIMER_REAL, seconds)
    try:
        yield
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        signal.signal(signal.SIGALRM, previous)


def _same_orbit(orbit: Mapping[str, Any], others: Sequence[Mapping[str, Any]]) -> str | None:
    recipe = orbit["recipe"]
    for other in others:
        theirs = other["recipe"]
        if theirs["mass_ratio"] != recipe["mass_ratio"] or abs(theirs["period"] - recipe["period"]) > ty.SAME_ORBIT_TOLERANCE:
            continue
        if ty.distance(recipe, theirs) <= ty.SAME_ORBIT_TOLERANCE:
            return ty.identifier(other)
    return None


def _recomputed(obj: Mapping[str, Any], others: Sequence[Mapping[str, Any]]) -> str:
    ident = ty.identifier(obj)
    recipe = obj["recipe"]
    jacobi = obj.get("parameters", {}).get("jacobi")
    if jacobi is not None:
        difference = abs(float(ty.jacobi(recipe["state"], recipe["mass_ratio"])) - jacobi)
        if not difference <= JACOBI_TOLERANCE:
            raise Refused(
                f"The Jacobi constant of the periodic orbit `{ident}` differs by {difference:.3g} from the one computed from its state, "
                f"more than {JACOBI_TOLERANCE:g}."
            )
    if ty.is_candidate(recipe):
        raise Refused(
            f"The periodic orbit `{ident}` is a candidate, i.e. it does not close after one period when it is computed again "
            "with the integrator of pytycho. Correct it, and open a new issue with the form."
        )
    rate = float(np.linalg.norm(ty.derivative(recipe["state"], recipe["mass_ratio"])))
    if not rate * recipe["period"] > ty.SAME_ORBIT_TOLERANCE:
        raise Refused(
            f"The periodic orbit `{ident}` is a point and not an orbit: the rate of change of its initial state times its period "
            f"is at most {ty.SAME_ORBIT_TOLERANCE:g}, as at an equilibrium point or with a period near zero."
        )
    same = _same_orbit(obj, others)
    if same is not None:
        raise Refused(f"The periodic orbit `{ident}` is the same orbit as `{same}`, which is already in `contributions/`.")
    path = ty.propagate(recipe["state"], recipe["mass_ratio"], recipe["period"], rtol=ty.CHECK_TOLERANCE, atol=ty.CHECK_TOLERANCE).states
    closure = float(np.linalg.norm(path[-1] - path[0]))
    extent = float(np.max(np.linalg.norm(path[:, :3] - path[0, :3], axis=1)))
    if not closure <= CLOSURE_LIMIT * extent:
        return (
            f"`{ident}`, a periodic orbit, misses its initial state by {closure:.3g} after one period, "
            f"more than {CLOSURE_LIMIT:g} of its extent {extent:.3g}, although it is not a candidate, and a maintainer verifies it by hand."
        )
    agrees = "agrees with the one computed from its state" if jacobi is not None else "is not given"
    return (
        f"`{ident}`, a periodic orbit, closes to {closure:.3g} after one period, is not a candidate, "
        f"its Jacobi constant {agrees}, and it is a new orbit."
    )


def check(objects: Sequence[Mapping[str, Any]], existing: Sequence[Mapping[str, Any]], seconds: float = CHECK_SECONDS) -> list[str]:
    known = {ty.identifier(obj) for obj in existing}
    for obj in objects:
        ident = ty.identifier(obj)
        if ident in known:
            raise Refused(f"The object `{ident}` is already in `contributions/`, or twice in this contribution.")
        known.add(ident)
    notes = []
    orbits = [obj for obj in existing if obj["kind"] == "periodic-orbit"]
    pending = list(objects)
    try:
        with budget(seconds):
            while pending:
                obj = pending[0]
                if obj["kind"] == "periodic-orbit":
                    notes.append(_recomputed(obj, orbits))
                    orbits.append(obj)
                else:
                    notes.append(f"`{ty.identifier(obj)}`, a {obj['kind']}, is verified by a maintainer by hand.")
                pending.pop(0)
    except OutOfTime:
        notes += [f"`{ty.identifier(obj)}` was not checked within {seconds:g} s, and a maintainer verifies it by hand." for obj in pending]
    return notes


def check_folder(folder: Path = FOLDER) -> list[str]:
    stems = {path.stem for path in folder.glob("*.tyo")}
    allowed = {f"{stem}{suffix}" for stem in stems for suffix in (".tyo", ".credit.json")}
    problems = [f"{p.name} is neither a `.tyo` file nor the credit of one." for p in folder.glob("*") if p.name not in allowed]
    for stem in sorted(stems):
        try:
            objects = parse((folder / f"{stem}.tyo").read_bytes())
            if stem != ty.identifier(objects[0]):
                raise Refused(f"the name of the file is not `{ty.identifier(objects[0])}.tyo`, the identifier of its first object.")
            try:
                credit = json.loads((folder / f"{stem}.credit.json").read_text(encoding="utf-8"))
            except ValueError:
                raise Refused("its credit is not a JSON text.") from None
            author = credit.get("author") if isinstance(credit, dict) else None
            if not isinstance(author, str) or not author.strip():
                raise Refused("its credit is not an object that names an author.")
            check(objects, stored(folder, leave_out=stem), seconds=math.inf)
        except (Refused, OSError, ValueError) as exc:
            problems.append(f"{stem}.tyo: {exc}")
    return sorted(problems)


def _media(files: str) -> list[str]:
    images = [m[1] or m[2] for m in IMAGE.finditer(files)]
    videos = [m[1] for m in VIDEO.finditer(files) if m[1] not in images]
    return ([f"![Figure of the contribution]({url})" for url in dict.fromkeys(images)] + list(dict.fromkeys(videos)))[:MEDIA_LIMIT]


def _link(objects: Sequence[Mapping[str, Any]], ident: str) -> str:
    page = SITE.rstrip("/") + "/o/"
    link = page + ty.encode_link(objects)
    if len(link) <= LINK_LIMIT:
        return f"[Open the object on the object tool]({link})."
    return f"The object is too long for a link. Drop `contributions/{ident}.tyo` on the object tool, {page}."


def decide(
    issue: Mapping[str, Any], fetch: Fetch, folder: Path, pending: Callable[[str], bool], seconds: float = CHECK_SECONDS
) -> Contribution:
    form = fields(issue.get("body") or "")
    if not LICENSE.search(form["License"]):
        raise Refused("The box of the license is not ticked. A contribution is published under CC BY 4.0.")
    if not form["Author"]:
        raise Refused("The field Author is empty. A contribution names its author.")
    attachments = ATTACHMENT.findall(form["Files"])
    if any(url.lower().endswith(".zip") for url in attachments):
        raise ByHand("The object is attached as a `.zip`, which the workflow does not unpack.")
    text = object_text(form["Object"])
    if text:
        data = text.encode("utf-8")
    else:
        attached = [url for url in attachments if url.lower().endswith(".json")]
        if len(attached) != 1:
            raise Refused("The field Object is empty, and the field Files does not hold exactly one `.json` file of the object.")
        try:
            data = fetch(attached[0])
        except OSError:
            raise Refused("The `.json` file in the field Files could not be downloaded.") from None
    objects = parse(data)
    ident = ty.identifier(objects[0])
    notes = check(objects, stored(folder), seconds)
    if pending(ident):
        raise Refused(f"The object `{ident}` is already in the pull request of another contribution.")
    number, login, user = int(issue["number"]), issue["user"]["login"], int(issue["user"]["id"])
    if not LOGIN.fullmatch(login) or user <= 0:
        raise Refused("The issue was not opened by a person, and a contribution names the person who opened it as co-author.")
    credit = {
        "author": form["Author"],
        "credit": form["Credit"],
        "method": form["Method"],
        "login": login,
        "issue": number,
        "license": "CC-BY-4.0",
    }
    trailer = f"Co-authored-by: {login} <{user}+{login}@users.noreply.github.com>"
    title = f"feat(contributions): add the object {ident} of #{number}"

    def described(shown: Callable[[str], str]) -> str:
        checks = shown("\n".join(f"- {note}" for note in notes))
        sections = (f"### {name}\n\n{fenced(shown(form[name])) if form[name] else NO_RESPONSE}" for name in ("Author", "Credit", "Method"))
        return (
            "\n\n".join(
                [
                    f"Closes #{number}",
                    f"The object `{ident}` was contributed by @{login} under CC BY 4.0. {_link(objects, ident)}",
                    *_media(form["Files"]),
                    "### Checks",
                    f"{checks}\n- The objects were compared with `contributions/`, and not with the releases of the catalog.",
                    *sections,
                ]
            )
            + "\n"
        )

    body = described(str)
    return Contribution(ident, objects, credit, title, f"{title}\n\n{trailer}\n", body if len(body) <= BODY_LIMIT else described(cut))


def _run(args: Sequence[str], *, input: str | None = None, check: bool = True) -> subprocess.CompletedProcess:
    return subprocess.run(list(args), input=input, text=True, capture_output=True, check=check, cwd=ROOT)


def publish(made: Contribution, number: int, repository: str, base: str, folder: Path, run: Run) -> int:
    try:
        url = _opened(made, number, repository, base, folder, run)
    except subprocess.CalledProcessError as exc:
        print(exc.stderr, file=sys.stderr)
        comment(number, repository, run, NOT_OPENED)
        return 1
    if url is None:
        return 1
    comment(number, repository, run, f"Thank you! The pull request {url} adds the object. A maintainer reviews and merges it.")
    return 0


def _opened(made: Contribution, number: int, repository: str, base: str, folder: Path, run: Run) -> str | None:
    branch = f"contribution/{made.identifier}"
    tyo, credit = folder / f"{made.identifier}.tyo", folder / f"{made.identifier}.credit.json"
    run(["gh", "auth", "setup-git"])
    run(["git", "switch", "-c", branch])
    folder.mkdir(parents=True, exist_ok=True)
    ty.write(tyo, made.objects)
    credit.write_text(json.dumps(made.credit, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    run(["git", "add", "--", str(tyo), str(credit)])
    run(["git", "-c", f"user.name={BOT[0]}", "-c", f"user.email={BOT[1]}", "commit", "-F", "-"], input=made.message)
    run(["git", "push", "origin", branch])
    opened = run(
        ["gh", "pr", "create", "--repo", repository, "--base", base, "--head", branch, "--title", made.title, "--body-file", "-"],
        input=made.body,
        check=False,
    )
    if opened.returncode != 0:
        if NOT_PERMITTED in opened.stderr:
            print(f"::error::Turn on the setting {SETTING} of the repository, under Settings, Actions, General.")
        print(opened.stderr, file=sys.stderr)
        deleted = run(["git", "push", "origin", "--delete", branch], check=False).returncode == 0
        left = "" if deleted else f" Its branch `{branch}` could not be deleted, and the object is refused while the branch is there."
        comment(number, repository, run, NOT_OPENED + left)
        return None
    return opened.stdout.strip().splitlines()[-1]


def comment(number: int, repository: str, run: Run, text: str) -> None:
    run(["gh", "issue", "comment", str(number), "--repo", repository, "--body-file", "-"], input=text + "\n")


def main(env: Mapping[str, str] = os.environ, run: Run = _run, fetch: Fetch = download, folder: Path = FOLDER) -> int:
    if env.get("GITHUB_REPOSITORY") != REPOSITORY:
        print(f"::error::Contributions are taken only in {REPOSITORY}.")
        return 1
    event = json.loads(Path(env["GITHUB_EVENT_PATH"]).read_text(encoding="utf-8"))
    issue = event["issue"]
    number = int(issue["number"])

    def pending(ident: str) -> bool:
        return run(["git", "ls-remote", "--exit-code", "--heads", "origin", f"contribution/{ident}"], check=False).returncode == 0

    try:
        made = decide(issue, fetch, folder, pending)
    except ByHand as exc:
        comment(number, REPOSITORY, run, f"Thank you for the contribution! {exc} A maintainer adds it by hand.")
        return 0
    except Refused as exc:
        comment(number, REPOSITORY, run, f"Thank you for the contribution! It was not added, for this reason.\n\n{exc}")
        return 0
    return publish(made, number, REPOSITORY, event["repository"]["default_branch"], folder, run)


if __name__ == "__main__":
    sys.exit(main())
