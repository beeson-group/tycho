"""The periodic-orbit catalog example: the order along a family, the duplicates, the mirror images, the added members, the thinning,
and the page built from the sample of JPL's answers in ``examples/periodic-orbit-catalog/sample``."""

from __future__ import annotations

import importlib.util
import io
import json
import shutil
import urllib.error
from email.message import Message
from pathlib import Path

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


def test_both_thinning_rules_keep_the_two_ends_and_at_most_about_the_cap():
    s = np.linspace(0.0, 1.0, 5000) ** 3
    points = np.column_stack([s, np.zeros_like(s)])
    by_arc = build.thin_by_arc(points, 100)
    by_count = build.thin_by_count(len(s), 100)
    for keep in (by_arc, by_count):
        assert keep[0] == 0
        assert keep[-1] == len(s) - 1
        assert np.all(np.diff(keep) > 0)
        assert len(keep) <= 101
    # equal steps of arc length are nearly equal where the members are dense, and every k-th member is not
    arc_steps = np.diff(s[by_arc])
    assert arc_steps.max() < 3 * np.median(arc_steps)
    assert np.unique(np.diff(by_count)[:-1]).size == 1
    assert build.thin_by_arc(points[:50], 100).tolist() == list(range(50))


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
    ):
        with pytest.raises(SystemExit):
            build.module(bad_catalog, bad_page)


def test_the_sample_page_is_built_from_the_sample_answers(tmp_path):
    runtime = None if (ROOT / "src" / "pytycho" / "_static" / "tycho.js").is_file() else ""
    page = build.build_sample(tmp_path, runtime=runtime)
    html = page.read_text(encoding="utf-8")
    assert '<script type="application/octet-stream" id="catalog-data" data-encoding="base64">' in html
    assert html.count('<script type="module">') == 1
    assert "<title>Periodic-orbit catalog</title>" in html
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


@pytest.mark.skipif(not INPUT.is_file(), reason="needs periodic-orbit-catalog-input.tyd, attached to each GitHub Release")
def test_the_whole_catalog_is_thinned_to_about_the_cap_per_branch(tmp_path):
    build.build(INPUT, tmp_path, runtime="")
    data = Container.read(tmp_path / "periodic-orbit-catalog.tyd")
    branches = data.meta["catalog"]["branches"]
    assert len({b["system"] for b in branches}) == 7
    for branch in branches:
        if not branch["mirror_of"]:
            assert branch["count"] == len(data.array(f"{branch['key']}/period")) <= build.MEMBERS + 1


def test_a_request_that_the_api_refuses_as_bad_stops_the_download_and_is_not_kept(tmp_path, monkeypatch):
    asked = []

    def refuse(request, **_):
        asked.append(request.full_url)
        raise urllib.error.HTTPError(request.full_url, 400, "Bad Request", Message(), io.BytesIO(b'{"message": "invalid query"}'))

    monkeypatch.setattr(fetch.urllib.request, "urlopen", refuse)
    monkeypatch.setattr(fetch.time, "sleep", lambda _seconds: None)
    assert fetch.main(["--cache", str(tmp_path), "--system", "earth-moon"]) == 1
    assert len(asked) == 1
    assert list(tmp_path.iterdir()) == []
