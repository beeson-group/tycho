from __future__ import annotations

import math

import numpy as np
import pytest

import pytycho as ty

SKY = np.array([[2.0, 0.0, 0.0, -1.5, 0.0], [0.0, 3.0, 0.0, 0.25, 0.5], [0.0, 0.0, 0.5, 4.5, 1.5]])


def stars_scene(sky=SKY, *, layer_frame: str = "ecl", channels=("t", "spin"), name: str = "sky", stored: bool = True):
    scene = ty.Scene()
    ecl = scene.frame("ecl")
    scene.frame("rot", parent=ecl, rotation=ty.rotation("z", ty.channel("spin")))
    ref = scene.trajectory_set("ref", frame=ecl, dtype="float64")
    t = np.array([0.0, 1.0, 2.0])
    ref.add(np.zeros((3, 3)), channels=dict.fromkeys(channels, t))
    for c in channels:
        ref.describe(c, interp="linear")
    scene.clock("epoch", channels=["t"], frame_count=8, range=[0.0, 2.0])
    if stored:
        scene.array("sky", sky)
    layers = [ty.stars(name, frame=layer_frame)]
    scene.panel("main", frame="ecl", reference=ty.reference(ref, 0), layers=layers, camera={"kind": "3d"})
    scene.show("p1", panel="main")
    return scene


def test_a_stars_layer_names_its_array_and_its_frame_and_requires_its_feature():
    doc = stars_scene(layer_frame="rot").to_document()
    assert doc["panels"]["main"]["layers"] == [{"kind": "stars", "array": "sky", "frame": "rot"}]
    assert "layers.stars" in doc["requires"]
    assert stars_scene().to_container()


def test_a_stars_layer_takes_a_declared_frame_object_and_an_opacity():
    scene = ty.Scene()
    ecl = scene.frame("ecl")
    layer = ty.stars("sky", frame=ecl, opacity=0.5)
    assert layer == {"kind": "stars", "array": "sky", "frame": "ecl", "opacity": 0.5}


def test_a_single_star_is_stored():
    assert stars_scene(SKY[:1]).to_document()


@pytest.mark.parametrize(
    ("kwargs", "message"),
    [
        ({"layer_frame": "gone"}, "stars: a stars layer of panel 'main' is in frame 'gone', which is not declared"),
        ({"name": "nothing"}, "stars: a stars layer of panel 'main' names array 'nothing', which was not added to the scene"),
        ({"sky": SKY[:, :4]}, r"stars: a stars layer of panel 'main' names array 'sky' of shape \(3, 4\), not \(n, 5\)"),
        ({"sky": SKY[0]}, r"stars: a stars layer of panel 'main' names array 'sky' of shape \(5,\), not \(n, 5\)"),
        ({"sky": np.vstack([SKY, [0.0, 0.0, 0.0, 1.0, 0.5]])}, "stars: row 3 of array 'sky' has a direction of length zero"),
        ({"layer_frame": "rot", "channels": ("t",)}, r"transform-channels: .* 'ref' lacks \['spin'\] for a stars layer"),
    ],
)
def test_a_stars_layer_that_breaks_a_rule_is_refused(kwargs, message):
    with pytest.raises(ty.SceneError, match=message):
        stars_scene(**kwargs).to_document()


def test_a_stars_layer_does_not_need_the_channels_of_an_origin_or_a_scale_on_its_path():
    scene = stars_scene(layer_frame="far", channels=("t",))
    scene.frame("far", parent="ecl", origin=[ty.channel("ox"), 0.0, 0.0], scale=ty.channel("k"))
    assert scene.to_document()


def test_a_stored_array_that_is_not_finite_is_refused():
    scene = ty.Scene()
    with pytest.raises(ty.SceneError, match="finite-number"):
        scene.array("sky", [[1.0, 0.0, 0.0, math.nan, 0.5]])


def test_the_bright_stars_are_the_1630_stars_of_the_yale_catalog_to_magnitude_5_in_unit_directions():
    sky = ty.bright_stars()
    assert sky.shape == (1630, 5)
    assert sky.dtype == np.float32
    np.testing.assert_allclose(np.linalg.norm(sky[:, :3], axis=1), 1.0, atol=1e-6)
    assert sky[:, 3].max() <= 5.0
    sirius = sky[np.argmin(sky[:, 3])]
    ra, dec = np.degrees(np.arctan2(sirius[1], sirius[0])) % 360, np.degrees(np.arcsin(sirius[2]))
    assert (round(float(ra), 2), round(float(dec), 2), round(float(sirius[3]), 2)) == (101.29, -16.72, -1.46)


def test_the_bright_stars_in_ecliptic_axes_are_turned_about_x_by_the_obliquity_of_j2000():
    eq, ecl = ty.bright_stars(), ty.bright_stars(axes="ecliptic")
    eps = math.radians(23.43929111)
    turn = np.array([[1.0, 0.0, 0.0], [0.0, math.cos(eps), math.sin(eps)], [0.0, -math.sin(eps), math.cos(eps)]])
    np.testing.assert_allclose(ecl[:, :3], eq[:, :3] @ turn.T, atol=1e-6)
    np.testing.assert_array_equal(ecl[:, 3:], eq[:, 3:])
    assert ecl.dtype == np.float32
    polaris = ecl[np.argmax(eq[:, 2] * (eq[:, 3] < 2.1))]
    assert math.degrees(math.asin(polaris[2])) == pytest.approx(66.1, abs=0.2)


def test_the_bright_stars_refuse_other_axes():
    with pytest.raises(ValueError, match="axes is 'galactic', not 'equatorial' or 'ecliptic'"):
        ty.bright_stars(axes="galactic")
