from __future__ import annotations

import base64
import hashlib
import json
import zlib
from pathlib import Path
from typing import Any

import numpy as np
import pytest

import pytycho as ty
from pytycho.container import Container, ContainerWriter
from pytycho.objects import ObjectError, canonical_bytes

VECTORS = json.loads((Path(__file__).resolve().parents[1] / "spec" / "objects" / "vectors.json").read_text(encoding="utf-8"))
VALID = [v["object"] for v in VECTORS["identifiers"] if v["valid"]]


def rule_of(exc: pytest.ExceptionInfo[ObjectError]) -> str:
    return str(exc.value).split(":")[0]


@pytest.mark.parametrize("vector", VECTORS["identifiers"], ids=lambda v: v["name"])
def test_identifier_vector(vector):
    assert canonical_bytes(vector["object"]).decode("ascii") == vector["canonical"]
    assert hashlib.sha256(vector["canonical"].encode("ascii")).hexdigest() == vector["sha256"]
    assert ty.identifier(vector["object"]) == vector["identifier"]


@pytest.mark.parametrize("vector", VECTORS["identifiers"], ids=lambda v: v["name"])
def test_only_frozen_kinds_and_recipes_are_valid(vector):
    if vector["valid"]:
        ty.validate_object(vector["object"])
    else:
        with pytest.raises(ObjectError):
            ty.validate_object(vector["object"])


def test_blocks_outside_the_recipe_do_not_change_the_identifier():
    obj = VALID[1]
    bare = {"kind": obj["kind"], "recipe": obj["recipe"]}
    assert ty.identifier(bare) == ty.identifier(obj)
    assert ty.identifier({**obj, "parameters": {"jacobi": 3.0}}) == ty.identifier(obj)


@pytest.mark.parametrize("vector", VECTORS["arrays"], ids=lambda v: v["name"])
def test_array_reference_vector(vector):
    reference = ty.array_reference(np.array(vector["values"], dtype=vector["dtype"]))
    assert reference == {"sha256": vector["sha256"], "dtype": vector["dtype"], "shape": vector["shape"]}


def test_arrays_resolve_from_a_data_container_under_their_sha256():
    writer = ContainerWriter()
    arrays = [np.array(v["values"], dtype=v["dtype"]) for v in VECTORS["arrays"]]
    references = [ty.array_reference(a) for a in arrays]
    for name, a in {ref["sha256"]: a for a, ref in zip(arrays, references, strict=True)}.items():
        writer.add_array(name, a + 0.0)
    container = Container(writer.to_bytes())
    for a, ref in zip(arrays, references, strict=True):
        np.testing.assert_array_equal(ty.resolve_array(ref, container), a)
    negative = next(i for i, a in enumerate(arrays) if np.signbit(a).any() and not (a < 0).any())
    assert not np.signbit(ty.resolve_array(references[negative], container)).any()
    with pytest.raises(ObjectError, match=r"^object-array: .* not as its reference says"):
        ty.resolve_array({**references[0], "shape": [18]}, container)
    with pytest.raises(ObjectError, match=r"^object-array: the data container lacks"):
        ty.resolve_array({**references[0], "sha256": "0" * 64}, container)


def test_an_array_whose_bytes_do_not_match_its_sha256_is_refused():
    writer = ContainerWriter()
    writer.add_array("0" * 64, np.zeros(3))
    with pytest.raises(ObjectError, match=r"^object-array: the bytes"):
        ty.resolve_array({"sha256": "0" * 64, "dtype": "float64", "shape": [3]}, Container(writer.to_bytes()))


@pytest.mark.parametrize("case", VECTORS["refused"], ids=lambda c: c["name"])
def test_refused_file(case):
    with pytest.raises(ObjectError) as exc:
        ty.read(case["text"].encode("utf-8"))
    assert rule_of(exc) == case["rule"]


def test_objects_are_written_to_and_read_from_a_file(tmp_path):
    path = tmp_path / "objects.tyo"
    ty.write(path, VALID)
    assert ty.read(path) == VALID
    assert json.loads(path.read_text(encoding="utf-8"))["format"] == "tycho-objects"


def test_an_object_of_a_kind_that_is_not_frozen_is_not_written(tmp_path):
    with pytest.raises(ObjectError, match=r"^object-kind: "):
        ty.write(tmp_path / "objects.tyo", [{"kind": "manifold", "recipe": {"model": "cr3bp/1", "mass_ratio": 0.1}}])


@pytest.mark.parametrize("case", VECTORS["links"], ids=lambda c: c["name"])
def test_link_vector(case):
    assert ty.decode_link(case["link"]) == case["objects"]


@pytest.mark.parametrize("case", VECTORS["refused_links"], ids=lambda c: c["name"])
def test_refused_link(case):
    with pytest.raises(ObjectError) as exc:
        ty.decode_link(case["link"])
    assert rule_of(exc) == case["rule"]


@pytest.mark.parametrize("case", VECTORS["link_keys"], ids=lambda c: c["name"])
def test_link_keys_vector(case):
    assert ty.link_keys(case["link"]) == case["keys"]


def test_canonical_bytes_refuse_a_value_that_json_text_cannot_hold():
    with pytest.raises(ObjectError, match=r"^object-canonical: "):
        canonical_bytes({"kind": "x", "recipe": {"a": float("nan")}})
    with pytest.raises(ObjectError, match=r"^object-canonical: "):
        canonical_bytes({"kind": "x", "recipe": {1: 2}})
    with pytest.raises(ObjectError, match=r"^object-canonical: "):
        canonical_bytes({"kind": "x", "recipe": {"a": 10**5000}})


@pytest.mark.parametrize(
    "value", [float("inf"), float("nan"), b"x", {1: 2}, [object()]], ids=["infinity", "nan", "bytes", "integer key", "nested"]
)
def test_a_value_of_the_block_source_that_json_text_cannot_hold_is_refused(tmp_path, value):
    with pytest.raises(ObjectError, match=r"^object-envelope: "):
        ty.write(tmp_path / "x.tyo", [{**VALID[0], "source": {"x": value}}])
    with pytest.raises(ObjectError, match=r"^object-envelope: "):
        ty.encode_link([{**VALID[0], "source": {"x": value}}])


def test_numpy_scalars_are_written_as_json_numbers(tmp_path):
    obj = {
        **VALID[0],
        "parameters": {"jacobi": np.float32(3.0), "count": np.int64(7)},
        "source": {"flag": np.bool_(True), "n": np.int32(2)},
    }
    ty.write(tmp_path / "x.tyo", [obj])
    (back,) = ty.read(tmp_path / "x.tyo")
    assert back["parameters"] == {"jacobi": 3.0, "count": 7}
    assert back["source"] == {"flag": True, "n": 2}


def test_an_ndarray_as_the_state_of_a_periodic_orbit_is_refused_as_the_runtime_refuses_a_typed_array():
    orbit = VALID[1]
    with pytest.raises(ObjectError, match=r"^object-canonical: "):
        ty.validate_object({**orbit, "recipe": {**orbit["recipe"], "state": np.array(orbit["recipe"]["state"])}})


def _link_of(text: bytes) -> str:
    return "#tyo=" + base64.urlsafe_b64encode(zlib.compress(text, 9)).decode("ascii").rstrip("=")


def test_a_link_whose_inflated_text_is_above_the_limit_is_refused():
    text = json.dumps({"format": "tycho-objects", "version": "1.0", "objects": VALID[:1]}).encode("utf-8")
    assert ty.decode_link(_link_of(text.ljust(ty.LINK_TEXT_LIMIT))) == VALID[:1]
    with pytest.raises(ObjectError, match=r"^object-link: "):
        ty.decode_link(_link_of(text.ljust(ty.LINK_TEXT_LIMIT + 1)))
    assert ty.LINK_TEXT_LIMIT == 16 * 2**20


@pytest.mark.parametrize("value", [np.nan, np.inf, -np.inf], ids=["nan", "infinity", "negative infinity"])
def test_an_array_reference_refuses_a_value_that_is_not_finite(value):
    with pytest.raises(ObjectError, match=r"^object-array: "):
        ty.array_reference(np.array([1.0, value]))


def test_an_array_reference_keeps_an_integer_array_and_does_not_change_the_given_array():
    array = np.array([-0.0, 2.0], dtype=np.float32)
    assert ty.array_reference(array) == ty.array_reference(np.array([0.0, 2.0], dtype=np.float32))
    assert np.signbit(array[0])
    integers = np.array([-1, 0, 3], dtype=np.int32)
    assert ty.array_reference(integers)["sha256"] == hashlib.sha256(integers.astype("<i4").tobytes()).hexdigest()


@pytest.mark.parametrize(
    "block",
    [{"parameters": {"x": 10**400}}, {"source": {"x": 10**400}}, {"source": {"x": [-(10**5000)]}}, {"system": {"length_km": 10**400}}],
    ids=["parameter", "source", "source of 5,000 digits", "system"],
)
def test_an_integer_beyond_binary64_is_refused_as_the_runtime_refuses_an_infinity(tmp_path, block):
    obj = {**VALID[0], **block}
    for write in (ty.validate_object, lambda o: ty.write(tmp_path / "x.tyo", [o]), lambda o: ty.encode_link([o])):
        with pytest.raises(ObjectError, match=r"^object-envelope: "):
            write(obj)


def _nested(levels: int) -> list[Any]:
    value: list[Any] = []
    for _ in range(levels - 1):
        value = [value]
    return value


def test_an_object_nested_64_levels_deep_in_a_file_is_accepted_and_one_level_more_is_refused(tmp_path):
    ty.write(tmp_path / "x.tyo", [{**VALID[0], "source": {"x": _nested(60)}}])
    assert ty.read(tmp_path / "x.tyo")[0]["source"]["x"] == _nested(60)
    with pytest.raises(ObjectError, match=r"^object-envelope: "):
        ty.validate_object({**VALID[0], "source": {"x": _nested(61)}})
    with pytest.raises(ObjectError, match=r"^object-envelope: "):
        ty.validate_object({**VALID[0], "source": {"x": _nested(100_000)}})
    with pytest.raises(ObjectError, match=r"^object-canonical: "):
        canonical_bytes({"kind": "x", "recipe": {"a": _nested(100_000)}})


def test_a_file_nested_100000_levels_deep_is_refused():
    text = '{"format":"tycho-objects","version":"1.0","objects":[' + "[" * 100_000 + "]" * 100_000 + "]}"
    with pytest.raises(ObjectError, match=r"^object-json: "):
        ty.read(text.encode("utf-8"))


@pytest.mark.parametrize(
    "block", [{"source": {"x": "\ud800"}}, {"source": {"\udfff": 1}}, {"system": {"primary": "a\ud800"}}], ids=["value", "key", "name"]
)
def test_a_lone_surrogate_is_refused_when_objects_are_written(tmp_path, block):
    obj = {**VALID[0], **block}
    for write in (ty.validate_object, lambda o: ty.write(tmp_path / "x.tyo", [o]), lambda o: ty.encode_link([o])):
        with pytest.raises(ObjectError, match=r"^object-envelope: "):
            write(obj)


def test_a_dtype_given_as_a_list_is_refused():
    family = next(v for v in VALID if v["kind"] == "family")
    state = {**family["recipe"]["state"], "dtype": ["float64"]}
    with pytest.raises(ObjectError, match=r"^object-array: "):
        ty.validate_object({**family, "recipe": {**family["recipe"], "state": state}})
