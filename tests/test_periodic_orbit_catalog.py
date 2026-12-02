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


def _conjugated(blocks: list[np.ndarray]) -> np.ndarray:
    """A 6 by 6 matrix with the eigenvalues of the diagonal blocks, conjugated by a fixed invertible matrix."""
    m = np.zeros((6, 6))
    at = 0
    for block in blocks:
        m[at : at + len(block), at : at + len(block)] = block
        at += len(block)
    p = np.eye(6) + 0.3 * np.random.default_rng(1).standard_normal((6, 6))
    return p @ m @ np.linalg.inv(p)


def test_the_stability_indices_are_the_two_nontrivial_pairs_of_a_monodromy_matrix():
    trivial = np.array([[1.0, 0.7], [0.0, 1.0]])
    saddle_and_center = _conjugated([trivial, np.diag([40.0, 1 / 40]), _rotation(2.0)])
    quadruplet = np.zeros((4, 4))
    quadruplet[:2, :2], quadruplet[2:, 2:] = 3.0 * _rotation(0.4), _rotation(0.4) / 3.0
    complex_pair = _conjugated([trivial, quadruplet])
    nu = bifurcations.stability_indices(np.stack([saddle_and_center, complex_pair]))
    assert np.allclose(sorted(nu[0].real), [np.cos(2.0), (40 + 1 / 40) / 2], rtol=1e-10)
    assert np.allclose(nu[0].imag, 0)
    lam = 3.0 * np.exp(0.4j)
    assert np.allclose(sorted(nu[1], key=lambda v: v.imag), sorted([(lam + 1 / lam) / 2, np.conj(lam + 1 / lam) / 2], key=lambda v: v.imag))


def test_the_largest_stability_index_of_the_sample_lyapunov_members_is_jpls():
    rows = pack.rows_of(json.loads((SAMPLE / "earth-moon_lyapunov_L1.json").read_text())["data"])[::8]
    mu = float(json.loads((SAMPLE / "earth-moon_lyapunov_L1.json").read_text())["system"]["mass_ratio"])
    nu = bifurcations.stability_indices(bifurcations.monodromy(rows[:, :6], rows[:, 7], mu))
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
    noise = 1e-10 * np.random.default_rng(2).standard_normal(200)
    nu = np.column_stack([1.0 + noise, np.linspace(0.2, 0.4, 200)]).astype(complex)
    assert (np.diff(np.sign(noise)) != 0).sum() > 50
    assert bifurcations.crossings(nu, jacobi=np.linspace(3.0, 3.1, 200), pieces=[]) == []


def test_a_slow_crossing_is_found_once_in_the_noise():
    slow = 1.0 + 3e-10 * (np.arange(200) - 120.4) + 1e-9 * np.random.default_rng(5).standard_normal(200)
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
    # the two indices can meet, and become a complex pair, only on one side of the critical value
    nu = np.array([[0.7, 1.3], [0.8, 1.2], [1.05 + 0.1j, 1.05 - 0.1j], [1.1 + 0.2j, 1.1 - 0.2j]])
    found = bifurcations.crossings(nu, jacobi=np.arange(4.0), pieces=[])
    assert [kind for _, kind in found] == ["tangent"]
    assert 1 < found[0][0] < 2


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


def test_a_run_of_bifurcations_of_one_type_within_two_kept_members_is_one_bifurcation():
    keep = np.arange(0, 101, 10)
    places = {"tangent": (12.0, 18.0, 27.0, 41.0, 95.0), "doubling": (13.0, 55.0), "fold": (52.0,)}
    found = sorted(({"at": at, "type": kind, "into": []} for kind, ats in places.items() for at in ats), key=lambda b: b["at"])
    kept = [(b["at"], b["type"]) for b in build.on_kept(found, keep, [])]
    # the tangent bifurcations at 18 and 27 and the fold at 52 each follow a tangent one within two kept members
    assert kept == [(1.2, "tangent"), (1.3, "doubling"), (4.1, "tangent"), (5.5, "doubling"), (9.5, "tangent")]
    assert len(build.on_kept(found, np.arange(101), [])) == len(found)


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
            assert bifurcation["type"] in {"tangent", "fold", "doubling", "tripling", "quadrupling"}
            assert all(key in branches and key != b["key"] for key in bifurcation["into"])
            assert bifurcation["type"] != "fold" or not bifurcation["into"]
    assert "earth-moon/lyapunov/L1" in next(b for b in branches["earth-moon/halo/L1/N"]["bifurcations"] if b["into"])["into"]
