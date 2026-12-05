# Periodic orbits

pytycho and the runtime propagate periodic orbits of the circular restricted three-body problem (CR3BP).
A page can thus draw the orbits of a catalog that stores only the initial state and the period of each member, as the periodic orbit catalog of the [gallery](../gallery.md) does.
Every state is `x, y, z, vx, vy, vz` in the nondimensional rotating frame, with the primary and the secondary on the x axis at $-\mu$ and $1 - \mu$, respectively, where $\mu$ is the mass ratio.

| pytycho | Runtime | Use |
|---|---|---|
| `propagate` | `propagate` | A state propagated over a duration, with its samples |
| `derivative`, `jacobi` | `derivative`, `jacobi` | The equations of motion and the Jacobi constant |
| `monodromy` | `monodromy` | The state after one period and the monodromy matrix |
| `closure` | `closure` | How far the state after one period lies from the initial state |
| `is_candidate` | `isCandidate` | Whether an orbit is a [candidate](../glossary.md#candidate) |
| | `stabilityIndex` | The stability index of an orbit, from its monodromy matrix |
| | `librationPoints` | The five libration points of a mass ratio |
| `distance` | `distance` | How far apart two periodic orbits are |

## Propagation

A state is propagated with the 5(4) pair of [Dormand and Prince](<https://doi.org/10.1016/0771-050X(80)90013-3>) in adaptive steps.
The relative and the absolute tolerance are both `INTEGRATOR_TOLERANCE`, which is $10^{-12}$, unless they are given.
The error of a step is measured on the six entries of the state.
The size of a step is computed with sums, products, quotients, and square roots only, which are rounded in the same way on every machine.
pytycho and the runtime thus take the same steps and give the same states, closures, and monodromy matrices on every machine.

The samples are the initial state and the end of every step.
The number of samples is raised by `min_samples` and capped by `max_samples`, which the runtime calls `minSamples` and `maxSamples`.
Samples inside a step are then taken from the dense output of the pair, which is of order 4.
The last sample is always the state at the end of the last step.

## Orbits

A periodic orbit is given as a recipe or as its parts.
A recipe is a mapping with the keys `mass_ratio`, `state`, and `period`, and optionally `model`, which must then be `cr3bp/1`.
In pytycho, an orbit may also be the sequence `(state, period, mass_ratio)`.
In the runtime, it may also be the array `[state, period, massRatio]`.

## Closure and candidates

The closure of an orbit is the norm of its state after one period minus its initial state.
It is computed at the tolerance `CHECK_TOLERANCE`, which is $10^{-14}$.

An error of the integrator grows over one period by up to the Frobenius norm of the monodromy matrix, which exceeds $10^{8}$ for some orbits of the catalog.
The closure of an orbit is therefore compared with this norm.
An orbit is a candidate when its closure exceeds `CLOSURE_TOLERANCE`, which is $10^{-10}$, times this norm.

This norm is large for a long unstable arc, for a small arc beside a collinear point, and for an arc with a close approach to a body.
Such an arc may miss its initial state grossly and still close within this tolerance.
The closure of an orbit is therefore also compared with its [extent](../glossary.md#extent).
An orbit is a candidate when its closure exceeds `EXTENT_TOLERANCE`, which is $10^{-2}$, times its extent.
A state that does not move in floating point over its period has a closure and an extent of zero.
It is not a candidate.
An example is a state at rest at the origin with a mass ratio of 0.5, whose derivative is exactly zero.
A state at rest at a libration point that is computed for a real mass ratio, e.g. at L1 or L4 of the Earth–Moon system, drifts from the point.
It is a candidate.
An orbit that cannot be propagated over its period, e.g. through a body, is a candidate as well.
Whether an orbit is a candidate is computed when it is asked for, and never stored.

## Stability index and libration points

The stability index of an orbit is $\frac{1}{2}(|\lambda| + 1/|\lambda|)$, where $\lambda$ is the eigenvalue of the largest magnitude of its monodromy matrix.
It is 1 when every eigenvalue lies on the unit circle.
In the runtime, `stabilityIndex` computes it from the matrix that `monodromy` returns.
`librationPoints` gives the five libration points of a mass ratio as `[x, y, z]`, in the order L1 to L5.

## Distance

The distance of two orbits is infinite when their mass ratios differ.
Otherwise it is the larger of two numbers.
The first is the difference of the two periods.
The second is the distance of the initial state of one orbit from the propagated curve of the other, taken in both directions, and the smaller of the two is kept.
The distance from a curve is measured in all six entries of the state, hence in position and in velocity.

Two orbits are the same orbit when their distance is at most `SAME_ORBIT_TOLERANCE`, which is $10^{-9}$.
An orbit and the same orbit from another initial point on it are therefore the same orbit.
A northern halo orbit and its southern mirror image across the xy plane are not.
