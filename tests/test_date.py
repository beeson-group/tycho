from __future__ import annotations

import numpy as np
import pytest

import pytycho as ty
from test_scene import assert_writes_the_corpus_scene

MINUTE = {"epoch": "2000-01-01T00:00", "to": "minute"}


def date_scene(*, dated: bool = True) -> ty.Scene:
    scene = ty.Scene()
    ecl = scene.frame("ecl")
    days = scene.trajectory_set("days", frame=ecl, dtype="float64")
    days.add(np.array([[0.0, 0.0, 0.0], [1.0, 0.0, 0.0]]), channels={"t": np.array([0.0, 400.0])})
    days.describe("t", interp="linear")
    scene.clock("epoch", channels=["t"], frame_count=400 * 1440, range=[0.0, 400.0])
    minute = {"date": MINUTE} if dated else {}
    text = [ty.clock_value(**minute)]
    scene.panel(
        "main",
        frame=ecl,
        reference=ty.reference(days, 0),
        layers=[ty.label(text, ty.at_point(0.5, 0.0))],
        camera={"kind": "2d", "plane": "xy"},
    )
    scene.readout("caption", "Date ", ty.clock_value(**minute))
    scene.readout("panel", "Day ", {"channel": "t", **({"date": "2000-01-01"} if dated else {})})
    scene.show("p1", panel="main")
    return scene


def test_the_api_writes_the_corpus_scene():
    assert date_scene().to_document()["requires"] == ["layers.label", "parts.date"]
    assert_writes_the_corpus_scene(date_scene(), "date")


@pytest.mark.parametrize(
    "part",
    [
        ty.clock_value(date="2000-01-01T12:00"),
        ty.clock_time(date="2000-01-01", factor=1 / 86400),
        ty.keyframed_number([0.0, 0.0], [1.0, 365.0], date={"epoch": "1972-01-01", "to": "minute"}),
        {"clock": "frame_index", "date": "2000-01-01", "factor": 1 / 1440},
    ],
)
def test_every_number_part_takes_a_date(part):
    scene = date_scene()
    scene.readout("caption", part)
    assert scene.to_document()["readouts"][-1]["parts"][0]["date"]["epoch"] in ("2000-01-01T12:00", "2000-01-01", "1972-01-01")


def test_a_scene_without_a_date_does_not_require_it():
    assert date_scene(dated=False).to_document()["requires"] == ["layers.label"]


@pytest.mark.parametrize(
    ("date", "message"),
    [
        ("2001-02-29", "date: the epoch '2001-02-29' is not a date and time of the years 0001 to 9999"),
        ("0000-01-01", "date: the epoch '0000-01-01' is not"),
        ("2000-01-01T24:00", "date: the epoch '2000-01-01T24:00' is not"),
        ("2000-01-01T00:00Z", "date: the epoch '2000-01-01T00:00Z' is not"),
        ("2000-01-01 00:00", "date: the epoch '2000-01-01 00:00' is not"),
        ({"epoch": "2000-01-01", "to": "second"}, "date: the to of a date is 'second', not one of day, minute"),
        ({"epoch": "2000-01-01", "zone": "UTC"}, r"date: a date has unknown keys \['zone'\]"),
        ({"to": "day"}, "date: a date is an epoch string or a dict of epoch and to"),
        (2000, "date: a date is an epoch string or a dict of epoch and to"),
    ],
)
def test_a_date_that_breaks_the_rule_is_refused(date, message):
    with pytest.raises(ty.SceneError, match=message):
        ty.clock_value(date=date)


@pytest.mark.parametrize("key", ["digits", "decimals", "width"])
def test_a_date_replaces_the_number_format(key):
    with pytest.raises(ty.SceneError, match=f"date: a part gives a date and {key}, which the date replaces"):
        ty.clock_value(date="2000-01-01", **{key: 3})


ON_DATE = {"input": "on", "date": "2000-01-01"}


def add_label(scene: ty.Scene) -> None:
    scene.panel(
        "other",
        frame="ecl",
        reference=ty.reference("days", 0),
        layers=[ty.label([ON_DATE], ty.at_point(0.5, 0.0))],
        camera={"kind": "2d", "plane": "xy"},
    )


def add_axes_title(scene: ty.Scene) -> None:
    scene.panel(
        "other",
        frame="ecl",
        reference=ty.reference("days", 0),
        layers=[ty.axes(titles=(["x"], [ON_DATE]))],
        camera={"kind": "2d", "plane": "xy"},
    )


@pytest.mark.parametrize(
    ("add", "what"),
    [
        (lambda scene: scene.readout("caption", ON_DATE), "a readout"),
        (lambda scene: scene.text([ON_DATE], at=(0.5, 0.5)), "a readout"),
        (add_label, "a label of panel 'other'"),
        (add_axes_title, "an axes title of panel 'other'"),
    ],
    ids=["readout", "text overlay", "label", "axes title"],
)
def test_a_date_on_a_toggle_is_refused(add, what):
    scene = date_scene()
    scene.toggle("on", default=True)
    add(scene)
    with pytest.raises(ty.SceneError, match=f"date: {what} gives a date to the toggle input 'on', whose value is not a number"):
        scene.to_document()
