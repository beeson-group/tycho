from __future__ import annotations

import numpy as np

LINES = 100
NODES = 3000
APART = 0.8
ROUNDS = 2
BLOCK_ROWS = 256


def evaluated(sum_: dict) -> np.ndarray:
    rows = np.arange(sum_["samples"]) - sum_["samples"] // 2
    fit = np.repeat(np.array([sum_["mean"]], dtype=float), sum_["samples"], axis=0)
    for rate, *cosine_and_sine in sum_["sines"]:
        cosine, sine = np.reshape(cosine_and_sine, (2, 3))
        fit += np.outer(np.cos(rate * rows), cosine) + np.outer(np.sin(rate * rows), sine)
    return fit


def frequencies(residual: np.ndarray, known: np.ndarray, count: int) -> np.ndarray:
    samples = len(residual)
    size = 1 << (int(np.ceil(np.log2(samples))) + 1)
    spectrum = (np.abs(np.fft.rfft(residual * np.hanning(samples)[:, None], size, axis=0)) ** 2).sum(axis=1)
    width = APART * size / samples

    def clear(rate: float) -> None:
        middle = rate * size / (2 * np.pi)
        spectrum[max(0, int(np.ceil(middle - width))) : int(middle + width) + 1] = 0

    for rate in known:
        clear(rate)
    found = []
    for _ in range(count):
        found.append(2 * np.pi * max(int(np.argmax(spectrum)), 0.5) / size)
        clear(found[-1])
    return np.array(found)


def summed(left: np.ndarray, right: np.ndarray) -> np.ndarray:
    return np.sum([left[row : row + BLOCK_ROWS].T @ right[row : row + BLOCK_ROWS] for row in range(0, len(left), BLOCK_ROWS)], axis=0)


def least_squares(matrix: np.ndarray, right: np.ndarray, smallest: float) -> np.ndarray:
    normal = summed(matrix, matrix)
    sizes = np.sqrt(np.diag(normal))[:, None]
    sizes[sizes == 0] = 1
    return np.linalg.lstsq(normal / (sizes * sizes.T), summed(matrix, right) / sizes, rcond=smallest**2)[0] / sizes


def weighted(rows: np.ndarray, positions: np.ndarray, rates: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    angles = np.outer(rows, rates)
    basis = np.hstack([np.ones((len(rows), 1)), np.cos(angles), np.sin(angles)])
    return basis, least_squares(basis, positions, 1e-5)


def refined(rows: np.ndarray, positions: np.ndarray, rates: np.ndarray, samples: int) -> np.ndarray:
    count = len(rates)
    basis, weights = weighted(rows, positions, rates)
    cosines, sines = basis[:, 1 : 1 + count, None], basis[:, 1 + count :, None]
    slopes = (rows / samples)[:, None, None] * (cosines * weights[1 + count :] - sines * weights[1 : 1 + count])
    slopes = slopes.reshape(len(rows), -1)
    slopes = (slopes - basis @ least_squares(basis, slopes, 1e-5)).reshape(-1, count, 3).transpose(0, 2, 1).reshape(-1, count)
    step = least_squares(slopes, (positions - basis @ weights).reshape(-1, 1), 1e-6)[:, 0] / samples
    return np.abs(rates + np.clip(step, -np.pi / samples, np.pi / samples))


def sum_of_sines(positions: np.ndarray, tolerance: float) -> dict:
    positions = np.asarray(positions, dtype=float)
    samples = len(positions)
    nodes = np.arange(min(samples, NODES)) + 0.5
    chosen = np.unique(np.round((samples - 1) * (1 - np.cos(np.pi * nodes / len(nodes))) / 2).astype(int))
    rates = np.zeros(0)
    sum_ = {"samples": samples, "mean": positions.mean(axis=0).tolist(), "sines": []}
    while (error := np.linalg.norm(residual := positions - evaluated(sum_), axis=1).max()) > tolerance:
        if len(rates) >= LINES:
            raise ValueError(f"a sum of {len(rates)} sines is {error:.3g} away from the positions, and {tolerance:.3g} is allowed")
        rates = np.append(rates, frequencies(residual, rates, max(1, len(rates) // 6)))
        for _ in range(ROUNDS):
            rates = refined(chosen - samples // 2, positions[chosen], rates, samples)
        weights = weighted(chosen - samples // 2, positions[chosen], rates)[1]
        lines = np.column_stack([rates, weights[1 : 1 + len(rates)], weights[1 + len(rates) :]])
        sum_ = {
            "samples": samples,
            "mean": [float(f"{x:.7g}") for x in weights[0]],
            "sines": [[float(f"{line[0]:.12g}"), *(float(f"{x:.6g}") for x in line[1:])] for line in lines],
        }
    return sum_
