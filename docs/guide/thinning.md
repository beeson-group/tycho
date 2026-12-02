# Thinning

A propagated orbit often holds thousands of samples, most of which do not change the picture.
{meth}`TrajectorySet.thin <pytycho.TrajectorySet.thin>` keeps a subset of the stored samples of each trajectory and never interpolates, hence every sample on the page is still one that the producing library computed.
It returns, for each trajectory, the indices of the kept samples.

```python
kept = family.thin(480, frames=["rotating", "barycentric-inertial", "inertial-m2"])
```

## Count mode

`thin(n)` keeps at most `n` samples per trajectory, at equal steps of arclength.
In each frame of `frames`, by default the frame of the set, every step is measured relative to the extent of the set, i.e. the diagonal of its bounding box.
The largest of these relative lengths over the frames is taken for each step, hence a sample that matters in any frame is kept.
Each kept sample is the stored sample nearest to one of `n` evenly spaced points along this arclength, minus the forced samples.

Pass every frame in which the set is drawn.
A flyby that is a small loop in the rotating frame and a sharp turn in an inertial frame then stays resolved in both.

## Tolerance mode

`thin(tolerance=t)` runs the Douglas-Peucker algorithm, which simplifies a polyline by keeping the samples far from the segments between the kept ones.
A sample is dropped only when it lies within `t` times the extent of the set from the segment between its kept neighbors, in every frame of `frames`.

## Forced samples

The first and last samples of every trajectory are always kept, and so is every index in `keep`.
`keep` is a list of index lists, one per trajectory, or a function from the trajectory index to its list.
Use it for thrust switches, epochs, or any sample on which a readout must fall.
When there are more than `n` forced samples, all of them are kept.

## Rules

- Thin once, after the last `add`.
  A further `add` or `thin` on a thinned set raises {class}`~pytycho.SceneError`.
- The built-in channel `@index` counts stored samples (rule `index-channel`), hence a clock on `@index` moves through the kept samples.
- Clock channels must be strictly monotone along every trajectory, which thinning preserves.
  They are checked on the stored values, after thinning and after the cast to the stored dtype.
- At float32, the default dtype, a 3d sample costs 12 bytes, and each channel 4 more.
  {meth}`~pytycho.Scene.write_html` returns the size of every stored array.
