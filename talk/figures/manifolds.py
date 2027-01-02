from pathlib import Path

import contourpy
import numpy as np
from scipy.integrate import solve_ivp
from scipy.optimize import brentq

MASS_RATIO = 1.215e-2
JACOBI_CONSTANT = 3.17
SCALE = 5000
TOLERANCE = 1.0
TRAJECTORIES = 70
OFFSET = 1e-5
RINGS = (-4.2, -3.6, -3.1, -2.75, -2.45, -2.2, -2.0, -1.85, -1.73, -1.65)
COLORS = {
    "light": (["#ebe7ef", "#e0d6f0", "#d5c6f2", "#cab6f3", "#c3a9f4"], "#a5a1a8", "#dc4c12", "#7433dd", "#141413"),
    "dark": (["#26232b", "#2b2140", "#2f1c55", "#2a1550", "#1f0f3d"], "#77737d", "#ff7a3d", "#a970ff", "#f2f2ef"),
}


def distances(x, y):
    return np.hypot(x + MASS_RATIO, y), np.hypot(x - 1 + MASS_RATIO, y)


def potential(x, y):
    rho1, rho2 = distances(x, y)
    return -0.5 * (x * x + y * y) - (1 - MASS_RATIO) / rho1 - MASS_RATIO / rho2


def motion(_, state):
    x, y, vx, vy = state
    rho1, rho2 = distances(x, y)
    primary, secondary = (1 - MASS_RATIO) / rho1**3, MASS_RATIO / rho2**3
    ax = 2 * vy + x - primary * (x + MASS_RATIO) - secondary * (x - 1 + MASS_RATIO)
    return [vx, vy, ax, -2 * vx + y - (primary + secondary) * y]


def jacobian(state):
    x, y = state[:2]
    rho1, rho2 = distances(x, y)
    a = 1 - (1 - MASS_RATIO) / rho1**3 - MASS_RATIO / rho2**3
    p, q = 3 * (1 - MASS_RATIO) / rho1**5, 3 * MASS_RATIO / rho2**5
    dx1, dx2 = x + MASS_RATIO, x - 1 + MASS_RATIO
    xy = (p * dx1 + q * dx2) * y
    return np.array([[0, 0, 1, 0], [0, 0, 0, 1], [a + p * dx1**2 + q * dx2**2, xy, 0, 2], [xy, a + (p + q) * y * y, -2, 0]])


def variational(t, z):
    return np.concatenate([motion(t, z[:4]), (jacobian(z[:4]) @ z[4:].reshape(4, 4)).ravel()])


def crossing(_, state):
    return state[1]


crossing.terminal = True
crossing.direction = -1


def half_period(x):
    vy = np.sqrt(-2 * potential(x, 0) - JACOBI_CONSTANT)
    r = solve_ivp(motion, [0, 6], [x, 1e-12, 0, vy], events=crossing, rtol=1e-11, atol=1e-12)
    return r.y_events[0][0][2], r.t_events[0][0], vy


def lyapunov_orbit():
    l1 = brentq(lambda x: motion(0, [x, 0, 0, 0])[2], 0.7, 0.95)
    last = None
    for x in np.linspace(l1 - 0.06, l1 - 0.002, 60):
        if -2 * potential(x, 0) <= JACOBI_CONSTANT:
            last = None
            continue
        vx = half_period(x)[0]
        if last and last[1] * vx < 0 and abs(vx) < 1 and abs(last[1]) < 1:
            x0 = brentq(lambda x: half_period(x)[0], last[0], x, xtol=1e-14)
            _, t, vy = half_period(x0)
            return solve_ivp(variational, [0, 2 * t], [x0, 0, 0, vy, *np.eye(4).ravel()], dense_output=True, rtol=1e-11, atol=1e-12)
        last = (x, vx)
    raise RuntimeError("the periodic orbit was not found")


def surface(_, state):
    rho1, rho2 = distances(*state[:2])
    return min(rho1 - 0.0166, rho2 - 0.0045)


surface.terminal = True


def manifold(orbit, direction, time):
    direction = direction if direction[0] > 0 else -direction
    for side, duration in ((1, 4.2), (-1, 5.0)):
        for t in np.linspace(0, orbit.t[-1], TRAJECTORIES, endpoint=False):
            z = orbit.sol(t)
            d = z[4:].reshape(4, 4) @ direction
            start = z[:4] + side * OFFSET * d / np.linalg.norm(d)
            r = solve_ivp(motion, [0, time * duration], start, events=surface, rtol=1e-9, atol=1e-10, dense_output=True)
            yield r.sol(np.linspace(0, r.t[-1], 1200))[:2].T


def simplified(points):
    keep = np.zeros(len(points), bool)
    keep[[0, -1]] = True
    parts = [(0, len(points) - 1)]
    while parts:
        a, b = parts.pop()
        if b - a < 2:
            continue
        p, d = points[a + 1 : b] - points[a], points[b] - points[a]
        length = np.hypot(*d)
        distance = np.hypot(*p.T) if length == 0 else abs(p[:, 0] * d[1] - p[:, 1] * d[0]) / length
        i = int(distance.argmax())
        if distance[i] > TOLERANCE:
            keep[a + 1 + i] = True
            parts += [(a, a + 1 + i), (a + 1 + i, b)]
    return points[keep]


def path(points, closed=False):
    p = np.round(simplified(np.asarray(points) * [SCALE, -SCALE])).astype(int)
    steps = np.diff(p, axis=0)
    return f"M{p[0][0]} {p[0][1]}l" + " ".join(f"{x}{'' if y < 0 else ' '}{y}" for x, y in steps) + ("z" if closed else "")


def contour(contours, value):
    return "".join(path(line, True) for line in contours.lines(value))


def blend(colors, t):
    at = t * (len(colors) - 1)
    i = min(int(at), len(colors) - 2)
    a, b = ([int(c[k : k + 2], 16) for k in (1, 3, 5)] for c in colors[i : i + 2])
    return "#" + "".join(f"{round(p + (q - p) * (at - i)):02x}" for p, q in zip(a, b, strict=True))


def main():
    grid = np.linspace(-3.2, 3.2, 3201)
    x, y = np.meshgrid(grid, grid)
    u = potential(x, y)
    contours = contourpy.contour_generator(x, y, u)
    levels = np.linspace(-JACOBI_CONSTANT / 2, u[np.hypot(x, y) > 0.5].max() + 1e-6, 15)[:-1]
    fills = [contour(contours, v) for v in levels]
    rings = "".join(contour(contours, v) for v in RINGS)
    orbit = lyapunov_orbit()
    values, vectors = np.linalg.eig(orbit.y[4:, -1].reshape(4, 4))
    unstable, stable = vectors[:, np.argmax(abs(values))].real, vectors[:, np.argmin(abs(values))].real
    unstable, stable = ("".join(path(p) for p in manifold(orbit, d, time)) for d, time in ((unstable, 1), (stable, -1)))
    loop = path(orbit.sol(np.linspace(0, orbit.t[-1], 400))[:2].T, True)
    for theme, (ramp, edge, orange, violet, text) in COLORS.items():
        shading = "".join(f'<path fill="{blend(ramp, (i / 13) ** 0.6)}" d="{d}"/>' for i, d in enumerate(fills))
        body = (
            f'<g id="region"><g fill-rule="evenodd">{shading}</g>'
            f'<path fill="none" stroke="{edge}" stroke-width="11" stroke-opacity=".53" d="{rings}"/>'
            f'<path fill="none" stroke="{edge}" stroke-width="46" d="{fills[0]}"/></g>'
            f'<g fill="none" stroke-width="9" stroke-linejoin="round" stroke-opacity=".75">'
            f'<path stroke="{orange}" d="{unstable}"/><path stroke="{violet}" d="{stable}"/></g>'
            f'<path fill="none" stroke="{text}" stroke-width="22" d="{loop}"/>'
            f'<circle cx="{-MASS_RATIO * SCALE:.0f}" r="83" fill="{text}"/><circle cx="{(1 - MASS_RATIO) * SCALE:.0f}" r="38" fill="{text}"/>'
        )
        svg = f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="-3150 -6200 14450 10850">{body}</svg>\n'
        Path(__file__).with_name(f"manifolds-{theme}.svg").write_text(svg)


if __name__ == "__main__":
    main()
