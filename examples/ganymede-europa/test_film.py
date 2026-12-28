import build
import numpy as np
import pytest
import transfer

if not transfer.FILE.exists():
    pytest.skip("the transfer file is kept outside of git", allow_module_level=True)

FLIGHT = transfer.load()
FILM = build.direct(FLIGHT)
DOCUMENT = build.scene_of(FLIGHT).to_document()
PANEL = DOCUMENT["panels"]["film"]
KEYS = PANEL["camera"]["keyframes"]


def layers(name):
    return [layer for layer in PANEL["layers"] if layer.get("sets") == {"set": name}]


def test_one_panel_is_displayed():
    assert list(DOCUMENT["panels"]) == ["film"]


def test_only_what_was_flown_is_white():
    white = [x for x in PANEL["layers"] if x["kind"] == "trajectories" and x.get("line", True) and "color" not in x]
    assert [x["reveal"] for x in white] == ["grow"]


def test_the_line_keeps_its_shape():
    line = layers("craft")[0]
    assert line["read_from"] == "reference"
    assert DOCUMENT["trajectory_sets"]["craft"]["frame"] == "line"


def test_the_line_stays_until_the_end():
    line, head = layers("craft")
    assert line.get("opacity", 1) == 1
    assert head.get("opacity", 1) == 1


def test_the_line_ends_at_the_spacecraft():
    angle = build.line_angle(FLIGHT)
    drawn = build.turned_by(build.turned_by(FLIGHT.craft, -angle), angle)
    assert np.allclose(drawn, FLIGHT.craft, atol=1e-3)


def test_the_frame_of_the_line_turns_with_a_moon_and_stands_still_on_the_way():
    share, angle = build.shares(FLIGHT), build.line_angle(FLIGHT)
    rate = np.gradient(angle, FLIGHT.day)
    for name, moon in FLIGHT.moons.items():
        away = np.linalg.norm(FLIGHT.craft - moon.place, axis=1) / moon.hill
        own = FLIGHT.day < FLIGHT.burn if name == "ganymede" else FLIGHT.day > FLIGHT.burn
        near = own & (share[name] == 1)
        assert np.allclose(rate[near][2:-2], np.gradient(moon.angle, FLIGHT.day)[near][2:-2], rtol=1e-3)
        assert np.all(away[near] <= build.LET_GO[0] * 1.001)
    still = (share["ganymede"] == 0) & (share["europa"] == 0)
    assert np.ptp(angle[still]) < 1e-9
    assert np.all(rate > -1e-9)


def test_the_picture_keeps_its_direction_but_for_one_turn_to_the_side():
    turning = (FILM.second > build.SIDE[0] - 0.5) & (FILM.second < build.SIDE[1] + 0.5)
    assert np.allclose((FILM.azimuth[~turning] - build.DIRECTION) % 360, 0, atol=1e-9)
    assert np.all(FILM.elevation[~turning] == 90)
    lowest = FILM.elevation == FILM.elevation.min()
    assert FILM.elevation.min() < 20
    assert np.ptp(FILM.second[lowest]) == pytest.approx(lowest.sum() / build.FRAMES_PER_SECOND, abs=0.02)


def test_the_spacecraft_stays_at_the_center_of_an_unchanged_picture_at_the_burn():
    around = (FILM.second >= build.BURN - 2) & (FILM.second <= build.BURN + 4)
    assert np.ptp(np.log(FILM.height[around])) < 1e-12
    assert np.all(FILM.toward_jupiter[around] == 0)
    assert float(np.interp(FLIGHT.burn, FILM.day[:1500], FILM.second[:1500])) == pytest.approx(build.BURN)


def test_the_picture_changes_without_a_jump():
    per_second = build.FRAMES_PER_SECOND
    zoom = np.diff(np.log(FILM.height)) * per_second
    pace = np.diff(FILM.day) * per_second
    for name, value, most in (("zoom", zoom, 6), ("pace", pace, 3), ("center", np.diff(FILM.toward_jupiter) * per_second, 2)):
        change = np.abs(np.diff(value)) * per_second
        assert change.max() < most, (name, FILM.second[change.argmax()], change.max())
    assert np.all(pace > -1e-9)


def table_of(flight):
    layers = build.scene_of(flight).to_document()["panels"]["film"]["layers"]
    return [x["text"] for x in layers if x["kind"] == "label" and x["at"] == {"screen": [0.0, 0.0]}]


def test_the_table_has_no_number_until_the_file_has_one():
    empty = FLIGHT._replace(delta_v=None, days=None, two_burns=FLIGHT.two_burns._replace(delta_v=None, days=None))
    head = ["Stand-in", "Δv [km/s]", "Time [d]"]
    assert table_of(empty) == [*head, "Manifolds", "0.00", "00.0", "Two burns", "0.00", "00.0"]


def test_the_table_has_the_numbers_of_the_file():
    two = FLIGHT.two_burns._replace(delta_v=1.224, days=2.7)
    full = FLIGHT._replace(stand_in=False, delta_v=0.895, days=12.1, two_burns=two)
    assert table_of(full) == ["Δv [km/s]", "Time [d]", "Manifolds", "0.90", "12.1", "Two burns", "1.22", "02.7"]


def test_each_name_keeps_its_place_beside_its_body():
    names = {x["text"].lower(): x for x in PANEL["layers"] if x["kind"] == "label" and x["text"] in ("Jupiter", "Ganymede", "Europa")}
    assert {name: x["offset"] for name, x in names.items()} == {name: [left, 0] for name, left in build.NAME_LEFT.items()}
    assert all("label" not in x for x in DOCUMENT["bodies"].values())


def test_each_body_has_its_surface():
    shown = [x["body"] for x in PANEL["layers"] if x["kind"] == "body"]
    assert shown == ["jupiter", "ganymede-globe", "europa-globe"]
    assert all({"radius", "texture", "image"} <= set(DOCUMENT["bodies"][name]) for name in shown)
    assert all(x["true_size"] for x in PANEL["layers"] if x["kind"] == "body")


def test_each_manifold_is_a_ring_about_jupiter():
    for name, moon in FLIGHT.moons.items():
        sector = np.floor(np.degrees(np.arctan2(moon.manifold[..., 1], moon.manifold[..., 0])) / 10).astype(int)
        lines = [np.any(sector == k, axis=1).sum() for k in range(-18, 18)]
        assert min(lines) > len(sector) / 2, name


def test_the_film_lasts_about_forty_seconds():
    assert 38 <= build.times(FLIGHT).end <= 47
