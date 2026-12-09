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
