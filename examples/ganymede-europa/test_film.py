import build
import numpy as np
import pytest
import transfer

if not transfer.FILE.exists():
    pytest.skip("the transfer file is kept outside of git", allow_module_level=True)

FLIGHT = transfer.load()
FILM = build.direct(FLIGHT)
SCENE = build.scene_of(FLIGHT)
DOCUMENT = SCENE.to_document()
VERTICAL_FIELD_DEGREES = 35
PANEL = DOCUMENT["panels"]["film"]
KEYS = PANEL["camera"]["keyframes"]


def layers(name):
    return [layer for layer in PANEL["layers"] if layer.get("sets") == {"set": name}]


def test_one_panel_is_displayed():
    assert list(DOCUMENT["panels"]) == ["film"]


def test_only_what_was_flown_is_white():
    white = [x for x in PANEL["layers"] if x["kind"] == "trajectories" and x.get("line", True) and "color" not in x]
    assert [x["reveal"] for x in white] == ["grow"]


def colors(value, key=""):
    if isinstance(value, dict):
        return {c for k, x in value.items() for c in colors(x, k)}
    if isinstance(value, list):
        return {c for x in value for c in colors(x, key)}
    return {value} if key == "color" else set()


def test_every_color_is_a_named_color():
    assert colors(DOCUMENT) == {"gray", "stable", "unstable", "jupiter", "ganymede", "europa"}
    assert "theme" not in DOCUMENT


def test_the_manifold_left_is_unstable_and_the_manifold_flown_to_is_stable():
    for name, color in (("ganymede", "unstable"), ("europa", "stable")):
        for part in ("manifold-short", "manifold-long", "way"):
            assert [layer["color"] for layer in layers(f"{name}-{part}")] == [color]


def test_the_page_is_opened_in_the_dark_theme(tmp_path):
    page = tmp_path / "film.html"
    build.write_page(FLIGHT, page)
    assert '<tycho-viewer theme="dark">' in page.read_text()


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
    assert np.ptp(np.cos(np.radians(FILM.azimuth[~turning]))) < 1e-9
    assert np.ptp(np.sin(np.radians(FILM.azimuth[~turning]))) < 1e-9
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


def table_of(flight, note=""):
    layers = build.scene_of(flight, note).to_document()["panels"]["film"]["layers"]
    return [x["text"] for x in layers if x["kind"] == "label" and x["at"] == {"screen": [0.0, 0.0]}]


def test_the_table_has_no_number_until_the_file_has_one():
    empty = FLIGHT._replace(delta_v=None, days=None, two_burns=FLIGHT.two_burns._replace(delta_v=None, days=None))
    assert table_of(empty) == [
        build.month(FLIGHT.departure),
        "Δv [km/s]",
        "Time [d]",
        "Manifolds",
        "0.00",
        "00.0",
        "Hohmann",
        "0.00",
        "00.0",
    ]


def test_the_table_has_the_numbers_of_the_file():
    two = FLIGHT.two_burns._replace(delta_v=1.224, days=2.7)
    full = FLIGHT._replace(delta_v=0.895, days=12.1, two_burns=two)
    assert table_of(full) == [
        build.month(FLIGHT.departure),
        "Δv [km/s]",
        "Time [d]",
        "Manifolds",
        "0.90",
        "12.1",
        "Hohmann",
        "1.22",
        "02.7",
    ]


def test_each_name_keeps_its_place_beside_its_body():
    names = {x["text"].lower(): x for x in PANEL["layers"] if x["kind"] == "label" and x["text"] in ("Jupiter", "Ganymede", "Europa")}
    assert {name: x["offset"] for name, x in names.items()} == {name: [build.NAME_LEFT, 0] for name in ("jupiter", "ganymede", "europa")}
    assert all("label" not in x for x in DOCUMENT["bodies"].values())


def test_each_body_is_a_sphere_at_true_size_with_its_surface():
    shown = [x["body"] for x in PANEL["layers"] if x["kind"] == "body"]
    assert shown == ["jupiter", "ganymede-globe", "europa-globe"]
    assert all({"radius", "texture", "image"} <= set(DOCUMENT["bodies"][name]) for name in shown)
    assert all(x["true_size"] and x["size"] == 1 for x in PANEL["layers"] if x["kind"] == "body")


def test_jupiter_turns_once_in_ten_hours():
    turned = SCENE._sets["craft"].channels[0]["jupiter-surface"]
    hours = 24 * (FLIGHT.day[-1] - FLIGHT.day[0]) * 2 * np.pi / (turned[0] - turned[-1])
    assert hours == pytest.approx(9.925, abs=0.001)
    assert DOCUMENT["bodies"]["jupiter"]["frame"] == "jupiter-surface"


def test_jupiter_and_the_moons_are_lit_from_the_sun():
    sun = np.array(DOCUMENT["bodies"][DOCUMENT["light"]]["position"])
    distance = np.linalg.norm(sun)
    assert 4.95 < distance / 1.495978707e8 < 5.46
    assert abs(np.degrees(np.arcsin(sun[2] / distance))) < 3.2
    assert abs(FLIGHT.departure + FLIGHT.burn - build.SUN_DAY) < 12


def test_the_table_has_the_month_of_the_departure():
    assert build.month(0.0) == "Jan 2000"
    assert build.month(13340.03) == "Jul 2036"
    assert table_of(FLIGHT)[0] == build.month(FLIGHT.departure)
    assert table_of(FLIGHT, "Preliminary")[0] == "Preliminary"


def test_the_stars_are_where_they_are_seen_from_jupiter():
    assert {"kind": "stars", "array": "stars", "frame": "jupiter"} in PANEL["layers"]
    shown, *_ = SCENE._arrays["stars"]
    pole = FLIGHT.axes_from_icrf @ [0, 0, 1]
    declination = np.degrees(np.arcsin(shown[:, :3] @ pole))
    polaris = np.argmax(declination + 100 * (np.abs(shown[:, 3] - 2.02) < 0.02))
    assert declination[polaris] == pytest.approx(89.26, abs=0.05)


def test_each_manifold_moves_with_its_moon():
    for name, moon in FLIGHT.moons.items():
        start = np.array([line.place[0] for line in moon.manifold])
        assert np.linalg.norm(start, axis=1).max() < 2 * moon.hill
        frame = DOCUMENT["frames"][DOCUMENT["trajectory_sets"][f"{name}-manifold-long"]["frame"]]
        assert [x["channel"] for x in frame["origin"]] == [f"{name}-{axis}" for axis in "xyz"]


def pictures(manifold, moon, k, wide, high):
    at = [np.interp(FILM.day[k], FLIGHT.day, x) for x in (*moon.place.T, moon.angle, *build.lifted(FLIGHT.craft, FLIGHT.speed).T)]
    away = (build.turned_by(manifold, at[3]) + at[:3] - at[4:]) * [1, 1, FILM.stretch[k]]
    azimuth, elevation = np.radians([FILM.azimuth[k], FILM.elevation[k]])
    back = np.array([np.cos(elevation) * np.cos(azimuth), np.cos(elevation) * np.sin(azimuth), np.sin(elevation)])
    right = np.array([-np.sin(azimuth), np.cos(azimuth), 0])
    slope = np.tan(np.radians(VERTICAL_FIELD_DEGREES / 2)) / high
    toward = FILM.height[k] / 2 / slope - away @ back
    half = toward * slope
    return (toward > 0) & (np.abs(away @ right) < wide * half) & (np.abs(away @ np.cross(back, right)) < high * half)


@pytest.mark.parametrize(("wide", "high"), [(1280 / 624, 1), (1, 748 / 390)])
@pytest.mark.parametrize("name", ["ganymede", "europa"])
def test_one_section_of_a_manifold_is_seen_until_the_camera_pulls_out(name, wide, high):
    moon = FLIGHT.moons[name]
    parts = []
    for degrees in build.MANIFOLD_DEGREES[name]:
        lines = [build.up_to(line, moon.distance, degrees) for line in moon.manifold]
        angle = np.concatenate([build.swept(line, moon.distance) for line in lines])
        parts.append((angle, build.lifted(np.concatenate([x.place for x in lines]), np.concatenate([x.speed for x in lines]))))
    seconds = {}
    for k in range(0, int(build.times(FLIGHT).pull_out * build.FRAMES_PER_SECOND), 3):
        angle, manifold = parts[int(FILM.second[k] >= build.LONGER_FROM)]
        seen = np.bincount((angle[pictures(manifold, moon, k, wide, high)] // 3).astype(int))
        shown = np.flatnonzero(seen)
        apart = np.flatnonzero(np.diff(shown) > 6)
        if len(apart) and seen[shown[apart[-1] + 1] :].sum() > 0.02 * seen.sum():
            seconds[float(FILM.second[k])] = [int(3 * x) for x in (shown[apart[-1]], shown[apart[-1] + 1], shown[-1])]
    assert seconds == {}


@pytest.mark.parametrize(("wide", "high"), [(1280 / 624, 1), (1, 748 / 390)])
@pytest.mark.parametrize("name", ["ganymede", "europa"])
def test_the_manifold_gets_longer_outside_of_the_picture(name, wide, high):
    moon = FLIGHT.moons[name]
    short, long = build.MANIFOLD_DEGREES[name]
    lines = [build.up_to(line, moon.distance, long) for line in moon.manifold]
    beyond = np.concatenate([build.swept(line, moon.distance) for line in lines]) > short - 3
    manifold = build.lifted(np.concatenate([x.place for x in lines]), np.concatenate([x.speed for x in lines]))[beyond]
    k = round(build.LONGER_FROM * build.FRAMES_PER_SECOND)
    for picture in range(k - 6, k + 7):
        assert not pictures(manifold, moon, picture, wide, high).any()


@pytest.mark.parametrize(("wide", "high"), [(1280 / 624, 1), (1, 748 / 390)])
@pytest.mark.parametrize("name", ["ganymede", "europa"])
def test_no_end_of_a_line_is_seen_at_europa(name, wide, high):
    moon, seconds = FLIGHT.moons[name], build.times(FLIGHT)
    lines = [build.up_to(line, moon.distance, build.MANIFOLD_DEGREES[name][1]) for line in moon.manifold]
    ends = build.lifted(np.array([x.place[-1] for x in lines]), np.array([x.speed[-1] for x in lines]))
    layer = next(x for x in PANEL["layers"] if x.get("sets") == {"set": f"{name}-manifold-long"})
    at, opacity = np.array([x[:2] for x in layer["opacity"]["keyframes"]]).T
    for k in range(round(seconds.arrival * build.FRAMES_PER_SECOND), round(seconds.pull_out * build.FRAMES_PER_SECOND)):
        assert np.interp(FILM.second[k], at, opacity) == 0 or not pictures(ends, moon, k, wide, high).any()


def at_the_end(name):
    angle, off = build.line_angle(FLIGHT), build.off_circle(FLIGHT)
    stop = np.searchsorted(FLIGHT.day, build.times(FLIGHT).clock[-1][1])
    return build.turned_by(SCENE._sets[name].positions[0], angle[stop]) + off[stop]


def test_the_burn_is_to_the_left_of_jupiter_in_the_last_picture():
    x, y, _ = at_the_end("burn")[0]
    azimuth = np.radians(FILM.azimuth[-1])
    right, up = -x * np.sin(azimuth) + y * np.cos(azimuth), -x * np.cos(azimuth) - y * np.sin(azimuth)
    assert right < 0
    assert abs(up / right) < 0.05


def test_the_hohmann_path_goes_from_loop_to_loop():
    white, dashed, loop = (at_the_end(name) for name in ("craft", "two-burns", "two-burns-loop"))
    waiting = white[FLIGHT.day < 0]
    assert np.linalg.norm(waiting[:, :2] - dashed[0, :2], axis=1).min() < 300
    assert np.linalg.norm(loop[:, :2] - dashed[-1, :2], axis=1).min() < 300
    europa = SCENE._sets["europa-orbit"].positions[0][:, :2]
    outside = np.linalg.norm(loop[:, :2], axis=1).max() - np.linalg.norm(europa, axis=1).max()
    assert 0 < outside < FLIGHT.moons["europa"].hill


def test_the_rings_of_the_hohmann_path_are_on_its_ends():
    dashed = SCENE._sets["two-burns"].positions[0]
    for name, end in (("two-burns-begin", 0), ("two-burns-end", -1)):
        assert np.array_equal(SCENE._sets[name].positions[0][0], dashed[end])
    seconds = build.times(FLIGHT)
    ring = next(layer for layer in PANEL["layers"] if layer.get("sets") == {"set": "ring"})
    second, opacity, _ = ring["opacity"]["keyframes"][-1]
    assert opacity == 0
    assert second < seconds.pull_out


def test_the_film_lasts_about_forty_seconds():
    assert 38 <= build.times(FLIGHT).end <= 47
