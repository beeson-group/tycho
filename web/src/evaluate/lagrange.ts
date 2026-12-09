export const LAGRANGE_POINTS = 8;

const DENOMINATORS = [-5040, 720, -240, 144, -144, 240, -720, 5040];

export function lagrangeWindow(k: number, w: number, m: number, weights: Float64Array): number {
  const first = Math.min(Math.max(k - 3, 0), m - LAGRANGE_POINTS);
  const x = k - first + w;
  let left = 1;
  for (let j = 0; j < LAGRANGE_POINTS; j++) {
    weights[j] = left;
    left *= x - j;
  }
  let right = 1;
  for (let j = LAGRANGE_POINTS - 1; j >= 0; j--) {
    weights[j] = (weights[j]! * right) / DENOMINATORS[j]!;
    right *= x - j;
  }
  return first;
}

export function lagrangeRates(k: number, w: number, m: number, weights: Float64Array, rates: Float64Array): number {
  const first = lagrangeWindow(k, w, m, weights);
  const x = k - first + w;
  for (let j = 0; j < LAGRANGE_POINTS; j++) {
    let p = 1;
    let dp = 0;
    for (let i = 0; i < LAGRANGE_POINTS; i++) {
      if (i === j) continue;
      dp = dp * (x - i) + p;
      p *= x - i;
    }
    rates[j] = dp / DENOMINATORS[j]!;
  }
  return first;
}
