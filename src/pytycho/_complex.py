from __future__ import annotations

import cmath
import math
from functools import lru_cache

_LN2 = math.log(2.0)

ZETA_MAX_TERMS = 400
ZETA_POLE_RADIUS = 1e-4
ZETA_MAX_SUM = 1e12


@lru_cache(maxsize=8)
def zeta_weights(terms: int) -> tuple[float, ...]:
    a = 1.0
    partial = [a]
    for i in range(terms):
        a *= 4.0 * (terms + i) * (terms - i) / ((2.0 * i + 1.0) * (2.0 * i + 2.0))
        partial.append(partial[-1] + a)
    return tuple(1.0 - d / partial[terms] for d in partial[:terms])


def zeta(s: complex, terms: int) -> complex:
    if not 1 <= terms <= ZETA_MAX_TERMS:
        raise ValueError(f"zeta has terms {terms}, not from 1 to {ZETA_MAX_TERMS}")
    s = complex(s)
    acc = 0.0 + 0.0j
    try:
        denom = 1.0 - cmath.exp((1.0 - s) * _LN2)
        size = abs(denom)
    except OverflowError:
        denom, size = complex(math.inf), math.inf
    if size < ZETA_POLE_RADIUS:
        raise ValueError(f"zeta has no value at s = {s}, which is at or near a pole of the sum, where 1 - 2^(1 - s) is 0")
    try:
        top = 0.0
        for k, w in enumerate(zeta_weights(terms)):
            ln = math.log(k + 1.0)
            top += w * math.exp(-s.real * ln)
            acc += (w if k % 2 == 0 else -w) * cmath.exp(-s * ln)
        if math.isfinite(size) and top / size <= ZETA_MAX_SUM and cmath.isfinite(acc / denom):
            return acc / denom
    except (OverflowError, ValueError):
        pass
    raise ValueError(f"zeta has no value at s = {s}, where the sum or M(s) is not finite, or M(s) is above {ZETA_MAX_SUM:g}")


def line_samples(u0: float, v0: float, u1: float, v1: float, samples: int) -> list[tuple[float, float]]:
    return [(u0 + t * (u1 - u0), v0 + t * (v1 - v0)) for t in (i / (samples - 1) for i in range(samples))]


def region_samples(u0: float, u1: float, v0: float, v1: float, nu: int, nv: int) -> list[tuple[float, float]]:
    return [(u0 + (i / nu) * (u1 - u0), v0 + (j / nv) * (v1 - v0)) for j in range(nv + 1) for i in range(nu + 1)]
