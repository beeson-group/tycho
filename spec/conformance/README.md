# Conformance corpus

The _conformance corpus_ is a set of test scenes with the answers that the evaluator of the runtime must give.
The evaluator is the function `evaluate(scene, data, state, frameIndex)` of `web/src/evaluate/`, which returns every position that a scene draws at one frame index.
The runner is `web/test/conformance.test.ts`.
The rules that the corpus tests are defined in `docs/format.md`.

Each directory but `containers/` holds one scene, i.e. its `scene.tys` and `data.tyd`, with the files below.

```
<scene>/
  scene.tys         the scene document
  data.tyd          the data container
  cases.json        the cases
  rejections.json   optional: broken variants that must be rejected
```

## Cases

A _case_ is one call of `evaluate` on the scene, with the result that the call must return.
Each case of `cases.json` has the form below.

```json
{
  "name": "inertial frame, member 2, mid-orbit",
  "source": "analytic",
  "state": { "inputs": {}, "clock": { "channel": "time" }, "panels": { "p1": { "panel": "main" } }, "layout": { "kind": "panel", "id": "p1" } },
  "frame_index": 100,
  "tolerance": 1e-12,
  "expected": { "panels": { "p1": { "frame": "inertial", "layers": [] } } }
}
```

The runner calls `validate` and then `evaluate` with the `state` and the `frame_index` of the case, and it compares the result with `expected` as follows.

1. A number passes when it is within `tolerance` of the expected number, and any other value passes when it is equal.
2. A list passes when it has the length of the expected list and each entry passes.
3. Below a panel, an object passes when it has the keys of the expected object and no other key.
4. A shown panel that `expected` leaves out is not compared, and neither are the layers of a panel given without `layers`.
5. A layer written as `null` is not compared, while the list of layers must still have the same length.

The `source` of a case is where its numbers come from.

- `analytic` numbers are computed by `generate.py` from closed forms, in scenes small enough to check on paper.
- `pydylan` numbers are positions converted between frames by PyDyLAN, the Python module of the DyLAN astrodynamics library, one sample at a time.
  They are the cases of `broucke-mini`, whose files are committed as they are, since the PyDyLAN computation is private.
- `reference` numbers are recorded answers, for behavior that does not come from a dynamical model, i.e. the blend between samples, the trail, and the wrap of a periodic trajectory.
  They were computed by a second evaluator, written in NumPy and since removed, which agreed with the runtime on every case.
  `generate.py` keeps the recorded answers of these cases from the committed `cases.json`.

A scene from PyDyLAN stores float64 arrays, since float32 would round its positions far beyond the tolerance of a case.

## Rejections

A _rejection_ is a broken variant of the scene, or a broken state, that must be rejected.
Each entry of `rejections.json` is `{"name", "rule", "scene", "state", "frame_index"}`.

- `rule` is the name of the rule that the error must report.
- `scene` is a merge patch of `scene.tys`, in which objects are merged key by key, `null` deletes a key, and any other value replaces the old one.
  Without `scene`, the rejection breaks only the state or the frame index.
- `state` is the `initial` of the patched scene by default, and `frame_index` is 0 by default.

The runner checks that `validate` or `evaluate` throws a `TychoError` whose `rule` is the given rule.

## The link to pytycho

`generate.py` writes every scene but `broucke-mini` with pytycho.
`tests/test_corpus.py` runs it into a temporary directory and checks that pytycho writes the committed files, i.e. the same arrays, bytes, and documents.
Every `data.tyd` that pytycho writes is thus a file that the runtime reads in the conformance runner.
The same test checks every `scene.tys` against `../scene.schema.json`.
Run `python spec/conformance/generate.py` after a change of the corpus scenes.

## Containers

`containers/` holds two data containers, `encoded.tyd` and `raw.tyd`, with the same arrays of every dtype.
In `encoded.tyd`, the arrays are stored as pytycho stores them, with several chunks to an array and some arrays raw, and in `raw.tyd`, every array is stored raw.
A reader passes when every array of `encoded.tyd` decodes to the dtype, the shape, and the bytes of `raw.tyd`.
Bytes are compared, not values, so that a decoder that alters a NaN payload, a signed zero, or a subnormal number fails.
The checks are `tests/test_container.py` for pytycho and `web/test/container.test.ts` for the runtime.
