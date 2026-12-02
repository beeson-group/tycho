"""The periodic orbit catalog example: the order along a family, the duplicates, the mirror images, the added members, the thinning,
and the page built from the sample of JPL's answers in ``examples/periodic-orbit-catalog/sample``."""

from __future__ import annotations

import base64
import hashlib
import importlib.util
import io
import json
import os
import re
import shutil
import subprocess
import sys
import types
import urllib.error
from datetime import datetime, timezone
from email.message import Message
from http.client import IncompleteRead
from pathlib import Path
from unittest.mock import patch

import numpy as np
import pytest

from pytycho.container import Container

ROOT = Path(__file__).resolve().parents[1]
HERE = ROOT / "examples" / "periodic-orbit-catalog"
SAMPLE = HERE / "sample"
INPUT = HERE / "periodic-orbit-catalog-input.tyd"


def _load(name: str):
    spec = importlib.util.spec_from_file_location(f"periodic_orbit_catalog_{name}", HERE / f"{name}.py")
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


pack = _load("pack")
build = _load("build")
fetch = _load("fetch")
bifurcations = _load("bifurcations")


@pytest.fixture(scope="session")
def sample_input(tmp_path_factory) -> Path:
    """The input container that ``pack.py`` writes from the sample, with its bifurcations."""
    path = tmp_path_factory.mktemp("sample") / "sample-input.tyd"
    pack.pack(SAMPLE, None, path)
    return path


@pytest.fixture
def without_bifurcations(monkeypatch):
    """Packs without the integrations of ``bifurcations.py``, for the tests of the order, the mirror images, and the added members."""
    for module in (pack, build.load_pack()):
        monkeypatch.setattr(module, "find_bifurcations", lambda branches, _systems, _map: {key: [] for key in branches})


def _family(s: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """The states, periods, and Jacobi constants of a made-up planar family along the parameter ``s`` in [0, 1], whose Jacobi
    constant has a turning point at ``s = 0.6``."""
    state = np.zeros((len(s), 6))
    state[:, 0] = 0.8 + 0.2 * s
    state[:, 4] = np.sin(2.5 * s)
    period = 2.0 + s**2
    jacobi = 3.0 - (s - 0.6) ** 2
    return state, period, jacobi


def _sample_copy(tmp_path: Path, *names: str) -> Path:
    folder = tmp_path / "jpl"
    folder.mkdir()
    for name in names:
        shutil.copy(SAMPLE / f"{name}.json", folder)
    return folder


def test_members_sorted_by_a_jacobi_constant_with_a_turning_point_are_ordered_along_the_family():
    s = np.linspace(0.0, 1.0, 301) ** 1.3
    state, period, jacobi = _family(s)
    by_jacobi = np.argsort(jacobi)
    points = pack.normalized(state[by_jacobi], period[by_jacobi])
    order = pack.order_along_curve(points)
    assert pack.steps(points).sum() > 3 * pack.steps(points[order]).sum()
    ordered = s[by_jacobi][order]
    assert np.all(np.diff(ordered) > 0) or np.all(np.diff(ordered) < 0)
    assert pack.pieces(points[order]) == []


def test_a_family_with_a_gap_is_ordered_in_two_pieces():
    s = np.concatenate([np.linspace(0.0, 0.4, 150), np.linspace(0.7, 1.0, 120)])
    state, period, jacobi = _family(s)
    by_jacobi = np.argsort(jacobi)
    points = pack.normalized(state[by_jacobi], period[by_jacobi])
    order = pack.order_along_curve(points)
    ordered = s[by_jacobi][order]
    assert np.all(np.diff(ordered) > 0) or np.all(np.diff(ordered) < 0)
    assert pack.pieces(points[order]) == [int(np.flatnonzero(np.abs(np.diff(ordered)) > 0.2)[0]) + 1]


def test_coarse_steps_along_a_smooth_run_do_not_split_the_family():
    s = np.cumsum([0.0, 0.5, 0.2, 0.05, *([0.001] * 90)])
    points = np.column_stack([s, s**2 / 100])
    assert pack.pieces(points) == pack.pieces(points[::-1]) == []


def test_duplicates_and_second_initial_states_of_one_orbit_are_removed():
    s = np.linspace(0.0, 1.0, 20)
    state, period, jacobi = _family(s)
    state[:, 2], state[:, 5] = 0.0, 0.3
    rows = np.column_stack([state, jacobi, period, np.ones_like(s)])
    flipped = rows[[3, 7]].copy()
    flipped[:, [2, 5]] *= -1
    doubled = np.vstack([rows, rows[[5]], flipped])
    doubled = doubled[np.argsort(doubled[:, 6], kind="stable")]
    kept, stands_for = pack.deduplicate(doubled)
    assert len(kept) == 20
    assert np.all(doubled[kept, 5] > 0)
    assert np.array_equal(np.unique(stands_for), kept)


@pytest.mark.usefixtures("without_bifurcations")
def test_a_mirrored_branch_is_not_stored_and_a_perturbed_one_is(tmp_path):
    folder = _sample_copy(tmp_path, "earth-moon_halo_L1_N", "earth-moon_halo_L1_S")
    meta = pack.pack(folder, None, tmp_path / "mirrored.tyd")
    south = next(b for b in meta["branches"] if b["key"] == "earth-moon/halo/L1/S")
    assert south["mirror_of"] == "earth-moon/halo/L1/N"
    assert south["mirror"] == "z"
    assert "earth-moon/halo/L1/S/state" not in Container.read(tmp_path / "mirrored.tyd").names

    path = folder / "earth-moon_halo_L1_S.json"
    answer = json.loads(path.read_text())
    answer["data"][5][0] = str(float(answer["data"][5][0]) + 1e-6)
    path.write_text(json.dumps(answer))
    meta = pack.pack(folder, None, tmp_path / "stored.tyd")
    south = next(b for b in meta["branches"] if b["key"] == "earth-moon/halo/L1/S")
    assert south["mirror_of"] is None
    assert "earth-moon/halo/L1/S/state" in Container.read(tmp_path / "stored.tyd").names


@pytest.mark.usefixtures("without_bifurcations")
def test_a_southern_branch_whose_answer_holds_the_northern_orbits_is_the_mirror_image_of_the_northern_branch(tmp_path):
    # JPL answers the southern L1 halo family of Saturn-Titan with the northern orbits, reflected in the xz plane with time reversed.
    # every halo orbit is its own mirror image in this plane, and its initial state has a small vz
    folder = _sample_copy(tmp_path, "earth-moon_halo_L1_N", "earth-moon_halo_L1_S")
    north = json.loads((folder / "earth-moon_halo_L1_N.json").read_text())
    for row in north["data"]:
        row[5] = str(float(row[5]) + 2e-7)
    (folder / "earth-moon_halo_L1_N.json").write_text(json.dumps(north))
    path = folder / "earth-moon_halo_L1_S.json"
    answer = json.loads(path.read_text())
    answer["data"] = [[str(-float(value)) if column in (1, 3, 5) else value for column, value in enumerate(row)] for row in north["data"]]
    path.write_text(json.dumps(answer))
    meta = pack.pack(folder, None, tmp_path / "copied.tyd")
    south = next(b for b in meta["branches"] if b["key"] == "earth-moon/halo/L1/S")
    assert (south["mirror_of"], south["mirror"]) == ("earth-moon/halo/L1/N", "z")
    assert "earth-moon/halo/L1/S/state" not in Container.read(tmp_path / "copied.tyd").names


@pytest.mark.usefixtures("without_bifurcations")
def test_added_members_continue_the_family_from_the_end_where_they_start(tmp_path):
    folder = _sample_copy(tmp_path, "earth-moon_lyapunov_L1")
    alone = pack.pack(folder, None, tmp_path / "alone.tyd")["branches"][0]
    jpl = Container.read(tmp_path / "alone.tyd")
    state = jpl.array("earth-moon/lyapunov/L1/state")
    rows = [[float(v) for v in row] for row in json.loads((folder / "earth-moon_lyapunov_L1.json").read_text())["data"]]
    first = next(i for i, row in enumerate(rows) if np.allclose(row[:6], state[0]))
    last = next(i for i, row in enumerate(rows) if np.allclose(row[:6], state[-1]))
    # two made-up members past the last end, a step of the last stretch apart, and none past the first end
    step = state[-1] - state[-2]
    beyond = [[*(state[-1] + k * step), 3.0, 100.0, 5.0] for k in (1, 2)]
    added = tmp_path / "added"
    added.mkdir()
    (added / "earth-moon_lyapunov_L1.json").write_text(
        json.dumps(
            {
                "system": "earth-moon",
                "family": "lyapunov",
                "libr": 1,
                "branch": None,
                "generator": "PyDyLAN, made up for a test",
                "fields": list(pack.FIELDS),
                "ends": [
                    {"start_index": first, "reason": "the libration point", "detail": "d0", "members": []},
                    {"start_index": last, "reason": "period cap", "detail": "d1", "members": beyond},
                ],
            }
        )
    )
    meta = pack.pack(folder, added, tmp_path / "added.tyd")
    branch = meta["branches"][0]
    data = Container.read(tmp_path / "added.tyd")
    assert meta["added_by"] == "PyDyLAN, made up for a test"
    assert (branch["whole"], branch["jpl"], branch["added"]) == (alone["whole"] + 2, alone["whole"], 2)
    assert branch["ends"] == [{"reason": "the libration point", "detail": "d0"}, {"reason": "period cap", "detail": "d1"}]
    assert data.array("earth-moon/lyapunov/L1/source").tolist() == [0] * alone["whole"] + [1, 1]
    assert np.allclose(data.array("earth-moon/lyapunov/L1/state")[-2:], np.array(beyond)[:, :6])
    assert branch["limits"]["period"][1] == 100.0

    # the same members past the first end come before it, in reverse
    ends = json.loads((added / "earth-moon_lyapunov_L1.json").read_text())
    ends["ends"][0]["members"], ends["ends"][1]["members"] = [[*(state[0] - k * (state[1] - state[0])), 3.0, 4.0, 5.0] for k in (1, 2)], []
    (added / "earth-moon_lyapunov_L1.json").write_text(json.dumps(ends))
    pack.pack(folder, added, tmp_path / "before.tyd")
    source = Container.read(tmp_path / "before.tyd").array("earth-moon/lyapunov/L1/source")
    assert source.tolist() == [1, 1] + [0] * alone["whole"]
    assert np.allclose(Container.read(tmp_path / "before.tyd").array("earth-moon/lyapunov/L1/state")[0], ends["ends"][0]["members"][1][:6])


@pytest.mark.parametrize("index", [2, -1, 3, None])
def test_attachment_refuses_indices_that_do_not_map_to_an_end(index):
    rows = np.zeros((3, 9))
    added = {"ends": [{"start_index": index, "members": []}]}
    with pytest.raises(SystemExit, match=rf"sample\.json.*start_index {index}.*1 or 0"):
        pack.attach(rows, np.zeros(3, np.uint8), [None, None], np.array([2, 0, 1]), added, "sample.json")


def test_attachment_refuses_two_continuations_at_one_end():
    rows = np.zeros((2, 9))
    added = {"ends": [{"start_index": 1, "members": []}, {"start_index": 0, "members": []}]}
    with pytest.raises(SystemExit, match=r"sample\.json.*start_index 0.*same end"):
        pack.attach(rows, np.zeros(2, np.uint8), [None, None], np.array([1, 1, 0]), added, "sample.json")


def test_two_continuations_of_one_jpl_member_use_the_ends_in_file_order():
    rows = np.zeros((3, 9))
    rows[:, 0] = [1, 2, 3]
    added = {
        "ends": [
            {"start_index": 0, "reason": "primary surface", "members": rows[:1].tolist()},
            {"start_index": 0, "reason": "secondary surface", "members": rows[2:].tolist()},
        ]
    }
    out, source, ends = pack.attach(rows[1:2], np.zeros(1, np.uint8), [None, None], np.array([0]), added, "sample.json")
    assert np.array_equal(out, rows)
    assert source.tolist() == [1, 0, 1]
    assert [end["reason"] for end in ends] == ["primary surface", "secondary surface"]


def test_packing_refuses_a_continuation_from_inside_the_branch(tmp_path):
    name = "earth-moon_lyapunov_L1"
    folder = _sample_copy(tmp_path, name)
    path = folder / f"{name}.json"
    answer = json.loads(path.read_text())
    rows = np.zeros((5, 9))
    rows[:, 0] = [10, 11, 12, 13, 14]
    rows[:, 6] = np.arange(len(rows))
    rows[:, 7] = 1
    answer["data"] = rows.tolist()
    path.write_text(json.dumps(answer))
    added = tmp_path / "added"
    added.mkdir()
    (added / path.name).write_text(
        json.dumps(
            {
                "system": "earth-moon",
                "family": "lyapunov",
                "libr": 1,
                "branch": None,
                "fields": pack.FIELDS,
                "ends": [{"start_index": 1, "reason": "period cap", "members": []}],
            }
        )
    )
    out = tmp_path / "out.tyd"
    with pytest.raises(SystemExit, match=rf"{name}\.json.*start_index 1.*0 or 4"):
        pack.pack(folder, added, out)
    assert not out.exists()


@pytest.mark.usefixtures("without_bifurcations")
def test_a_mirror_uses_the_partners_continuation_without_reading_its_own(tmp_path, capsys):
    folder = _sample_copy(tmp_path, "earth-moon_halo_L1_N", "earth-moon_halo_L1_S")
    added = tmp_path / "added"
    added.mkdir()
    north = folder / "earth-moon_halo_L1_N.json"
    row = [float(v) for v in json.loads(north.read_text())["data"][0]]
    (added / north.name).write_text(
        json.dumps(
            {
                "system": "earth-moon",
                "family": "halo",
                "libr": 1,
                "branch": "N",
                "fields": pack.FIELDS,
                "ends": [{"start_index": 0, "reason": "corrector fails", "members": [row]}],
            }
        )
    )
    south = added / "earth-moon_halo_L1_S.json"
    south.write_text("This file must not be read.")
    meta = pack.pack(folder, added, tmp_path / "out.tyd")
    first, second = meta["branches"]
    assert second["mirror_of"] == first["key"]
    for field in ("count", "added", "jpl", "ends"):
        assert second[field] == first[field]
    assert second["added"] == 1
    assert "corrector fails" in str(second["ends"])
    assert south.name in capsys.readouterr().out


@pytest.mark.parametrize(("field", "value"), [("system", "sun-earth"), ("family", "vertical"), ("libr", 2), ("branch", "S")])
def test_an_added_file_must_describe_the_branch_in_its_name(tmp_path, field, value):
    path = tmp_path / "earth-moon_halo_L1_N.json"
    added = {"system": "earth-moon", "family": "halo", "libr": 1, "branch": "N", "fields": pack.FIELDS, "ends": []}
    added[field] = value
    path.write_text(json.dumps(added))
    with pytest.raises(SystemExit, match=field):
        pack.read_added(path)


@pytest.mark.parametrize("empty_answer", [False, True])
def test_an_added_file_requires_a_jpl_answer_with_members(tmp_path, empty_answer):
    folder = _sample_copy(tmp_path, "earth-moon_lyapunov_L1")
    name = "earth-moon_halo_L1_N.json"
    if empty_answer:
        (folder / name).write_text('{"count": "0"}')
    added = tmp_path / "added"
    added.mkdir()
    (added / name).write_text(
        json.dumps({"system": "earth-moon", "family": "halo", "libr": 1, "branch": "N", "fields": pack.FIELDS, "ends": []})
    )
    with pytest.raises(SystemExit, match="no JPL answer with members"):
        pack.pack(folder, added, tmp_path / "out.tyd")


@pytest.mark.usefixtures("without_bifurcations")
def test_the_sample_can_be_built_with_a_pinned_default_input(tmp_path, monkeypatch):
    monkeypatch.setattr(build, "INPUT_SHA256", "0" * 64)
    assert build.build_sample(tmp_path, runtime="").is_file()


def test_only_the_default_input_is_checked_against_the_release_hash(tmp_path, monkeypatch, sample_input):
    monkeypatch.setattr(build, "INPUT", tmp_path / "release.tyd")
    build.INPUT.write_bytes(sample_input.read_bytes())
    monkeypatch.setattr(build, "INPUT_SHA256", "0" * 64)
    assert build.read_input(sample_input).meta["catalog"]["branches"]
    with pytest.raises(SystemExit, match="SHA-256"):
        build.read_input(build.INPUT)


def test_both_thinning_rules_keep_the_two_ends_and_at_most_the_cap():
    s = np.linspace(0.0, 1.0, 5000) ** 3
    points = np.column_stack([s, np.zeros_like(s)])
    by_arc = build.thin_by_arc(points, 100)
    by_count = build.thin_by_count(len(s), 100)
    for keep in (by_arc, by_count):
        assert keep[0] == 0
        assert keep[-1] == len(s) - 1
        assert np.all(np.diff(keep) > 0)
        assert len(keep) <= 100
    # equal steps of arc length are nearly equal where the members are dense, and every k-th member is not
    arc_steps = np.diff(s[by_arc])
    assert arc_steps.max() < 3 * np.median(arc_steps)
    assert np.unique(np.diff(by_count)[:-1]).size == 1
    assert build.thin_by_arc(points[:50], 100).tolist() == list(range(50))


def test_a_long_step_uses_at_most_one_arc_length_interval():
    points = np.r_[np.arange(5), 100 + np.arange(5)][:, None]
    assert build.thin_by_arc(points, 6).tolist() == [0, 2, 4, 5, 7, 9]


def test_thinning_keeps_the_ends_and_respects_the_cap_with_repeated_points():
    points = np.array([[0.0], [0.0], [1.0], [1.0]])
    assert build.thin_by_arc(points, 2).tolist() == [0, 3]


def test_the_member_cap_requires_at_least_two_members(capsys):
    with pytest.raises(SystemExit) as exc:
        build.main(["--members", "1", "--input", "missing.tyd"])
    assert exc.value.code == 2
    assert "at least 2" in capsys.readouterr().err


def test_the_two_modules_are_joined_and_other_module_syntax_stops_the_build():
    catalog = "export const a = 1;\nexport function b() {}\nexport async function c() {}\nexport class D {}\n"
    page = "import { a, b } from './catalog.js';\nconsole.log(a, b());\n"
    joined = build.module(catalog, page)
    assert "export" not in joined
    assert "import" not in joined
    assert "const a = 1;" in joined
    assert joined.index("class D") < joined.index("console.log")
    for bad_catalog, bad_page in (
        ("export default 1;\n", page),
        ("export { a };\n", page),
        (catalog, "import * as catalog from './catalog.js';\n"),
        (catalog, "import { a as b } from './catalog.js';\n"),
        (catalog, "import { x } from './other.js';\n"),
        (catalog, "  import { a } from './catalog.js';\n"),
        (catalog, "import { a } from './catalog.js';\nimport { b } from './catalog.js';\n"),
    ):
        with pytest.raises(SystemExit):
            build.module(bad_catalog, bad_page)


@pytest.mark.parametrize(
    ("page", "message"),
    [
        ("import { a\nas b } from './catalog.js';", "renaming"),
        ("if (true) import('./other.js');", "dynamic import"),
        ("const url = `http://example.org/${import\n('./other.js')}`;", "dynamic import"),
        ("if (true) console.log(import.meta.url);", "import.meta"),
        ("const a = 2;", r"(?i)both.*\ba\b"),
        ("function* a() {}", r"(?i)both.*\ba\b"),
        ("async function a() {}", r"(?i)both.*\ba\b"),
    ],
)
def test_a_join_rejects_unsupported_syntax_or_a_shared_top_level_name(page, message):
    with pytest.raises(SystemExit, match=message):
        build.module("export const a = 1;\n", page)


def test_a_runtime_import_match_names_its_file_and_line():
    with pytest.raises(SystemExit, match=r"catalog\.js:2.*dynamic import"):
        build.module("export const a = 1;\n// import('./other.js');\n", "")
    with pytest.raises(SystemExit, match=r"page\.js:3.*import\.meta"):
        build.module("export const a = 1;\n", "import { a } from './catalog.js';\n\nconsole.log(import.meta.url);")


@pytest.mark.skipif(shutil.which("node") is None, reason="needs Node.js to execute the joined module")
def test_the_joined_module_executes_across_a_semicolonless_boundary():
    catalog = "export const a = 1\n"
    page = "import {\n  a,\n} from './catalog.js';\n(() => process.stdout.write(String(a) + '\\n'))()\n{\n  const a = 2;\n}\n"
    result = subprocess.run(["node", "--input-type=module"], input=build.module(catalog, page), text=True, capture_output=True, check=False)
    assert result.returncode == 0, result.stderr
    assert result.stdout == "1\n"


@pytest.mark.skipif(shutil.which("node") is None, reason="needs Node.js to parse the joined module")
def test_the_module_of_the_page_is_parsed_by_node():
    joined = build.module((HERE / "catalog.js").read_text(encoding="utf-8"), (HERE / "page.js").read_text(encoding="utf-8"))
    command = ["node", "--check", "--input-type=module"]
    result = subprocess.run(command, input=joined, text=True, capture_output=True, check=False)
    assert result.returncode == 0, result.stderr
    # a name that both files declare outside the checks of the joiner is an error of the syntax
    twice = subprocess.run(command, input=joined + "\nconst { TOLERANCE } = {};\n", text=True, capture_output=True, check=False)
    assert "has already been declared" in twice.stderr


def test_the_sample_page_is_built_from_the_sample_answers(tmp_path):
    runtime = None if (ROOT / "src" / "pytycho" / "_static" / "tycho.js").is_file() else ""
    page = build.build_sample(tmp_path, runtime=runtime)
    html = page.read_text(encoding="utf-8")
    assert '<script type="application/octet-stream" id="catalog-data" data-encoding="base64">' in html
    assert html.count('<script type="module">') == 1
    assert "<title>Periodic orbit catalog</title>" in html
    assert "<script src=" not in html
    data = Container.read(tmp_path / "periodic-orbit-catalog.tyd")
    catalog = data.meta["catalog"]
    assert catalog["systems"][0]["id"] == "earth-moon"
    assert catalog["systems"][0]["radius_primary"] == 6378.1366
    branches = {b["key"]: b for b in catalog["branches"]}
    assert branches["earth-moon/halo/L1/S"]["mirror_of"] == "earth-moon/halo/L1/N"
    assert branches["earth-moon/vertical/L5"]["mirror"] == "y"
    assert {f["id"]: f["planar"] for f in catalog["families"]} == {"lyapunov": True, "halo": False, "vertical": False}
    assert sorted(n for n in data.names if n.startswith("earth-moon/halo/L1/N/")) == [
        f"earth-moon/halo/L1/N/{a}" for a in ("period", "source", "stability", "state")
    ]
    assert data.array("earth-moon/halo/L1/N/state").shape == (41, 6)


def test_the_slide_holds_the_branch_that_the_page_shows_first_alone(tmp_path, sample_input):
    page = build.build_slide(sample_input, tmp_path, runtime="")
    assert page == tmp_path / "periodic-orbit-catalog-slide.html"
    html = page.read_text(encoding="utf-8")
    assert '<tycho-viewer minimal="slide">' in html
    assert "<script src=" not in html
    blocks = dict(re.findall(r'data-tycho="(\w+)" data-encoding="base64">([^<]*)<', html))
    scene = json.loads(base64.b64decode(blocks["scene"]))
    data = Container(base64.b64decode(blocks["data"]))
    assert set(scene["trajectory_sets"]) == {"family", "orbit", "surfaces"}
    assert scene["frames"].keys() == {"rotating"}
    source = Container.read(sample_input)
    key = "earth-moon/halo/L1/N"
    keep = build.kept(source, key, build.MEMBERS, "arc")
    assert len(keep) == 41
    jacobi = source.array(f"{key}/jacobi")
    shown = data.array(scene["trajectory_sets"]["family"]["parameters"]["jacobi"]["array"])
    assert len(shown) == build.SLIDE_MEMBERS
    # the members are spread over the kept members from end to end
    assert np.isin(shown, jacobi[keep]).all()
    assert [shown[0], shown[-1]] == [jacobi[keep[0]], jacobi[keep[-1]]]
    current = data.array(scene["trajectory_sets"]["orbit"]["parameters"]["jacobi"]["array"])
    assert current == pytest.approx([jacobi[keep[len(keep) >> 1]]], rel=1e-6)


def test_the_slide_frames_the_family_in_a_panel_of_16_by_9(tmp_path, sample_input):
    page = build.build_slide(sample_input, tmp_path, runtime="")
    blocks = dict(re.findall(r'data-tycho="(\w+)" data-encoding="base64">([^<]*)<', page.read_text(encoding="utf-8")))
    scene = json.loads(base64.b64decode(blocks["scene"]))
    data = Container(base64.b64decode(blocks["data"]))
    (keyframe,) = scene["panels"]["rotating"]["camera"]["keyframes"]
    a, e = np.radians(keyframe["azimuth"]), np.radians(keyframe["elevation"])
    normal = np.array([np.cos(e) * np.cos(a), np.cos(e) * np.sin(a), np.sin(e)])
    right = np.cross([0, 0, 1], normal)
    right /= np.linalg.norm(right)
    up = np.cross(normal, right)
    points = np.concatenate([data.array(scene["trajectory_sets"][name]["positions"]) for name in ("family", "orbit")])
    across, upward = (points - keyframe["center"]) @ right, (points - keyframe["center"]) @ up
    half = keyframe["width"] / 2
    # the family is within the window, and it fills its width or its height but for a margin
    assert np.abs(across).max() < half
    assert np.abs(upward).max() < half * 9 / 16
    assert max(np.ptp(across) / (2 * half), np.ptp(upward) / (2 * half * 9 / 16)) > 0.85


def test_the_slide_starts_at_the_branch_and_the_number_of_orbits_of_the_page():
    page = (HERE / "page.js").read_text(encoding="utf-8")
    slot = re.search(
        r"new Slot\(catalog, \{\s*system: [^\n]*'([\w-]+)' :[^\n]*\n\s*family: '(\w+)',\s*libr: (\d+),\s*branch: '(\w+)',", page
    )
    assert slot is not None
    assert {"system": slot[1], "family": slot[2], "libr": int(slot[3]), "branch": slot[4]} == build.SLIDE
    assert re.search(rf"^const view = \{{.*?^  count: {build.SLIDE_MEMBERS},$", page, re.MULTILINE | re.DOTALL)


def test_the_slide_keeps_the_members_that_the_page_built_with_the_same_flags_keeps(tmp_path, sample_input):
    page = build.build_slide(sample_input, tmp_path, members=12, rule="every", runtime="")
    blocks = dict(re.findall(r'data-tycho="(\w+)" data-encoding="base64">([^<]*)<', page.read_text(encoding="utf-8")))
    scene = json.loads(base64.b64decode(blocks["scene"]))
    data = Container(base64.b64decode(blocks["data"]))
    source = Container.read(sample_input)
    key = "earth-moon/halo/L1/N"
    keep = build.kept(source, key, 12, "every")
    jacobi = source.array(f"{key}/jacobi")
    shown = data.array(scene["trajectory_sets"]["family"]["parameters"]["jacobi"]["array"])
    assert len(shown) == len(keep) < build.SLIDE_MEMBERS
    current = data.array(scene["trajectory_sets"]["orbit"]["parameters"]["jacobi"]["array"])
    assert current == pytest.approx([jacobi[keep[len(keep) >> 1]]], rel=1e-6)


@pytest.mark.parametrize("value", ["['it\\'s']", '["it\'s"]', "{ a: 1, // the first\n  b: 2 }", "{ a: 1, /* the first */ b: 2 }", "[`a`]"])
def test_a_constant_of_the_page_that_is_not_a_plain_literal_is_refused_by_name(tmp_path, monkeypatch, value):
    (tmp_path / "page.js").write_text(f"const ODD = {value};\n", encoding="utf-8")
    monkeypatch.setattr(build, "HERE", tmp_path)
    with pytest.raises(SystemExit, match="ODD"):
        build.literal("ODD")


def test_a_member_of_the_slide_is_not_sampled_at_an_absolute_tolerance_that_the_integrator_cannot_take():
    with pytest.raises(SystemExit, match="atol"):
        build.sampled(np.array([0.8, 0, 0, 0, 0.1, 0]), 3.0, 0.01215, {"rtol": 1e-9, "atol": 1e-12, "minSamples": 96, "maxSamples": 160})


def test_a_member_of_the_slide_is_sampled_over_one_period_on_its_orbit():
    answer = json.loads((SAMPLE / "earth-moon_halo_L1_N.json").read_text(encoding="utf-8"))
    mu = float(answer["system"]["mass_ratio"])
    row = [float(v) for v in answer["data"][len(answer["data"]) // 2]]
    state, period = np.array(row[:6]), row[answer["fields"].index("period")]
    options = {"rtol": 1e-9, "minSamples": 96, "maxSamples": 160}
    positions, time = build.sampled(state, period, mu, options)
    assert 96 <= len(time) <= 160
    assert time[0] == 0
    assert time[-1] == pytest.approx(period, rel=1e-12)
    assert (np.diff(time) > 0).all()
    assert positions[0] == pytest.approx(state[:3], abs=1e-12)
    assert positions[-1] == pytest.approx(state[:3], abs=1e-6)
    # between the ends of the steps, the samples lie on the orbit
    for j in (17, 61, 113):
        end = bifurcations.integrate(state[None], np.array([time[j]]), mu, 1e-12)[0][0]
        assert positions[j] == pytest.approx(end[:3], abs=1e-5)


@pytest.mark.skipif(not INPUT.is_file(), reason="needs periodic-orbit-catalog-input.tyd, attached to each GitHub Release")
def test_the_whole_catalog_is_thinned_to_about_the_cap_per_branch(tmp_path):
    build.build(INPUT, tmp_path, runtime="")
    data = Container.read(tmp_path / "periodic-orbit-catalog.tyd")
    branches = data.meta["catalog"]["branches"]
    assert len({b["system"] for b in branches}) == 7
    for branch in branches:
        if not branch["mirror_of"]:
            assert branch["count"] == len(data.array(f"{branch['key']}/period")) == min(branch["whole"], build.MEMBERS)
        assert all(0 <= b["at"] <= branch["count"] - 1 for b in branch["bifurcations"])


@pytest.mark.skipif(not INPUT.is_file(), reason="needs periodic-orbit-catalog-input.tyd, attached to each GitHub Release")
@pytest.mark.parametrize(
    ("family", "born", "jacobi"),
    [
        ("lyapunov/L1", "halo/L1/N", 3.1744),
        ("lyapunov/L2", "halo/L2/N", 3.1521),
        ("lyapunov/L1", "axial/L1", 3.0214),
        ("lyapunov/L2", "axial/L2", 3.0138),
        ("vertical/L1", "axial/L1", 2.9918),
        ("vertical/L2", "axial/L2", 2.9671),
    ],
)
def test_the_input_has_the_known_bifurcations_of_the_earth_moon_system(family, born, jacobi):
    data = Container.read(INPUT)
    branch = next(b for b in data.meta["catalog"]["branches"] if b["key"] == f"earth-moon/{family}")
    at = [b["at"] for b in branch["bifurcations"] if f"earth-moon/{born}" in b["into"]]
    assert len(at) == 1
    values = data.array(f"earth-moon/{family}/jacobi")
    assert abs(np.interp(at[0], np.arange(len(values)), values) - jacobi) < 1e-4


@pytest.fixture(scope="module")
def full_input() -> Container:
    return Container.read(INPUT)


def _bifurcations(data: Container, key: str, kind: str) -> list[dict]:
    branch = next(b for b in data.meta["catalog"]["branches"] if b["key"] == key)
    return [b for b in branch["bifurcations"] if b["type"] == kind]


# the period-multiplying bifurcations of the Earth-Moon system in Tables 4 to 11 of Aydin and Joung 2026, as Jacobi constants, and in
# Table 4 of Caleb et al. 2023, as periods. the second period-doubling of the L2 Lyapunov family, at 2.83529544, lies beyond the catalog
PUBLISHED = [
    ("lyapunov/L1", "doubling", "jacobi", 2.94927519),
    ("lyapunov/L1", "tripling", "jacobi", 2.95928993),
    ("lyapunov/L1", "quadrupling", "jacobi", 2.9709831),
    ("lyapunov/L2", "doubling", "jacobi", 2.95572007),
    ("lyapunov/L2", "tripling", "jacobi", 2.96368427),
    ("lyapunov/L2", "quadrupling", "jacobi", 2.97326221),
    ("halo/L1/N", "doubling", "jacobi", 2.94344119),
    ("halo/L1/N", "doubling", "jacobi", 2.99863011),
    ("halo/L2/N", "doubling", "jacobi", 3.01714367),
    ("halo/L2/N", "doubling", "jacobi", 3.05802218),
    ("halo/L2/N", "tripling", "jacobi", 3.07783646),
    ("halo/L2/N", "quadrupling", "jacobi", 3.10429009),
    ("lpo/W", "doubling", "jacobi", 3.18487359),
    ("lpo/W", "quadrupling", "jacobi", 3.19042228),
    ("lpo/E", "doubling", "jacobi", 3.17065216),
    ("lpo/E", "tripling", "jacobi", 3.17529837),
    ("halo/L2/N", "doubling", "period", 1.3743249408285),
    ("halo/L2/N", "doubling", "period", 2.169092019482),
    ("halo/L2/N", "doubling", "period", 2.7551978681948),
    ("halo/L2/N", "doubling", "period", 2.7636215161173),
    ("halo/L2/N", "tripling", "period", 3.0725716868114),
    ("halo/L2/N", "quadrupling", "period", 2.0820098373335),
    ("halo/L2/N", "quadrupling", "period", 2.2546986704307),
    ("halo/L2/N", "quadrupling", "period", 3.1894126931627),
]


@pytest.mark.skipif(not INPUT.is_file(), reason="needs periodic-orbit-catalog-input.tyd, attached to each GitHub Release")
@pytest.mark.parametrize(("family", "kind", "quantity", "value"), PUBLISHED)
def test_the_input_has_the_published_period_multiplying_bifurcations_of_the_earth_moon_system(full_input, family, kind, quantity, value):
    values = full_input.array(f"earth-moon/{family}/{quantity}")
    found = [np.interp(b["at"], np.arange(len(values)), values) for b in _bifurcations(full_input, f"earth-moon/{family}", kind)]
    assert min(abs(np.array(found) - value)) < (1e-5 if quantity == "jacobi" else 2e-4)


# period-multiplying crossings that were found with the indices of the trace formulas at a tolerance of 1e-10, and that are not
# found with the indices at 1e-12. they lie on near-Keplerian orbits around the primary, or they were placed far from the crossing
FALSE = [
    ("saturn-titan/lyapunov/L3", "doubling", 179.077),
    ("saturn-titan/lyapunov/L3", "tripling", 239.727),
    ("saturn-titan/lyapunov/L3", "quadrupling", 322.999),
    ("sun-mars/resonant/11", "doubling", 168.532),
    ("sun-mars/resonant/11", "tripling", 198.844),
    ("sun-mars/resonant/11", "quadrupling", 240.290),
    ("sun-mars/resonant/12", "tripling", 5.373),
    ("sun-mars/resonant/12", "quadrupling", 38.973),
    ("sun-earth/resonant/12", "quadrupling", 96.472),
    ("saturn-enceladus/resonant/12", "tripling", 160.734),
    ("saturn-enceladus/resonant/12", "quadrupling", 177.717),
    ("saturn-enceladus/resonant/13", "tripling", 49.544),
    ("saturn-enceladus/resonant/13", "quadrupling", 63.851),
    ("earth-moon/lpo/W", "doubling", 782.608),
    ("earth-moon/resonant/12", "tripling", 1289.642),
    ("earth-moon/resonant/23", "doubling", 1140.918),
]


@pytest.mark.skipif(not INPUT.is_file(), reason="needs periodic-orbit-catalog-input.tyd, attached to each GitHub Release")
@pytest.mark.parametrize(("key", "kind", "at"), FALSE)
def test_the_input_does_not_have_the_false_crossings_of_a_loose_tolerance(full_input, key, kind, at):
    assert all(abs(b["at"] - at) > 2 for b in _bifurcations(full_input, key, kind))


@pytest.mark.skipif(not INPUT.is_file(), reason="needs periodic-orbit-catalog-input.tyd, attached to each GitHub Release")
def test_the_near_keplerian_members_of_the_saturn_titan_l3_lyapunov_family_do_not_bifurcate(full_input):
    found = [b for kind in ("doubling", "tripling", "quadrupling") for b in _bifurcations(full_input, "saturn-titan/lyapunov/L3", kind)]
    assert all(b["at"] >= 1000 for b in found)


@pytest.mark.skipif(not INPUT.is_file(), reason="needs periodic-orbit-catalog-input.tyd, attached to each GitHub Release")
@pytest.mark.parametrize(
    ("system", "born"),
    [("earth-moon", "butterfly"), ("saturn-titan", "butterfly")]
    + [
        (system, "dragonfly")
        for system in ("sun-earth", "sun-mars", "earth-moon", "mars-phobos", "jupiter-europa", "saturn-enceladus", "saturn-titan")
    ],
)
def test_the_l2_halo_family_doubles_into_the_butterfly_and_dragonfly_families(full_input, system, born):
    assert any(f"{system}/{born}/N" in b["into"] for b in _bifurcations(full_input, f"{system}/halo/L2/N", "doubling"))


@pytest.mark.skipif(not INPUT.is_file(), reason="needs periodic-orbit-catalog-input.tyd, attached to each GitHub Release")
@pytest.mark.parametrize(
    ("family", "kind", "planar"), [("lyapunov/L1", "doubling", "resonant/32"), ("lyapunov/L2", "tripling", "resonant/23")]
)
def test_a_crossing_of_the_out_of_plane_index_is_not_matched_to_a_planar_family(full_input, family, kind, planar):
    assert all(f"earth-moon/{planar}" not in b["into"] for b in _bifurcations(full_input, f"earth-moon/{family}", kind))


@pytest.mark.skipif(not INPUT.is_file(), reason="needs periodic-orbit-catalog-input.tyd, attached to each GitHub Release")
def test_the_l3_lyapunov_family_bifurcates_into_the_l3_axial_family_where_it_crosses_out_of_its_plane(full_input):
    found = [b["at"] for b in _bifurcations(full_input, "earth-moon/lyapunov/L3", "tangent") if "earth-moon/axial/L3" in b["into"]]
    assert len(found) == 1
    assert abs(found[0] - 458.635) < 2


# crossings of 1 that were found where an index stays on 1 within the error of the integration (the first three), where it reaches 1
# and turns back (the next three), and where it does not reach 1 (the last four)
NOT_CROSSING = [
    ("sun-earth/vertical/L4", 182.968),
    ("sun-earth/resonant/23", 3708.317),
    ("saturn-titan/axial/L3", 265.929),
    ("sun-earth/axial/L2", 2158.388),
    ("sun-earth/axial/L2", 2160.917),
    ("jupiter-europa/axial/L1", 470.347),
    ("sun-earth/resonant/41", 1777.215),
    ("earth-moon/dro", 2016.316),
    ("mars-phobos/vertical/L4", 283.835),
    ("mars-phobos/vertical/L4", 654.620),
]


@pytest.mark.skipif(not INPUT.is_file(), reason="needs periodic-orbit-catalog-input.tyd, attached to each GitHub Release")
@pytest.mark.parametrize(("key", "at"), NOT_CROSSING)
def test_the_input_does_not_have_tangent_bifurcations_where_no_index_crosses_1(full_input, key, at):
    assert all(abs(b["at"] - at) > 2 for kind in ("tangent", "fold") for b in _bifurcations(full_input, key, kind))


@pytest.mark.skipif(not INPUT.is_file(), reason="needs periodic-orbit-catalog-input.tyd, attached to each GitHub Release")
@pytest.mark.parametrize(
    ("key", "at"), [("saturn-titan/halo/L1/N", 132.954), ("saturn-titan/halo/L1/S", 309.596), ("mars-phobos/lpo/E", 1171.640)]
)
def test_the_input_has_folds_where_neither_the_mirror_image_nor_a_family_of_another_period_is_born(full_input, key, at):
    assert [b["into"] for b in _bifurcations(full_input, key, "fold") if abs(b["at"] - at) <= 2] == [[]]


def _collisions(data: Container, kind: str) -> set[tuple[str, int]]:
    """The branches that are not mirror images, each with the member before each of its collisions of the type ``kind``."""
    return {
        (e["key"], int(b["at"]))
        for e in data.meta["catalog"]["branches"]
        if not e["mirror_of"]
        for b in e["bifurcations"]
        if b["type"] == kind
    }


# the members before the Krein collisions of the investigation of #109. the last three are between the same two members as a fold
KREIN = {
    ("sun-mars/butterfly/N", 1372),
    ("earth-moon/butterfly/N", 2331),
    ("saturn-titan/butterfly/N", 1213),
    ("earth-moon/halo/L1/N", 4250),
    ("sun-earth/butterfly/N", 1250),
    ("mars-phobos/butterfly/N", 509),
    ("jupiter-europa/butterfly/N", 1636),
}


@pytest.mark.skipif(not INPUT.is_file(), reason="needs periodic-orbit-catalog-input.tyd, attached to each GitHub Release")
def test_the_input_has_the_krein_collisions_of_two_elliptic_pairs(full_input):
    assert _collisions(full_input, "krein") == KREIN


# the members before the collisions of two hyperbolic pairs of the investigation of #109. one member with two real indices between two
# complex pairs is the end of a collision on each side, and only the first of the two is kept
HYPERBOLIC = {
    "sun-earth/butterfly/N": [482, 488, 891, 957, 1182],
    "sun-mars/butterfly/N": [433, 436, 936, 1017, 1290],
    "earth-moon/butterfly/N": [120, 434, 1066, 1149, 2172, 2199],
    "mars-phobos/butterfly/N": [86, 422, 438],
    "jupiter-europa/butterfly/N": [494, 665, 676, 1127, 1135, 1400, 1444, 1591],
    "saturn-enceladus/butterfly/N": [742, 888, 890, 1236, 1440, 1473],
    "saturn-titan/butterfly/N": [417, 442, 841, 909, 1141, 1145],
}


@pytest.mark.skipif(not INPUT.is_file(), reason="needs periodic-orbit-catalog-input.tyd, attached to each GitHub Release")
def test_the_input_has_the_collisions_of_two_hyperbolic_pairs_on_the_butterfly_families_only(full_input):
    assert _collisions(full_input, "hyperbolic") == {(key, member) for key, members in HYPERBOLIC.items() for member in members}


@pytest.mark.usefixtures("without_bifurcations")
def test_planarity_is_determined_by_the_family_definition(tmp_path):
    folder = _sample_copy(tmp_path, "earth-moon_lyapunov_L1")
    path = folder / "earth-moon_lyapunov_L1.json"
    answer = json.loads(path.read_text())
    for row in answer["data"]:
        row[2] = "1e-5"
    path.write_text(json.dumps(answer))
    meta = pack.pack(folder, None, tmp_path / "out.tyd")
    assert meta["families"] == [{"id": "lyapunov", "name": "Lyapunov", "planar": True}]


@pytest.mark.skipif(not INPUT.is_file(), reason="needs periodic-orbit-catalog-input.tyd, attached to each GitHub Release")
def test_the_real_branches_agree_with_the_planarity_of_their_family():
    data = Container.read(INPUT)
    for b in data.meta["catalog"]["branches"]:
        if b["mirror_of"] is None:
            out_of_plane = np.abs(data.array(f"{b['key']}/state")[:, [2, 5]]).max()
            if b["family"] in pack.PLANAR_FAMILIES:
                assert out_of_plane < 1e-4, b["key"]
            else:
                assert out_of_plane > 1e-3, b["key"]


@pytest.mark.parametrize("status", [400, 503])
def test_an_http_error_response_is_closed_and_is_not_kept(tmp_path, monkeypatch, status):
    asked = []
    errors = []
    waits = []

    def refuse(request, **_):
        asked.append(request.full_url)
        body = io.BytesIO(b'{"message": "request failed"}')
        error = urllib.error.HTTPError(request.full_url, status, "Request failed", Message(), body)
        errors.append(error)
        raise error

    monkeypatch.setattr(fetch.urllib.request, "urlopen", refuse)
    monkeypatch.setattr(fetch.time, "sleep", waits.append)
    assert fetch.main(["--cache", str(tmp_path), "--system", "earth-moon"]) == 1
    assert len(asked) == (1 if status == 400 else 5)
    assert waits == ([] if status == 400 else [10, 20, 40, 80])
    assert all(error.fp.closed for error in errors)
    assert list(tmp_path.iterdir()) == []


@pytest.mark.parametrize("error", [IncompleteRead(b"{", 10), ConnectionResetError("connection reset")])
def test_a_connection_error_is_retried_with_backoff(tmp_path, monkeypatch, error):
    asked = []
    waits = []

    def fail(url, _agent):
        asked.append(url)
        raise error

    monkeypatch.setattr(fetch, "download", fail)
    monkeypatch.setattr(fetch.time, "sleep", waits.append)
    assert fetch.main(["--cache", str(tmp_path)]) == 1
    assert len(asked) == 5
    assert waits == [10, 20, 40, 80]


def test_a_cached_answer_without_a_manifest_entry_is_reused(tmp_path, monkeypatch):
    query = fetch.requests()[0]
    path = tmp_path / fetch.file_name(query)
    body = b'{"count": "42"}'
    path.write_bytes(body)
    saved = 1_700_000_000
    os.utime(path, (saved, saved))
    monkeypatch.setattr(fetch, "requests", lambda: [query])
    monkeypatch.setattr(fetch.time, "sleep", lambda _seconds: None)
    with patch.object(fetch, "download", return_value=body) as download:
        assert fetch.main(["--cache", str(tmp_path)]) == 0
        download.assert_not_called()
    manifest = json.loads((tmp_path / "manifest.json").read_text())
    record = manifest[path.name]
    assert record["retrieved"] == datetime.fromtimestamp(saved, timezone.utc).isoformat(timespec="seconds")
    assert (record["count"], record["sha256"]) == (42, hashlib.sha256(body).hexdigest())


def _rotation(angle: float) -> np.ndarray:
    return np.array([[np.cos(angle), -np.sin(angle)], [np.sin(angle), np.cos(angle)]])


_TRIVIAL = np.array([[1.0, 0.7], [0.0, 1.0]])
_BASIS = np.eye(6) + 0.3 * np.random.default_rng(1).standard_normal((6, 6))


def _conjugated(blocks: list[np.ndarray]) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """A 6 by 6 matrix with the eigenvalues of the diagonal blocks, conjugated by ``_BASIS``, and the right and the left
    eigenvectors of its first block when this block is ``_TRIVIAL``."""
    m = np.zeros((6, 6))
    at = 0
    for block in blocks:
        m[at : at + len(block), at : at + len(block)] = block
        at += len(block)
    return _BASIS @ m @ np.linalg.inv(_BASIS), _BASIS[:, 0], np.linalg.inv(_BASIS)[1]


def test_the_stability_indices_are_the_two_nontrivial_pairs_of_a_monodromy_matrix():
    saddle_and_center, flow, gradient = _conjugated([_TRIVIAL, np.diag([40.0, 1 / 40]), _rotation(2.0)])
    quadruplet = np.zeros((4, 4))
    quadruplet[:2, :2], quadruplet[2:, 2:] = 3.0 * _rotation(0.4), _rotation(0.4) / 3.0
    complex_pair = _conjugated([_TRIVIAL, quadruplet])[0]
    nu = bifurcations.stability_indices(np.stack([saddle_and_center, complex_pair]), np.stack([flow] * 2), np.stack([gradient] * 2))
    assert np.allclose(sorted(nu[0].real), [np.cos(2.0), (40 + 1 / 40) / 2], rtol=1e-10)
    assert np.allclose(nu[0].imag, 0)
    lam = 3.0 * np.exp(0.4j)
    assert np.allclose(sorted(nu[1], key=lambda v: v.imag), sorted([(lam + 1 / lam) / 2, np.conj(lam + 1 / lam) / 2], key=lambda v: v.imag))


def test_the_trivial_pair_is_removed_where_the_integration_moves_it_off_one():
    m, flow, gradient = _conjugated([_TRIVIAL, np.diag([40.0, 1 / 40]), _rotation(2.0)])
    # errors along the vector field, and errors in proportion to the change of the Jacobi constant, move the trivial pair to 0.97 and
    # 0.98, as the errors of the integration do along a near-Keplerian family. they leave the other eigenvalues where they are
    rng = np.random.default_rng(3)
    along, across = rng.standard_normal(6), rng.standard_normal(6)
    m = m + np.outer(flow, -0.03 * along / (along @ flow)) + np.outer(-0.02 * across / (gradient @ across), gradient)
    assert np.abs(np.linalg.eigvals(m)[:, None] - [0.97, 0.98]).min(0).max() < 1e-9
    nu = bifurcations.stability_indices(m[None], flow[None], gradient[None])[0]
    assert np.allclose(sorted(nu.real), [np.cos(2.0), (40 + 1 / 40) / 2], rtol=1e-10)


def test_the_largest_stability_index_of_the_sample_lyapunov_members_is_jpls():
    rows = pack.rows_of(json.loads((SAMPLE / "earth-moon_lyapunov_L1.json").read_text())["data"])[::8]
    mu = float(json.loads((SAMPLE / "earth-moon_lyapunov_L1.json").read_text())["system"]["mass_ratio"])
    nu = bifurcations.indices(rows[:, :6], rows[:, 7], mu)[:, :2]
    assert np.allclose(bifurcations.catalog_index(nu), rows[:, 8], rtol=1e-3)


def test_the_catalog_index_is_one_for_a_stable_orbit_and_follows_the_largest_eigenvalue_otherwise():
    eigenvalue = 1.5 * np.exp(0.7j)
    pair = (eigenvalue + 1 / eigenvalue) / 2
    nu = np.array([[0.5, -0.3], [3.0, 0.2], [0.5, -4.0], [pair, pair.conjugate()]], dtype=complex)
    assert np.allclose(bifurcations.catalog_index(nu), [1.0, 3.0, 4.0, (1.5 + 1 / 1.5) / 2])


def test_crossings_are_placed_by_linear_interpolation_and_named_in_order_along_the_branch():
    s = np.linspace(0.0, 1.0, 11)
    nu = np.column_stack([0.55 + s, -1.25 + s]).astype(complex)
    found = bifurcations.crossings(nu, jacobi=3.0 + s, pieces=[])
    assert [kind for _, kind in found] == ["doubling", "tangent", "tripling"]
    # the product of both indices is interpolated, which is not linear between two members
    assert np.allclose([at for at, _ in found], [2.5, 4.5, 7.5], atol=0.02)
    assert bifurcations.crossings(nu, jacobi=3.0 + s, pieces=[5]) == [found[0], found[2]]
    only = np.column_stack([0.55 + s, np.full(11, 0.3)]).astype(complex)
    assert bifurcations.crossings(only, jacobi=3.0 + s, pieces=[]) == [(4.5, "tangent")]


def test_a_tangent_crossing_at_a_turning_point_of_the_jacobi_constant_is_a_fold():
    s = np.linspace(0.0, 1.0, 11)
    nu = np.column_stack([0.55 + s, np.full(11, 0.3)]).astype(complex)
    assert bifurcations.crossings(nu, jacobi=3.0 - (s - 0.47) ** 2, pieces=[]) == [(4.5, "fold")]


def test_crossings_of_one_type_within_two_members_are_one_bifurcation():
    nu = np.zeros((40, 2), dtype=complex)
    # one member lies below 1, with a crossing on each side of it
    nu[:, 0] = 0.99 + 0.02 * np.abs(np.arange(40) - 20.4)
    assert bifurcations.crossings(nu, jacobi=np.arange(40.0), pieces=[]) == [(19.9, "tangent")]
    # five members lie below 1
    nu[:, 0] -= 0.04
    assert bifurcations.crossings(nu, jacobi=np.arange(40.0), pieces=[]) == [(17.9, "tangent"), (22.9, "tangent")]


def test_a_member_whose_index_disagrees_with_the_catalog_is_left_out():
    s = np.linspace(0.0, 1.0, 11)
    nu = np.column_stack([0.55 + s, np.full(11, 0.3)]).astype(complex)
    stability = bifurcations.catalog_index(nu)
    stability[5] *= 1.1
    assert bifurcations.crossings(nu, jacobi=3.0 + s, pieces=[], stability=stability) == []
    stability[5] /= 1.1
    assert bifurcations.crossings(nu, jacobi=3.0 + s, pieces=[], stability=stability) == [(4.5, "tangent")]


def test_an_index_that_stays_on_a_critical_value_within_the_noise_does_not_cross():
    # the noise is larger than DEPTH, so that NOISE alone keeps the members on neither side
    noise = 1e-4 * np.random.default_rng(2).standard_normal(200)
    nu = np.column_stack([1.0 + noise, np.linspace(0.2, 0.4, 200)]).astype(complex)
    assert (np.diff(np.sign(noise)) != 0).sum() > 50
    assert bifurcations.crossings(nu, jacobi=np.linspace(3.0, 3.1, 200), pieces=[]) == []


def test_an_index_that_stays_within_the_depth_of_a_critical_value_does_not_cross():
    # the indices are smooth, so their scatter is far below the depth
    k = np.arange(200.0)
    wander = 1.0 + 1e-6 * np.sin(k / 7)
    touch = 1.0 + 1e-3 * ((k - 100) / 50) ** 2 - 2e-6
    deep = 1.0 + 1e-4 * np.sin(k / 7)
    for index, count in ((wander, 0), (touch, 0), (deep, 9)):
        nu = np.column_stack([index, np.linspace(0.2, 0.4, 200)]).astype(complex)
        assert len(bifurcations.crossings(nu, jacobi=np.linspace(3.0, 3.1, 200), pieces=[])) == count


def test_a_slow_crossing_is_found_once_in_the_noise():
    slow = 1.0 + 3e-5 * (np.arange(200) - 120.4) + 1e-4 * np.random.default_rng(5).standard_normal(200)
    nu = np.column_stack([slow, np.linspace(0.2, 0.4, 200)]).astype(complex)
    assert (np.diff(np.sign(slow - 1.0)) != 0).sum() > 1
    found = bifurcations.crossings(nu, jacobi=np.linspace(3.0, 3.1, 200), pieces=[])
    assert [kind for _, kind in found] == ["tangent"]
    assert abs(found[0][0] - 120.4) < 5


def test_the_scatter_of_a_sequence_is_its_noise_and_not_its_curvature_or_a_kink():
    x = np.linspace(0.0, 1.0, 400)
    smooth = np.exp(3 * x) + np.where(x > 0.5, 40 * (x - 0.5), 0.0)
    noise = 1e-6 * np.random.default_rng(4).standard_normal(400)
    assert bifurcations.scatter(smooth).max() < 1e-9
    scatter = bifurcations.scatter(smooth + noise)
    assert abs(np.median(scatter) - 1e-6) < 2e-7
    assert scatter.min() > 5e-7
    assert scatter.max() < 2e-6
    assert bifurcations.scatter(np.arange(6.0)).tolist() == [0] * 6


def test_a_complex_pair_of_indices_does_not_cross():
    s = np.linspace(0.0, 1.0, 11)
    nu = np.column_stack([s - 0.5 + 0.2j, s - 0.5 - 0.2j])
    assert bifurcations.crossings(nu, jacobi=3.0 + s, pieces=[]) == []


def test_a_crossing_is_found_between_a_real_pair_around_the_critical_value_and_a_complex_pair():
    # the two indices can meet, and become a complex pair, only on one side of the critical value. here they meet above 1, after one
    # of them has crossed 1, and the two pairs of multipliers collide off the unit circle
    nu = np.array([[0.7, 1.3], [0.8, 1.2], [1.05 + 0.1j, 1.05 - 0.1j], [1.1 + 0.2j, 1.1 - 0.2j]])
    found = bifurcations.crossings(nu, jacobi=np.arange(4.0), pieces=[])
    assert [kind for _, kind in found] == ["tangent", "hyperbolic"]
    assert 1 < found[0][0] < found[1][0] < 2


def test_a_period_multiplying_crossing_is_left_out_where_its_index_changes_by_more_than_half_between_two_members():
    s = np.arange(12.0)
    for slope, kinds in ((0.45, ["doubling", "tripling", "quadrupling", "tangent"]), (0.55, ["tangent"])):
        # the indices are ordered by their size, as stability_indices orders them, and they swap their places where -1 is crossed
        nu = np.array([sorted((-2.99 + slope * k, 1.05), key=abs, reverse=True) for k in s], dtype=complex)
        assert [kind for _, kind in bifurcations.crossings(nu, jacobi=3.0 + s, pieces=[])] == kinds


@pytest.mark.parametrize(("center", "kind"), [(0.3, "krein"), (-0.7, "krein"), (-8.7, "hyperbolic"), (5.0, "hyperbolic")])
def test_two_real_indices_that_become_a_complex_pair_collide_on_the_unit_circle_or_off_it(center, kind):
    # half the difference of the two indices is real before member 20.4 and imaginary after it
    half = np.sqrt((1e-3 * (20.4 - np.arange(40.0))).astype(complex))
    nu = np.column_stack([center + half, center - half])
    assert bifurcations.crossings(nu, jacobi=np.arange(40.0), pieces=[]) == [(20.4, kind)]
    assert bifurcations.crossings(nu[::-1], jacobi=np.arange(40.0), pieces=[]) == [(18.6, kind)]


@pytest.mark.parametrize(("place", "kind"), [(10.1, "hyperbolic"), (10.9, "krein")])
def test_a_collision_is_typed_by_the_half_sum_of_the_indices_at_its_place(place, kind):
    # the half sum is -1.05 at member 10 and -0.95 at member 11, and is taken at the place of the collision between them
    half = np.sqrt((1e-3 * (place - np.arange(20.0))).astype(complex))
    center = -1.05 + 0.1 * (np.arange(20.0) - 10)
    nu = np.column_stack([center + half, center - half])
    found = bifurcations.crossings(nu, jacobi=np.arange(20.0), pieces=[])
    assert [(at, k) for at, k in found if k in ("krein", "hyperbolic")] == [(place, kind)]


def test_a_member_whose_index_disagrees_with_the_catalog_is_left_out_with_the_collisions_beside_it():
    half = np.sqrt((1e-3 * (20.4 - np.arange(40.0))).astype(complex))
    nu = np.column_stack([0.3 + half, 0.3 - half])
    stability = bifurcations.catalog_index(nu)
    stability[20] *= 1.1
    assert bifurcations.crossings(nu, jacobi=np.arange(40.0), pieces=[], stability=stability) == []
    stability[20] /= 1.1
    assert bifurcations.crossings(nu, jacobi=np.arange(40.0), pieces=[], stability=stability) == [(20.4, "krein")]


def test_the_branches_of_the_planar_families_are_searched_as_planar(monkeypatch):
    seen = {}

    def find(members, _mass_ratio, _mirrors, _map):
        seen.update({key: member["planar"] for key, member in members.items()})
        return {}

    monkeypatch.setitem(sys.modules, "bifurcations", types.SimpleNamespace(find=find))
    rows = np.zeros((3, 9))
    branches = {
        f"s/{family}": {"system": "s", "family": family, "rows": rows, "pieces": []} for family in ("lyapunov", "halo", "dro", "vertical")
    }
    pack.find_bifurcations(branches, {"s": {"id": "s", "mass_ratio": 0.01}})
    assert seen == {"s/lyapunov": True, "s/halo": False, "s/dro": True, "s/vertical": False}


def test_two_indices_that_are_a_complex_pair_within_the_noise_do_not_collide():
    # along a near-Keplerian family, both indices stay near 1, and the errors of the integration make them a complex pair at times
    half = np.where(np.arange(40) % 3 == 0, 1e-5j, 2e-3)
    nu = np.column_stack([1 + half, 1 - half])
    assert bifurcations.crossings(nu, jacobi=np.arange(40.0), pieces=[]) == []


def test_two_pairs_collide_on_the_unit_circle_where_one_index_has_crossed_1_by_the_next_member():
    # on three butterfly families, a Krein collision and a crossing of 1 are between the same two members
    nu = np.array([[0.6 + 0.3j, 0.6 - 0.3j], [0.62 + 0.1j, 0.62 - 0.1j], [1.29, 0.05], [1.5, 0.1]])
    found = bifurcations.crossings(nu, jacobi=np.arange(4.0), pieces=[])
    assert [kind for _, kind in found] == ["krein", "tangent"]
    assert 1 < found[0][0] < found[1][0] < 2


def test_collisions_of_one_type_within_two_members_are_one_collision_and_collisions_of_two_types_are_two():
    # one member with two real indices lies between two complex pairs
    for nu, kinds in (
        ([[-8.7 + 0.3j, -8.7 - 0.3j], [-8.8, -8.6], [-8.7 + 0.3j, -8.7 - 0.3j]], ["hyperbolic"]),
        ([[-1.3 + 0.05j, -1.3 - 0.05j], [-1.2, -0.8], [-0.7 + 0.05j, -0.7 - 0.05j]], ["hyperbolic", "krein"]),
    ):
        found = bifurcations.crossings(np.array(nu), jacobi=np.arange(3.0), pieces=[])
        assert [kind for _, kind in found if kind in ("krein", "hyperbolic")] == kinds


_ANGLE = np.linspace(0.0, 2 * np.pi, 400, endpoint=False)
_ORBIT = 0.5 * np.column_stack([np.cos(_ANGLE), np.sin(_ANGLE), np.zeros(400), -np.sin(_ANGLE), np.cos(_ANGLE), np.zeros(400)])


def test_a_born_family_lies_on_the_bifurcating_orbit_with_the_multiple_of_its_period():
    def branch(offset: float, period: float) -> dict:
        return {"state": _ORBIT[[0, 100]] + offset, "period": np.array([period, 9.0])}

    candidates = {
        "near": branch(1e-3, 6.0 * 1.004),
        "farther": branch(1e-2, 6.0),
        "longer": branch(0.0, 6.0 * 1.01),
    }
    assert bifurcations.born(_ORBIT, 3.0, 2, candidates) == ["near"]
    # a tangent bifurcation is matched more loosely in the state, as the first member of a born family can lie far from the crossing
    assert bifurcations.born(_ORBIT, 6.0, 1, candidates) == ["near", "farther"]


def _branch(index, vertical, z: float = 0.0, planar: bool = True, turn: bool = False) -> dict:
    """A branch of 12 members on ``_ORBIT``, raised by ``z``, with the stability indices 3 and ``index`` and the out-of-plane index
    ``vertical``. With ``turn``, its Jacobi constant turns at member 5.5."""
    k = np.arange(12.0)
    state = _ORBIT[30 * np.arange(12)].copy()
    state[:, 2] = z
    nu = np.column_stack(np.broadcast_arrays(3.0, index, vertical)).astype(complex)
    jacobi = 3.0 + 1e-3 * (k - 5.5) ** 2 if turn else 3.0 + 0.01 * k
    return {"state": state, "period": np.full(12, 6.0), "jacobi": jacobi, "pieces": [], "planar": planar, "nu": nu}


def _found(branches: dict[str, dict], mirrors: dict[str, str]) -> dict[str, list[dict]]:
    """The bifurcations that ``find`` gives to ``branches``, with the indices of each branch taken from its ``nu``, and the orbit of
    each member taken as ``_ORBIT`` raised to the member."""

    def given(function, states, *_):
        if function is bifurcations.indices:
            return [next(b["nu"] for b in branches.values() if np.shares_memory(b["state"], state)) for state in states]
        return [_ORBIT + np.array([0, 0, state[2], 0, 0, 0]) for state in states]

    return bifurcations.find(branches, 0.01, mirrors, given)


def test_a_planar_family_bifurcates_into_planar_families_in_its_plane_and_into_spatial_families_out_of_it():
    s = np.linspace(0.5, 1.5, 12)
    for vertical, into in ((3.0, ["planar"]), (s, ["spatial"])):
        branches = {"parent": _branch(s, vertical), "planar": _branch(0.2, 3.0), "spatial": _branch(0.2, 3.0, z=1e-3, planar=False)}
        assert [b["into"] for b in _found(branches, {})["parent"]] == [into]


def test_both_indices_of_a_planar_member_that_cross_between_the_same_two_members_are_two_bifurcations():
    # the in-plane index, 3 + index - vertical, crosses -1/2 at member 5.5 and the out-of-plane index at member 5.225, where the product
    # of their differences from -1/2 keeps its sign
    vertical = np.linspace(-0.31, -0.71, 12)
    branches = {
        "parent": _branch(np.linspace(-0.3, -0.7, 12) - 3 + vertical, vertical),
        "planar": {**_branch(0.2, 3.0), "period": np.full(12, 18.0)},
        "spatial": {**_branch(0.2, 3.0, z=1e-3, planar=False), "period": np.full(12, 18.0)},
    }
    found = _found(branches, {})["parent"]
    assert [(b["at"], b["type"], b["into"]) for b in found] == [(5.225, "tripling", ["spatial"]), (5.5, "tripling", ["planar"])]


def test_the_indices_of_a_planar_member_are_the_indices_of_the_two_blocks_of_its_monodromy_matrix():
    # where the in-plane and the out-of-plane index are near each other, the errors of the integration can make them a complex pair
    pair = (np.linspace(0.95, 1.05, 12) + 1.06) / 2
    branch = _branch(pair + 0.05j, 1.06)
    branch["nu"][:, 0] = pair - 0.05j
    found = _found({"planar": branch}, {})["planar"]
    assert [b["type"] for b in found] == ["tangent"]
    assert abs(found[0]["at"] - 5.5) < 1e-3


def test_the_in_plane_and_the_out_of_plane_index_of_a_planar_member_cross_without_a_collision():
    # the two indices cross at member 5.5, where the errors of the integration make them a complex pair, which a spatial member can be
    vertical = np.linspace(0.3, 0.5, 12)
    half = np.where(np.abs(np.arange(12) - 5.5) < 2, 0.01j, 0.4 - vertical)
    for planar, kinds in ((True, []), (False, ["krein", "krein"])):
        branch = _branch(0.4 - half, vertical, planar=planar)
        branch["nu"][:, 0] = 0.4 + half
        assert [b["type"] for b in _found({"branch": branch}, {})["branch"]] == kinds


def test_a_branch_is_not_born_at_a_bifurcation_of_its_mirror_image():
    north = _branch(np.linspace(0.5, 1.5, 12), 3.0, z=1e-3, planar=False, turn=True)
    branches = {"north": north, "south": {**north, "state": north["state"] * [1, 1, -1, 1, 1, -1]}}
    found = _found(branches, {"south": "north"})
    assert [(b["type"], b["into"]) for b in found["north"] + found["south"]] == [("fold", []), ("fold", [])]


def test_a_bifurcation_is_placed_among_the_kept_members_of_its_piece():
    keep = np.array([0, 10, 20, 30])
    places = {0.0: "tangent", 5.0: "doubling", 12.5: "tripling", 17.25: "quadrupling", 30.0: "doubling"}
    found = [{"at": at, "type": kind, "into": ["a/b"]} for at, kind in places.items()]
    assert [b["at"] for b in build.on_kept(found, keep, [])] == [0.0, 0.5, 1.25, 1.725, 3.0]
    assert [(b["type"], b["into"]) for b in build.on_kept(found, keep, [])] == [(kind, ["a/b"]) for kind in places.values()]
    # members 0 to 14 are one piece and members 15 to 30 another. a place is moved to the nearest kept member of its piece
    assert [b["at"] for b in build.on_kept(found, keep, [15])] == [0.0, 0.5, 1.0, 2.0, 3.0]
    # the piece of members 12 to 18 does not have a kept member, and its bifurcations are left out
    assert [b["at"] for b in build.on_kept(found, keep, [12, 19])] == [0.0, 0.5, 3.0]
    assert [b["at"] for b in build.on_kept(found, np.arange(31), [15])] == [b["at"] for b in found]


def test_bifurcations_of_one_type_within_two_kept_members_are_all_kept():
    # the in-plane and the out-of-plane index of a planar family can cross -1/2 between the same two members
    found = [{"at": at, "type": "tripling", "into": []} for at in (12.0, 12.0, 18.0, 27.0)]
    assert [b["at"] for b in build.on_kept(found, np.arange(0, 101, 10), [])] == [1.2, 1.2, 1.8, 2.7]


def test_the_page_takes_its_bifurcations_from_the_input(tmp_path, monkeypatch, sample_input):
    source = Container.read(sample_input)
    made_up = {"at": 20.5, "type": "quadrupling", "into": ["earth-moon/lyapunov/L1"]}
    for entry in source.meta["catalog"]["branches"]:
        entry["bifurcations"] = [made_up] if entry["key"].startswith("earth-moon/vertical") else []
    monkeypatch.setattr(build, "read_input", lambda _path: source)
    build.build(sample_input, tmp_path, members=5, runtime="")
    branches = {b["key"]: b for b in Container.read(tmp_path / "periodic-orbit-catalog.tyd").meta["catalog"]["branches"]}
    keep = build.kept(source, "earth-moon/vertical/L4", 5, "arc")
    at = float(np.interp(20.5, keep, np.arange(len(keep))))
    assert at != 20.5
    # a mirrored branch is thinned as its partner is
    for key in ("earth-moon/vertical/L4", "earth-moon/vertical/L5"):
        assert branches[key]["bifurcations"] == [{**made_up, "at": pytest.approx(at, abs=1e-3)}]
    assert branches["earth-moon/lyapunov/L1"]["bifurcations"] == []


def test_the_sample_lyapunov_l1_family_bifurcates_into_both_halo_l1_branches(tmp_path, sample_input):
    build.build(sample_input, tmp_path, runtime="")
    source, data = Container.read(sample_input), Container.read(tmp_path / "periodic-orbit-catalog.tyd")
    branches = {b["key"]: b for b in data.meta["catalog"]["branches"]}
    # every member of the sample is kept, hence every bifurcation stays at its place
    packed = {b["key"]: b["bifurcations"] for b in source.meta["catalog"]["branches"]}
    assert packed == {key: b["bifurcations"] for key, b in branches.items()}
    lyapunov = branches["earth-moon/lyapunov/L1"]["bifurcations"]
    halo = [b for b in lyapunov if b["into"]]
    assert len(halo) == 1
    assert halo[0]["type"] == "tangent"
    assert halo[0]["into"] == ["earth-moon/halo/L1/N", "earth-moon/halo/L1/S"]
    jacobi = np.interp(halo[0]["at"], np.arange(41), source.array("earth-moon/lyapunov/L1/jacobi"))
    assert abs(jacobi - 3.174) < 2e-3
    for b in branches.values():
        for bifurcation in b["bifurcations"]:
            assert set(bifurcation) == {"at", "type", "into"}
            assert 0 <= bifurcation["at"] <= b["count"] - 1
            assert bifurcation["type"] in {"tangent", "fold", "doubling", "tripling", "quadrupling", "krein", "hyperbolic"}
            assert all(key in branches and key != b["key"] for key in bifurcation["into"])
            assert bifurcation["type"] != "fold" or not bifurcation["into"]
    assert "earth-moon/lyapunov/L1" in next(b for b in branches["earth-moon/halo/L1/N"]["bifurcations"] if b["into"])["into"]
