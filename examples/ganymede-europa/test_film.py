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
    off = build.off_circle(FLIGHT)
    drawn = build.turned_by(build.turned_by(FLIGHT.craft - off, -angle), angle) + off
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
    assert table_of(empty) == ["Δv [km/s]", "Time [d]", "Manifolds", "0.00", "00.0", "Two burns", "0.00", "00.0"]


def test_the_table_has_the_numbers_of_the_file():
    two = FLIGHT.two_burns._replace(delta_v=1.224, days=2.7)
    full = FLIGHT._replace(delta_v=0.895, days=12.1, two_burns=two)
    assert table_of(full) == ["Δv [km/s]", "Time [d]", "Manifolds", "0.90", "12.1", "Two burns", "1.22", "02.7"]


def test_each_name_keeps_its_place_beside_its_body():
    names = {x["text"].lower(): x for x in PANEL["layers"] if x["kind"] == "label" and x["text"] in ("Jupiter", "Ganymede", "Europa")}
    assert {name: x["offset"] for name, x in names.items()} == {name: [build.NAME_LEFT, 0] for name in ("jupiter", "ganymede", "europa")}
    assert all("label" not in x for x in DOCUMENT["bodies"].values())


def test_each_body_is_a_sphere_at_true_size_with_its_surface():
    shown = [x["body"] for x in PANEL["layers"] if x["kind"] == "body"]
    assert shown == ["jupiter", "ganymede-globe", "europa-globe"]
    assert all({"radius", "texture", "image"} <= set(DOCUMENT["bodies"][name]) for name in shown)
    assert all(x["true_size"] and x["size"] == 1 for x in PANEL["layers"] if x["kind"] == "body")


def test_each_manifold_moves_with_its_moon():
    for name, moon in FLIGHT.moons.items():
        start = np.array([line.place[0] for line in moon.manifold])
        assert np.linalg.norm(start, axis=1).max() < 2 * moon.hill
        frame = DOCUMENT["frames"][DOCUMENT["trajectory_sets"][f"{name}-manifold"]["frame"]]
        assert [x["channel"] for x in frame["origin"]] == [f"{name}-{axis}" for axis in "xyz"]


@pytest.mark.parametrize(("wide", "high"), [(1280 / 624, 1), (1, 748 / 390)])
@pytest.mark.parametrize("name", ["ganymede", "europa"])
def test_one_section_of_a_manifold_is_seen_until_the_camera_pulls_out(name, wide, high):
    moon = FLIGHT.moons[name]
    lines = [build.up_to(line, moon.distance, build.MANIFOLD_DEGREES[name]) for line in moon.manifold]
    angle = np.concatenate([build.swept(line, moon.distance) for line in lines])
    assert angle.max() < build.MANIFOLD_DEGREES[name] + 10
    place = np.concatenate([line.place for line in lines])
    from_above = (FILM.elevation == 90) & (FILM.stretch == 0) & (FILM.second < build.times(FLIGHT).pull_out)
    two = []
    for k in np.flatnonzero(from_above)[::15]:
        at = [np.interp(FILM.day[k], FLIGHT.day, x) for x in (*moon.place.T, moon.angle, *FLIGHT.craft.T)]
        away = np.abs(build.turned_by(place, at[3]) + at[:3] - at[4:])
        seen = np.unique(angle[(away[:, 0] < wide * FILM.height[k] / 2) & (away[:, 1] < high * FILM.height[k] / 2)] // 3)
        two.append(np.any(np.diff(seen) > 10))
    assert sum(two) == 0


def test_the_film_lasts_about_forty_seconds():
    assert 38 <= build.times(FLIGHT).end <= 47
