from __future__ import annotations

import contextlib
import copy
import email.message
import functools
import hashlib
import importlib.util
import io
import json
import time
import urllib.error
import urllib.request
from pathlib import Path

import numpy as np
import pytest

import pytycho as ty
from pytycho import cr3bp
from pytycho.catalog import _mirrored

ROOT = Path(__file__).resolve().parents[1]
CATALOG = ROOT / "observer" / "catalog"
SHARED = ROOT / "spec" / "catalog"
CASES = json.loads((SHARED / "cases.json").read_text(encoding="utf-8"))
FIXTURE = SHARED / CASES["catalog"]
FIXTURE_DRAWN = 30
PYTYCHO_THAT_PACKED_THE_FIXTURE = "0.5.0"


def _load(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


builder = _load("observer_catalog_build", ROOT / "observer" / "catalog" / "build.py")
corrector = _load("observer_catalog_correct", ROOT / "observer" / "catalog" / "correct.py")
pack = _load("observer_catalog_pack_for_the_catalog", CATALOG / "pack.py")


def _files(root: Path) -> dict[str, bytes]:
    return {p.relative_to(root).as_posix(): p.read_bytes() for p in sorted(root.rglob("*")) if p.is_file()}


@pytest.fixture(scope="module")
def sample_input(tmp_path_factory) -> Path:
    path = tmp_path_factory.mktemp("input") / "sample-input.tyd"
    with contextlib.redirect_stdout(io.StringIO()), pytest.MonkeyPatch.context() as patch:
        patch.setattr(ty, "__version__", PYTYCHO_THAT_PACKED_THE_FIXTURE)
        pack.pack(CATALOG / "sample", None, path)
    return path


@pytest.fixture(scope="module")
def no_exclusions(tmp_path_factory) -> Path:
    path = tmp_path_factory.mktemp("excluded") / "excluded.json"
    path.write_text('{"2026.12": []}\n', encoding="utf-8")
    return path


@pytest.fixture(scope="module")
def no_corrections(tmp_path_factory) -> Path:
    path = tmp_path_factory.mktemp("corrected") / "corrected.json"
    path.write_text('{"2026.12": []}\n', encoding="utf-8")
    return path


@pytest.fixture(scope="module")
def catalog(tmp_path_factory, sample_input, no_exclusions, no_corrections) -> Path:
    root = tmp_path_factory.mktemp("catalog") / "catalog"
    builder.build(root, sample_input, excluded=no_exclusions, corrected=no_corrections, releases=None, drawn=FIXTURE_DRAWN)
    return root


def _manifest(root: Path) -> dict:
    return json.loads((root / "2026.12" / "manifest.json").read_text(encoding="utf-8"))


def _branch(manifest: dict, path: str) -> dict:
    return next(b for b in manifest["branches"] if b["path"] == path)


def test_every_file_of_the_release_is_pinned_by_the_manifest_or_by_its_name(catalog):
    releases = json.loads((catalog / "releases.json").read_text(encoding="utf-8"))
    assert releases == {
        "format": "tycho-releases",
        "version": "1.0",
        "releases": [{"release": "2026.12", "manifest": releases["releases"][0]["manifest"], "doi": None}],
    }
    manifest_bytes = (catalog / "2026.12" / "manifest.json").read_bytes()
    assert hashlib.sha256(manifest_bytes).hexdigest() == releases["releases"][0]["manifest"]
    manifest = _manifest(catalog)
    locator = sorted((catalog / "2026.12" / "locator").iterdir())
    assert len(locator) == 1024
    assert hashlib.sha256(b"".join(p.read_bytes() for p in locator)).hexdigest() == manifest["locator"]
    objects = sorted((catalog / "object").iterdir())
    assert hashlib.sha256(b"".join(p.read_bytes() for p in objects)).hexdigest() == manifest["objects"]
    expected = {s["identifier"] for s in manifest["systems"]} | {b["identifier"] for b in manifest["branches"]}
    assert {p.stem for p in objects} == expected
    for blob in (catalog / "blob").iterdir():
        assert hashlib.sha256(blob.read_bytes()).hexdigest() == blob.stem
    named = {b["blob"] for b in manifest["branches"]} | {b["drawn"]["blob"] for b in manifest["branches"]}
    assert named == {p.stem for p in (catalog / "blob").iterdir()}
    for path in (catalog / "map").iterdir():
        assert hashlib.sha256(path.read_bytes()).hexdigest() == path.stem
    assert {p.stem for p in (catalog / "map").iterdir()} == {b["texture"] for b in manifest["bodies"].values()}


def test_the_manifest_gives_the_systems_the_branches_and_the_mirrors(catalog, sample_input):
    manifest = _manifest(catalog)
    assert manifest["format"] == "tycho-catalog"
    assert manifest["release"] == "2026.12"
    assert manifest["input"] == hashlib.sha256(sample_input.read_bytes()).hexdigest()
    assert manifest["sources"] == ["JPL", "pydylan"]
    assert manifest["excluded"] == []
    assert manifest["corrected"] == []
    (system,) = manifest["systems"]
    assert system["name"] == "earth-moon"
    assert system["mass_ratio"] == 0.01215058560962404
    assert system["identifier"] == "crwfj8z31617c89kf0nbg8x2m2a0fstj"
    assert [b["path"] for b in manifest["branches"]] == [
        "earth-moon/lyapunov/L1",
        "earth-moon/halo/L1/N",
        "earth-moon/halo/L1/S",
        "earth-moon/vertical/L4",
        "earth-moon/vertical/L5",
    ]
    north, south = _branch(manifest, "earth-moon/halo/L1/N"), _branch(manifest, "earth-moon/halo/L1/S")
    assert south["mirror"] == {"of": "earth-moon/halo/L1/N", "negate": [2, 5]}
    assert south["blob"] == north["blob"]
    assert south["identifier"] != north["identifier"]
    assert _branch(manifest, "earth-moon/vertical/L5")["mirror"] == {"of": "earth-moon/vertical/L4", "negate": [1, 3, 5]}
    assert "mirror" not in north
    assert north["count"] == 41


def test_the_family_object_resolves_against_the_blob_of_its_branch(catalog):
    manifest = _manifest(catalog)
    north = _branch(manifest, "earth-moon/halo/L1/N")
    (family,) = ty.read(catalog / "object" / f"{north['identifier']}.tyo")
    assert ty.identifier(family) == north["identifier"]
    blob = ty.Container.read(catalog / "blob" / f"{north['blob']}.tyd")
    state = ty.resolve_array(family["recipe"]["state"], blob)
    period = ty.resolve_array(family["recipe"]["period"], blob)
    assert state.shape == (41, 6)
    assert [float(period.min()), float(period.max())] == north["period"]
    assert ty.resolve_array(family["parameters"]["jacobi"], blob).shape == (41,)
    assert family["source"] == {"name": "JPL"}
    assert family["system"]["primary"] == "Earth"
    assert blob.meta["columns"]["state"] == family["recipe"]["state"]["sha256"]


def test_query_returns_valid_periodic_orbits_of_one_branch(catalog):
    orbits = ty.query("earth-moon", "halo", 1, "N", catalog=str(catalog))
    assert len(orbits) == 41
    for orbit in orbits:
        ty.validate_object(orbit)
        assert orbit["kind"] == "periodic-orbit"
        assert orbit["recipe"]["mass_ratio"] == 0.01215058560962404
        assert set(orbit["parameters"]) == {"jacobi", "stability"}
        assert orbit["source"] == {"name": "JPL"}
        assert orbit["system"]["secondary"] == "Moon"


def test_query_bounds_are_inclusive(catalog):
    orbits = ty.query("earth-moon", "halo", 1, "N", catalog=catalog)
    periods = sorted(o["recipe"]["period"] for o in orbits)
    low, high = periods[3], periods[10]
    kept = ty.query("earth-moon", "halo", 1, "N", periodmin=low, periodmax=high, catalog=catalog)
    assert sorted(o["recipe"]["period"] for o in kept) == periods[3:11]
    jacobi = sorted(o["parameters"]["jacobi"] for o in orbits)
    assert len(ty.query("earth-moon", "halo", 1, "N", jacobimin=jacobi[-1], catalog=catalog)) == 1
    stability = sorted(o["parameters"]["stability"] for o in orbits)
    assert len(ty.query("earth-moon", "halo", 1, "N", stabmax=stability[0], catalog=catalog)) == 1
    assert ty.query("earth-moon", "halo", 1, "N", periodmin=periods[-1] + 1, catalog=catalog) == []


def test_query_without_a_branch_matches_every_branch_of_the_family(catalog):
    both = ty.query("earth-moon", "halo", "1", catalog=catalog)
    assert len(both) == 82
    assert len(ty.query("earth-moon", "vertical", catalog=catalog)) == 82
    with pytest.raises(LookupError, match="earth-moon/halo/L2"):
        ty.query("earth-moon", "halo", 2, catalog=catalog)


def test_members_of_a_mirrored_branch_are_computed_from_their_partner(catalog):
    north = ty.query("earth-moon", "halo", 1, "N", catalog=catalog)
    south = ty.query("earth-moon", "halo", 1, "S", catalog=catalog)
    for n, s in zip(north, south, strict=True):
        assert s["recipe"]["state"] == [v * m for v, m in zip(n["recipe"]["state"], [1, 1, -1, 1, 1, -1], strict=True)]
        assert s["recipe"]["period"] == n["recipe"]["period"]
        assert s["parameters"] == n["parameters"]
        assert ty.identifier(s) != ty.identifier(n)
    l4 = ty.query("earth-moon", "vertical", 4, catalog=catalog)
    l5 = ty.query("earth-moon", "vertical", 5, catalog=catalog)
    assert l5[7]["recipe"]["state"] == [v * m for v, m in zip(l4[7]["recipe"]["state"], [1, -1, 1, -1, 1, -1], strict=True)]


def test_get_finds_a_member_by_its_bare_identifier_through_the_locator(catalog):
    for family, libr, branch in (("halo", 1, "S"), ("vertical", 5, None), ("lyapunov", 1, None)):
        orbits = ty.query("earth-moon", family, libr, branch, catalog=catalog)
        for orbit in (orbits[0], orbits[17], orbits[-1]):
            assert ty.get(ty.identifier(orbit), catalog=catalog) == orbit


def test_get_takes_an_address_a_name_and_a_link(catalog):
    manifest = _manifest(catalog)
    north = _branch(manifest, "earth-moon/halo/L1/N")
    orbit = ty.query("earth-moon", "halo", 1, "N", catalog=catalog)[5]
    digest = ty.identifier(orbit)
    assert ty.get(f"{digest}@2026.12/earth-moon/halo/L1/N", catalog=catalog) == orbit
    assert ty.get(f"{digest}@2026.12", catalog=catalog) == orbit
    assert ty.get(f"https://tycho.observer/o/#{digest}@2026.12/earth-moon/halo/L1/N", catalog=catalog) == orbit
    assert ty.get(digest, release="2026.12", catalog=catalog) == orbit
    family = ty.get("earth-moon/halo/L1/N", catalog=catalog)
    assert family["kind"] == "family"
    assert ty.identifier(family) == north["identifier"]
    assert ty.get(north["identifier"], catalog=catalog) == family
    assert ty.get("earth-moon/halo/L1/N@2026.12", catalog=catalog) == family
    system = ty.get("earth-moon", catalog=catalog)
    assert system["kind"] == "system"
    assert ty.get("crwfj8z31617c89kf0nbg8x2m2a0fstj", catalog=catalog) == system


def test_get_refuses_what_the_release_does_not_have(catalog):
    with pytest.raises(LookupError):
        ty.get("0" * 32, catalog=catalog)
    with pytest.raises(LookupError):
        ty.get("earth-moon/halo/L9/N", catalog=catalog)
    with pytest.raises(LookupError):
        ty.get("0" * 32, release="2027.01", catalog=catalog)
    with pytest.raises(ValueError, match="release"):
        ty.get("0" * 32 + "@2026.12", release="2027.01", catalog=catalog)


def test_a_file_whose_sha256_differs_from_its_pin_is_refused(tmp_path, catalog):
    copy = tmp_path / "catalog"
    for name, data in _files(catalog).items():
        (copy / name).parent.mkdir(parents=True, exist_ok=True)
        (copy / name).write_bytes(data)
    manifest = copy / "2026.12" / "manifest.json"
    manifest.write_bytes(manifest.read_bytes().replace(b'"2026.12"', b'"2026.13"', 1))
    with pytest.raises(ValueError, match="SHA-256"):
        ty.query("earth-moon", "halo", 1, "N", catalog=copy)


def test_excluded_members_are_left_out_and_listed_in_the_manifest(tmp_path, catalog, sample_input, no_corrections):
    excluded = tmp_path / "excluded.json"
    reason = "It does not close with the mass ratio of JPL."
    excluded.write_text(json.dumps({"2026.12": [{"path": "earth-moon/halo/L1/N", "row": 3, "reason": reason}]}), encoding="utf-8")
    root = tmp_path / "catalog"
    builder.build(root, sample_input, excluded=excluded, corrected=no_corrections, releases=None)
    manifest = _manifest(root)
    assert manifest["excluded"] == [{"path": "earth-moon/halo/L1/N", "row": 3, "reason": reason}]
    assert _branch(manifest, "earth-moon/halo/L1/N")["count"] == 40
    assert _branch(manifest, "earth-moon/halo/L1/S")["count"] == 40
    before = ty.query("earth-moon", "halo", 1, None, catalog=catalog)
    after = ty.query("earth-moon", "halo", 1, None, catalog=root)
    assert after == before[:3] + before[4:44] + before[45:]
    with pytest.raises(LookupError):
        ty.get(ty.identifier(before[3]), catalog=root)
    assert ty.get(ty.identifier(before[4]), catalog=root) == before[4]


@pytest.mark.parametrize(
    ("entry", "message"),
    [
        ({"path": "earth-moon/halo/L1/S", "row": 0, "reason": "x"}, "mirrored"),
        ({"path": "earth-moon/halo/L1/N", "row": 41, "reason": "x"}, "row"),
        ({"path": "earth-moon/halo/L7/N", "row": 0, "reason": "x"}, "branch"),
        ({"path": "earth-moon/halo/L1/N", "row": 0, "reason": ""}, "reason"),
    ],
)
def test_an_exclusion_that_does_not_name_a_stored_member_is_refused(tmp_path, sample_input, no_corrections, entry, message):
    excluded = tmp_path / "excluded.json"
    excluded.write_text(json.dumps({"2026.12": [entry]}), encoding="utf-8")
    with pytest.raises(SystemExit, match=message):
        builder.build(tmp_path / "catalog", sample_input, excluded=excluded, corrected=no_corrections, releases=None)


CORRECTION = {
    "path": "earth-moon/halo/L1/N",
    "row": 3,
    "state": [0.8233851820, 0.0, 0.0224, 0.0, 0.1343, 0.0],
    "period": 2.7430007981,
    "jacobi": 3.1743,
    "stability": 606.1,
}


def test_corrected_members_take_the_place_of_their_rows_and_are_listed_in_the_manifest(tmp_path, catalog, sample_input, no_exclusions):
    corrected = tmp_path / "corrected.json"
    corrected.write_text(json.dumps({"2026.12": [CORRECTION]}), encoding="utf-8")
    root = tmp_path / "catalog"
    builder.build(root, sample_input, excluded=no_exclusions, corrected=corrected, releases=None)
    before = ty.query("earth-moon", "halo", 1, None, catalog=catalog)
    after = ty.query("earth-moon", "halo", 1, None, catalog=root)
    assert after[:3] + after[4:44] + after[45:] == before[:3] + before[4:44] + before[45:]
    north, south = after[3], after[44]
    assert north["recipe"]["state"] == CORRECTION["state"]
    assert north["recipe"]["period"] == CORRECTION["period"]
    assert north["parameters"] == {"jacobi": CORRECTION["jacobi"], "stability": CORRECTION["stability"]}
    assert north["source"] == before[3]["source"]
    assert south["recipe"]["state"] == [0.8233851820, 0.0, -0.0224, 0.0, 0.1343, -0.0]
    assert ty.get(ty.identifier(north), catalog=root) == north
    with pytest.raises(LookupError):
        ty.get(ty.identifier(before[3]), catalog=root)
    was = before[3]["recipe"]["state"]
    moved = sum((a - b) ** 2 for a, b in zip(CORRECTION["state"], was, strict=True)) ** 0.5
    (listed,) = _manifest(root)["corrected"]
    assert listed == {"path": "earth-moon/halo/L1/N", "row": 3, "moved": pytest.approx(moved, rel=1e-12)}
    assert _branch(_manifest(root), "earth-moon/halo/L1/N")["count"] == 41


@pytest.mark.parametrize(
    ("change", "message"),
    [
        ({"path": "earth-moon/halo/L1/S"}, "mirrored"),
        ({"row": 41}, "row"),
        ({"path": "earth-moon/halo/L7/N"}, "branch"),
        ({"state": [0.8, 0.0, 0.02, 0.0, 0.13]}, "state"),
        ({"state": [0.8, 0.0, 0.02, 0.0, 0.13, "0"]}, "state"),
        ({"period": 0.0}, "period"),
        ({"stability": None}, "stability"),
        ({"reason": "x"}, "keys"),
    ],
)
def test_a_correction_that_does_not_give_a_stored_member_is_refused(tmp_path, sample_input, no_exclusions, change, message):
    corrected = tmp_path / "corrected.json"
    corrected.write_text(json.dumps({"2026.12": [{**CORRECTION, **change}]}), encoding="utf-8")
    with pytest.raises(SystemExit, match=message):
        builder.build(tmp_path / "catalog", sample_input, excluded=no_exclusions, corrected=corrected, releases=None)


def test_a_member_that_is_corrected_twice_or_also_excluded_is_refused(tmp_path, sample_input, no_exclusions):
    corrected = tmp_path / "corrected.json"
    corrected.write_text(json.dumps({"2026.12": [CORRECTION, CORRECTION]}), encoding="utf-8")
    with pytest.raises(SystemExit, match="twice"):
        builder.build(tmp_path / "twice", sample_input, excluded=no_exclusions, corrected=corrected, releases=None)
    corrected.write_text(json.dumps({"2026.12": [CORRECTION]}), encoding="utf-8")
    excluded = tmp_path / "excluded.json"
    excluded.write_text(json.dumps({"2026.12": [{"path": CORRECTION["path"], "row": CORRECTION["row"], "reason": "x"}]}), encoding="utf-8")
    with pytest.raises(SystemExit, match="excluded"):
        builder.build(tmp_path / "both", sample_input, excluded=excluded, corrected=corrected, releases=None)


def test_the_corrector_gives_the_periodic_orbit_nearest_to_a_member_that_does_not_close(catalog):
    orbit = ty.query("earth-moon", "halo", 1, "N", catalog=catalog)[20]
    mass_ratio = orbit["recipe"]["mass_ratio"]
    state = [x + 2e-7 * (i % 2 * 2 - 1) for i, x in enumerate(orbit["recipe"]["state"])]
    period = orbit["recipe"]["period"]
    assert cr3bp.is_candidate((state, period, mass_ratio))
    task = ("earth-moon/halo/L1/N", 20, mass_ratio, state, period, orbit["parameters"]["stability"], 1e-3, [])
    member = corrector.corrected_member(task)
    assert not cr3bp.is_candidate((member["state"], member["period"], mass_ratio))
    assert max(abs(a - b) for a, b in zip(member["state"], orbit["recipe"]["state"], strict=True)) < 1e-6
    assert member["jacobi"] == pytest.approx(cr3bp.jacobi(member["state"], mass_ratio), rel=1e-15)
    assert member["stability"] == pytest.approx(orbit["parameters"]["stability"], rel=1e-4)
    other = corrector.corrected_member((*task[:5], 2 * orbit["parameters"]["stability"], 1e-3, []))
    assert other == {"path": "earth-moon/halo/L1/N", "row": 20, "reason": corrector.OTHER_ORBIT}


def test_the_corrector_updates_the_stability_index_of_a_closed_member_without_moving_it(catalog):
    orbit = ty.query("earth-moon", "halo", 1, "N", catalog=catalog)[20]
    mass_ratio = orbit["recipe"]["mass_ratio"]
    state = orbit["recipe"]["state"]
    period = orbit["recipe"]["period"]
    assert not cr3bp.is_candidate((state, period, mass_ratio))
    task = ("earth-moon/halo/L1/N", 20, mass_ratio, state, period, 10 * orbit["parameters"]["stability"], 1e-3, [])
    member = corrector.corrected_member(task)
    assert member["state"] == state
    assert member["period"] == period
    assert member["stability"] == pytest.approx(orbit["parameters"]["stability"], rel=1e-4)


def test_the_corrector_leaves_out_a_member_whose_nearest_periodic_orbit_is_far_from_it_in_the_spacing_of_the_input(catalog):
    orbit = ty.query("earth-moon", "halo", 1, "N", catalog=catalog)[20]
    mass_ratio = orbit["recipe"]["mass_ratio"]
    state = [x + 2e-7 * (i % 2 * 2 - 1) for i, x in enumerate(orbit["recipe"]["state"])]
    task = ("earth-moon/halo/L1/N", 20, mass_ratio, state, orbit["recipe"]["period"], orbit["parameters"]["stability"])
    moved = sum((a - b) ** 2 for a, b in zip(corrector.corrected_member((*task, 1e-3, []))["state"], state, strict=True)) ** 0.5
    assert 1e-8 < moved < 1e-6
    assert "state" in corrector.corrected_member((*task, 1.01 * moved / corrector.SHIFT_LIMIT, []))
    assert corrector.corrected_member((*task, 0.99 * moved / corrector.SHIFT_LIMIT, [])) == {
        "path": "earth-moon/halo/L1/N",
        "row": 20,
        "reason": corrector.FAR,
    }


def test_the_corrector_tells_the_same_orbit_from_another_point_on_it_and_not_its_neighbor(catalog):
    orbits = ty.query("earth-moon", "halo", 1, "N", catalog=catalog)
    mass_ratio = orbits[20]["recipe"]["mass_ratio"]
    state, period = orbits[20]["recipe"]["state"], orbits[20]["recipe"]["period"]
    later = cr3bp.propagate(state, mass_ratio, 0.3 * period)[1][-1].tolist()
    assert corrector.same_orbit((mass_ratio, state, period, later, period))
    assert not corrector.same_orbit((mass_ratio, state, period, orbits[21]["recipe"]["state"], orbits[21]["recipe"]["period"]))


@pytest.mark.parametrize(("growth", "angle"), [(1.0, 0.7), (3.0, 0.0), (3.0, 0.7), (40.0, 2.5)])
def test_the_stability_index_of_the_corrector_is_the_one_of_the_largest_eigenvalue(growth, angle):
    turn = np.array([[np.cos(angle), -np.sin(angle)], [np.sin(angle), np.cos(angle)]])
    matrix = np.zeros((6, 6))
    matrix[:2, :2] = growth * turn
    matrix[2:4, 2:4] = turn / growth
    matrix[4:, 4:] = [[1.0, 0.25], [0.0, 1.0]]
    rotation, _ = np.linalg.qr(np.vander(np.arange(1.0, 7.0)))
    mixed = rotation.T @ matrix @ rotation
    assert corrector.stability_index(mixed) == pytest.approx((growth + 1 / growth) / 2, rel=1e-6)


def test_the_corrector_writes_the_corrected_and_the_excluded_members(tmp_path, sample_input):
    excluded = tmp_path / "excluded.json"
    corrected = tmp_path / "corrected.json"
    listed = [{"path": "earth-moon/vertical/L4", "row": 7, "reason": "x"}]
    excluded.write_text(json.dumps({"2026.11": listed, "2026.12": listed}), encoding="utf-8")
    assert corrector.correct(sample_input, "2026.12", excluded, corrected, processes=1) == {"corrected": 1, "excluded": 0}
    assert json.loads(excluded.read_text(encoding="utf-8")) == {"2026.11": listed, "2026.12": []}
    (member,) = json.loads(corrected.read_text(encoding="utf-8"))["2026.12"]
    assert set(member) == {"path", "row", *builder.CORRECTION}
    assert (member["path"], member["row"]) == ("earth-moon/vertical/L4", 7)
    root = tmp_path / "catalog"
    builder.build(root, sample_input, excluded=excluded, corrected=corrected, releases=None)
    assert [(e["path"], e["row"]) for e in _manifest(root)["corrected"]] == [("earth-moon/vertical/L4", 7)]


def test_the_corrector_leaves_out_two_members_that_are_the_same_orbit_and_checks_the_rest_again(tmp_path, sample_input, monkeypatch):
    excluded = tmp_path / "excluded.json"
    corrected = tmp_path / "corrected.json"
    rows = [6, 7, 8]
    excluded.write_text(
        json.dumps({"2026.12": [{"path": "earth-moon/vertical/L4", "row": r, "reason": "x"} for r in rows]}), encoding="utf-8"
    )
    states = ty.Container(sample_input.read_bytes()).array("earth-moon/vertical/L4/state")
    passes = []

    def same_orbit(task):
        _, state, _, other, _ = task
        near = [min(range(len(states)), key=lambda r: float(np.linalg.norm(states[r] - np.array(s)))) for s in (state, other)]
        passes.append(near)
        return sorted(near) == [7, 8]

    monkeypatch.setattr(corrector, "same_orbit", same_orbit)
    assert corrector.correct(sample_input, "2026.12", excluded, corrected, processes=1) == {"corrected": 1, "excluded": 2}
    assert [(e["row"], e["reason"]) for e in json.loads(excluded.read_text(encoding="utf-8"))["2026.12"]] == [
        (7, corrector.DUPLICATE),
        (8, corrector.DUPLICATE),
    ]
    assert [e["row"] for e in json.loads(corrected.read_text(encoding="utf-8"))["2026.12"]] == [6]
    assert passes == [[6, 5], [6, 7], [7, 6], [7, 8], [8, 7], [8, 9], [6, 5], [6, 9]]


def test_a_build_that_does_not_reproduce_the_pinned_manifest_fails(tmp_path, sample_input, no_exclusions, no_corrections):
    releases = tmp_path / "releases.json"
    releases.write_text(
        json.dumps({"format": "tycho-releases", "version": "1.0", "releases": [{"release": "2026.12", "manifest": "0" * 64, "doi": None}]})
    )
    with pytest.raises(SystemExit, match="does not reproduce"):
        builder.build(tmp_path / "catalog", sample_input, excluded=no_exclusions, corrected=no_corrections, releases=releases)


def test_the_shared_fixture_is_the_build_of_the_committed_sample(catalog):
    assert _files(FIXTURE) == _files(catalog)


def test_a_piece_of_a_branch_without_a_drawn_member_is_found():
    assert builder.undrawn_piece([4, 6], 10, np.array([0, 3, 9])) == 4
    assert builder.undrawn_piece([4, 6], 10, np.array([0, 4, 5])) == 6
    assert builder.undrawn_piece([4, 6], 10, np.array([0, 4, 7, 9])) is None
    assert builder.undrawn_piece([], 10, np.array([0, 9])) is None


def test_a_release_whose_drawn_members_leave_a_piece_out_is_refused(tmp_path, sample_input, no_exclusions, no_corrections, monkeypatch):
    released = builder.released
    monkeypatch.setattr(builder, "released", lambda entry, keep: {**released(entry, keep), "pieces": [5]})
    monkeypatch.setattr(builder, "drawn_rows", lambda *_: np.array([0, 1]))
    with pytest.raises(SystemExit, match=r"no displayed member is in the piece of .* that starts at member 5"):
        builder.build(tmp_path / "out", sample_input, excluded=no_exclusions, corrected=no_corrections, releases=None, drawn=2)


def _columns(root: Path, blob: str) -> dict[str, np.ndarray]:
    container = ty.Container((root / "blob" / f"{blob}.tyd").read_bytes())
    return {name: container.array(array) for name, array in container.meta["columns"].items()}


@pytest.mark.parametrize("case", CASES["drawn"], ids=lambda c: c["path"])
def test_the_drawn_blob_of_each_shared_case_holds_the_members_of_its_rows(case):
    branch = _branch(_manifest(FIXTURE), case["path"])
    every, drawn = _columns(FIXTURE, branch["blob"]), _columns(FIXTURE, branch["drawn"]["blob"])
    assert branch["drawn"]["count"] == len(case["rows"]) <= FIXTURE_DRAWN < branch["count"]
    np.testing.assert_array_equal(drawn.pop("row"), case["rows"])
    for name, column in every.items():
        np.testing.assert_array_equal(drawn[name], column[case["rows"]])


def test_the_drawn_members_are_at_equal_steps_of_arc_length_with_both_ends(catalog):
    for branch in _manifest(catalog)["branches"]:
        every = _columns(catalog, branch["blob"])
        rows = builder.thin_by_arc(pack.normalized(every["state"], every["period"]), FIXTURE_DRAWN)
        assert [rows[0], rows[-1]] == [0, branch["count"] - 1]
        drawn = _columns(catalog, branch["drawn"]["blob"])
        np.testing.assert_array_equal(drawn["state"], every["state"][rows])
        np.testing.assert_array_equal(drawn["row"], rows)
        assert drawn["row"].dtype == np.uint32


def test_a_branch_with_at_most_the_drawn_members_draws_every_member_from_its_own_blob(
    tmp_path, sample_input, no_exclusions, no_corrections
):
    builder.build(tmp_path, sample_input, excluded=no_exclusions, corrected=no_corrections, releases=None, drawn=41)
    branches = _manifest(tmp_path)["branches"]
    assert [b["drawn"] for b in branches] == [{"blob": b["blob"], "count": b["count"]} for b in branches]
    assert len(list((tmp_path / "blob").iterdir())) == len({b["blob"] for b in branches})


def _input_with(sample_input: Path, path: Path, change) -> Path:
    container = ty.Container(sample_input.read_bytes())
    meta = copy.deepcopy(container.meta)
    change({b["key"]: b for b in meta["catalog"]["branches"]})
    writer = ty.ContainerWriter(meta=meta, raw=True)
    for name in container.names:
        writer.add_array(name, container.array(name))
    path.write_bytes(writer.to_bytes())
    return path


def test_each_branch_has_the_pieces_the_ends_and_the_bifurcations_of_the_input_over_all_its_members(catalog, sample_input):
    packed = {b["key"]: b for b in ty.Container(sample_input.read_bytes()).meta["catalog"]["branches"]}
    branches = _manifest(catalog)["branches"]
    assert sum(len(b["bifurcations"]) for b in branches) > 0
    for branch in branches:
        assert {key: branch[key] for key in ("pieces", "ends", "bifurcations")} == {
            key: packed[branch["path"]][key] for key in ("pieces", "ends", "bifurcations")
        }


def test_a_mirrored_branch_has_the_facts_of_its_partner_with_the_mirror_images_of_the_branches_born_at_its_bifurcations(
    tmp_path, sample_input, no_exclusions, no_corrections
):
    end = {"reason": "returned to the family", "detail": "The last member passes 1435.6 km from the center of the Moon."}

    def change(branches):
        partner = branches["earth-moon/halo/L1/N"]
        partner["pieces"] = [20]
        partner["ends"] = [None, end]
        partner["bifurcations"].insert(0, {"at": 10.5, "type": "doubling", "into": ["earth-moon/halo/L1/N", "earth-moon/vertical/L4"]})
        branches["earth-moon/halo/L1/S"].update(pieces=[], ends=[None, None], bifurcations=[])

    source = _input_with(sample_input, tmp_path / "input.tyd", change)
    builder.build(tmp_path / "catalog", source, excluded=no_exclusions, corrected=no_corrections, releases=None, drawn=FIXTURE_DRAWN)
    manifest = _manifest(tmp_path / "catalog")
    partner, mirrored = _branch(manifest, "earth-moon/halo/L1/N"), _branch(manifest, "earth-moon/halo/L1/S")
    assert (mirrored["pieces"], mirrored["ends"]) == (partner["pieces"], partner["ends"]) == ([20], [None, end])
    assert mirrored["bifurcations"][0] == {"at": 10.5, "type": "doubling", "into": ["earth-moon/halo/L1/S", "earth-moon/vertical/L4"]}
    assert mirrored["bifurcations"][1:] == partner["bifurcations"][1:]


def test_the_rows_of_the_pieces_and_the_bifurcations_are_those_of_the_release_and_a_left_out_member_drops_its_bifurcation_and_its_end(
    tmp_path, sample_input, no_corrections
):
    ends = [
        {"reason": "corrector failed", "detail": "The first member."},
        {"reason": "returned to the family", "detail": "The last member."},
    ]
    found = [{"at": at, "type": "doubling", "into": []} for at in (5.25, 20.5, 25.0, 35.103)]

    def change(branches):
        branches["earth-moon/lyapunov/L1"].update(pieces=[10, 30, 32], ends=ends, bifurcations=found)

    source = _input_with(sample_input, tmp_path / "input.tyd", change)
    excluded = tmp_path / "excluded.json"
    rows = [0, 1, 20, 30, 31]
    entries = [{"path": "earth-moon/lyapunov/L1", "row": row, "reason": "The member does not close."} for row in rows]
    excluded.write_text(json.dumps({"2026.12": entries}), encoding="utf-8")
    builder.build(tmp_path / "catalog", source, excluded=excluded, corrected=no_corrections, releases=None, drawn=FIXTURE_DRAWN)
    branch = _branch(_manifest(tmp_path / "catalog"), "earth-moon/lyapunov/L1")
    assert branch["count"] == 41 - len(rows)
    piece_of_two_left_out_members_merges_with_the_piece_before_it = [8, 27]
    assert branch["pieces"] == piece_of_two_left_out_members_merges_with_the_piece_before_it
    assert branch["ends"] == [None, ends[1]]
    bifurcation_beside_left_out_row_20_is_dropped = [3.25, 22.0, 30.103]
    assert [b["at"] for b in branch["bifurcations"]] == bifurcation_beside_left_out_row_20_is_dropped


def _shipped_map(name: str) -> bytes:
    return (ROOT / "src" / "pytycho" / "_maps" / f"{name}.webp").read_bytes()


def test_the_maps_of_the_bodies_are_the_maps_that_pytycho_ships_each_named_by_its_sha256(catalog):
    earth, moon = (hashlib.sha256(_shipped_map(name)).hexdigest() for name in ("earth", "moon"))
    assert _manifest(catalog)["bodies"] == {
        "Earth": {"texture": earth, "portrait": {"longitude": -np.pi / 2, "latitude": 0.0}},
        "Moon": {"texture": moon},
    }
    assert (catalog / "map" / f"{moon}.webp").read_bytes() == _shipped_map("moon")


def test_saturn_has_the_map_of_its_rings_beside_its_own():
    bodies, maps = builder.bodies_and_maps(["Saturn"])
    rings = bodies["Saturn"]["rings"]
    assert maps[f"map/{rings['texture']}.webp"] == _shipped_map("saturn-rings")
    assert maps[f"map/{bodies['Saturn']['texture']}.webp"] == _shipped_map("saturn")
    assert 1 < rings["inner"] < rings["outer"]


def _release(case: dict) -> dict:
    return {"release": case["release"]} if "release" in case else {}


@pytest.mark.parametrize("case", CASES["get"], ids=lambda c: c["address"][-40:])
def test_get_returns_the_object_of_each_shared_case(case):
    found = ty.get(case["address"], catalog=FIXTURE, **_release(case))
    assert ty.identifier(found) == case["identifier"]
    assert found == case["object"]


@pytest.mark.parametrize("case", CASES["query"], ids=lambda c: json.dumps(c["parameters"]))
def test_query_returns_the_identifiers_of_each_shared_case_in_order(case):
    parameters = dict(case["parameters"])
    found = ty.query(parameters.pop("sys"), parameters.pop("family"), catalog=FIXTURE, **parameters, **_release(case))
    assert [ty.identifier(o) for o in found] == case["identifiers"]


def _copy(catalog: Path, root: Path) -> Path:
    for name, data in _files(catalog).items():
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_bytes(data)
    return root


def test_a_missing_locator_file_is_refused_under_catalog_fetch_and_not_as_an_unknown_identifier(tmp_path):
    root = _copy(FIXTURE, tmp_path / "catalog")
    (root / "2026.12" / "locator" / "00.bin").unlink()
    with pytest.raises(OSError, match=r"^catalog-fetch: .*locator/00\.bin"):
        ty.get("0" * 32, catalog=root)


def test_a_file_that_a_server_does_not_have_is_refused_under_catalog_fetch(monkeypatch):
    def not_found(url, **_options):
        raise urllib.error.HTTPError(url, 404, "Not Found", email.message.Message(), io.BytesIO())

    monkeypatch.setattr(urllib.request, "urlopen", not_found)
    with pytest.raises(OSError, match=r"^catalog-fetch: .*releases\.json"):
        ty.get("earth-moon", catalog="https://fixture.test/missing/")


def test_a_manifest_with_a_branch_whose_system_it_does_not_list_is_refused_under_catalog_file(tmp_path):
    root = _copy(FIXTURE, tmp_path / "catalog")
    path = root / "2026.12" / "manifest.json"
    manifest = json.loads(path.read_bytes())
    manifest["systems"] = [s for s in manifest["systems"] if s["name"] != "earth-moon"]
    path.write_text(json.dumps(manifest), encoding="utf-8")
    releases = json.loads((root / "releases.json").read_bytes())
    releases["releases"][-1]["manifest"] = hashlib.sha256(path.read_bytes()).hexdigest()
    (root / "releases.json").write_text(json.dumps(releases), encoding="utf-8")
    with pytest.raises(ValueError, match=r"^catalog-file: .*earth-moon"):
        ty.query("earth-moon", "halo", catalog=root)


@pytest.mark.parametrize("case", CASES["failures"], ids=lambda c: f"{c['rule']} {json.dumps(c.get('get') or c.get('query'))}")
def test_each_shared_failure_is_raised_under_its_rule(tmp_path, case):
    root = FIXTURE
    if "corrupt" in case:
        root = tmp_path / "catalog"
        for name, data in _files(FIXTURE).items():
            (root / name).parent.mkdir(parents=True, exist_ok=True)
            (root / name).write_bytes(data)
        corrupt = root / case["corrupt"]
        data = corrupt.read_bytes()
        corrupt.write_bytes(data[:-1] + bytes([data[-1] ^ 1]))
    parameters = dict(case.get("query", {}))
    if "get" in case:
        run = functools.partial(ty.get, case["get"], catalog=root, **_release(case))
    else:
        run = functools.partial(ty.query, parameters.pop("sys"), parameters.pop("family"), catalog=root, **parameters, **_release(case))
    with pytest.raises((LookupError, ValueError), match=f"^{case['rule']}: "):
        run()


@pytest.fixture(scope="module")
def full_release(tmp_path_factory) -> tuple[Path, dict, float]:
    started = time.perf_counter()
    root = tmp_path_factory.mktemp("full") / "catalog"
    summary = builder.build(root)
    return root, summary, time.perf_counter() - started


@pytest.mark.skipif(
    not builder.INPUT.is_file(), reason=f"{builder.INPUT} is missing. Download it with `uv run python observer/build.py --fetch`"
)
def test_the_full_release_reproduces_its_pinned_manifest(full_release):
    root, summary, elapsed = full_release
    manifest = _manifest(root)
    excluded = len(json.loads(builder.EXCLUDED.read_text(encoding="utf-8"))["2026.12"])
    assert len(manifest["systems"]) == 7
    assert len(manifest["branches"]) == 270
    assert sum("mirror" in b for b in manifest["branches"]) == 61
    stored_branches = [b for b in manifest["branches"] if "mirror" not in b]
    thinned_branches = [b for b in stored_branches if b["count"] > builder.DRAWN]
    assert (len(stored_branches), len(thinned_branches)) == (209, 153)
    assert len(list((root / "blob").iterdir())) == len(stored_branches) + len(thinned_branches)
    assert sorted(manifest["bodies"]) == sorted(builder.NAIF)
    one_map_for_each_body_and_for_the_rings_of_saturn = len(builder.NAIF) + 1
    assert len(list((root / "map").iterdir())) == one_map_for_each_body_and_for_the_rings_of_saturn
    packed = {b["key"]: b for b in ty.Container(builder.INPUT.read_bytes()).meta["catalog"]["branches"]}
    two_bifurcations_at_left_out_members_of_sun_earth_axial_l4_and_their_mirror_images = 4
    assert sum(len(b["bifurcations"]) for b in manifest["branches"]) == (
        sum(len(b["bifurcations"]) for b in packed.values())
        - two_bifurcations_at_left_out_members_of_sun_earth_axial_l4_and_their_mirror_images
    )
    last_piece_of_saturn_enceladus_longp_l4_is_left_out = []
    assert packed["saturn-enceladus/longp/L4"]["pieces"] == [240]
    assert _branch(manifest, "saturn-enceladus/longp/L4")["pieces"] == last_piece_of_saturn_enceladus_longp_l4_is_left_out
    assert sum(b["drawn"]["count"] for b in manifest["branches"]) == 240047
    assert len(list((root / "object").iterdir())) == 7 + 270
    stored = sum(b["count"] for b in stored_branches)
    assert stored == 685922 - excluded
    corrected = json.loads(builder.CORRECTED.read_text(encoding="utf-8"))["2026.12"]
    assert [(e["path"], e["row"]) for e in manifest["corrected"]] == [(e["path"], e["row"]) for e in corrected]
    assert (excluded, len(corrected)) == (470, 2880)
    mass_ratio = {s["name"]: s["mass_ratio"] for s in manifest["systems"]}
    one_member_of_each_branch = {e["path"]: e for e in corrected}.values()
    for member in one_member_of_each_branch:
        assert not cr3bp.is_candidate((member["state"], member["period"], mass_ratio[member["path"].split("/")[0]]))
    total = sum(b["count"] for b in manifest["branches"])
    assert sum(p.stat().st_size for p in (root / "2026.12" / "locator").iterdir()) == 9 * total
    assert (root / "releases.json").read_bytes() == builder.RELEASES.read_bytes()
    earth_moon = next(s for s in manifest["systems"] if s["name"] == "earth-moon")
    assert earth_moon["identifier"] == "crwfj8z31617c89kf0nbg8x2m2a0fstj"
    orbits = ty.query("earth-moon", "halo", 1, "S", catalog=root)
    assert ty.get(ty.identifier(orbits[1234]), catalog=root) == orbits[1234]
    print(f"built release 2026.12 in {elapsed:.1f} s, {summary['bytes']:,} bytes in {summary['files']} files")


@pytest.mark.skipif(
    not builder.INPUT.is_file(), reason=f"{builder.INPUT} is missing. Download it with `uv run python observer/build.py --fetch`"
)
def test_a_member_whose_mirrored_member_is_a_candidate_is_left_out_when_the_corrector_does_not_close_both():
    container = ty.Container(builder.INPUT.read_bytes())
    mass_ratio = next(s["mass_ratio"] for s in container.meta["catalog"]["systems"] if s["id"] == "mars-phobos")
    path, row = "mars-phobos/short/L4", 2
    state = container.array(f"{path}/state")[row]
    period = float(container.array(f"{path}/period")[row])
    negate = builder.NEGATE["y"]
    assert not cr3bp.is_candidate((state, period, mass_ratio))
    assert cr3bp.is_candidate((_mirrored(state[None], negate)[0], period, mass_ratio))
    assert corrector.is_candidate(state, period, mass_ratio, [negate])
    excluded = {(e["path"], e["row"]): e for e in json.loads(builder.EXCLUDED.read_text(encoding="utf-8"))["2026.12"]}
    stability = float(container.array(f"{path}/stability")[row])
    task = (path, row, mass_ratio, state.tolist(), period, stability, 1.0, [negate])
    assert (
        corrector.corrected_member(task)
        == excluded[(path, row)]
        == {"path": path, "row": row, "reason": corrector.NOT_CLOSED.replace(corrector.CANDIDATE, corrector.MIRROR)}
    )


@pytest.mark.skipif(
    not builder.INPUT.is_file(), reason=f"{builder.INPUT} is missing. Download it with `uv run python observer/build.py --fetch`"
)
def test_the_mirrored_member_of_every_corrected_member_is_not_a_candidate(processes):
    meta = ty.Container(builder.INPUT.read_bytes()).meta["catalog"]
    mass_ratio = {s["id"]: s["mass_ratio"] for s in meta["systems"]}
    branches = {b["key"]: b for b in meta["branches"]}
    negations = {key: [builder.NEGATE[b["mirror"]] for b in branches.values() if b["mirror_of"] == key] for key in branches}
    corrected = [e for e in json.loads(builder.CORRECTED.read_text(encoding="utf-8"))["2026.12"] if negations[e["path"]]]
    assert corrected
    mirrored = [(member, negate) for member in corrected for negate in negations[member["path"]]]
    orbits = [
        (_mirrored(np.array([member["state"]]), negate)[0], member["period"], mass_ratio[branches[member["path"]]["system"]])
        for member, negate in mirrored
    ]
    candidates = processes.map(cr3bp.is_candidate, orbits, chunksize=8)
    assert [member for (member, _), candidate in zip(mirrored, candidates, strict=True) if candidate] == []


@pytest.mark.skipif(
    not builder.INPUT.is_file(), reason=f"{builder.INPUT} is missing. Download it with `uv run python observer/build.py --fetch`"
)
def test_the_built_release_has_corrected_stability_indices_for_mars_phobos_and_close_approach_branches(full_release):
    root = full_release[0]
    lpo_e = ty.query("mars-phobos", "lpo", branch="E", catalog=root)
    for row in (726, 747, 761):
        assert lpo_e[row]["parameters"]["stability"] == 1.0
    for system, family, branch, row in (
        ("mars-phobos", "lpo", "W", 0),
        ("sun-earth", "lpo", "W", 0),
        ("jupiter-europa", "lpo", "W", 0),
        ("earth-moon", "resonant", "31", 1),
    ):
        member = ty.query(system, family, branch=branch, catalog=root)[row]
        expected = corrector.orbit_stability_index(member["recipe"]["state"], member["recipe"]["period"], member["recipe"]["mass_ratio"])
        stored = member["parameters"]["stability"]
        assert abs(stored - expected) <= corrector.STABILITY_TOLERANCE * max(abs(stored), abs(expected))
