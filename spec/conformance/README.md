# Conformance corpus

Each case of the file `cases.json` is one call of `evaluate(scene, data, state, frameIndex)` that must return its `expected` value. A number passes within the case's `tolerance`. A list passes when its length matches and each entry passes, and an object below a panel passes only with the expected keys. A shown panel that `expected` leaves out, or a layer written as `null`, is not compared.

The file `rejections.json` lists scenes, as JSON merge patches of the scene document `scene.tys`, that `validate` or `evaluate` must reject with a `TychoError` of the given `rule`. The file `containers/encoded.tyd` must decode to the bytes of the file `containers/raw.tyd`, compared byte for byte.
