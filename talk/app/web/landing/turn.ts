export type Turn = readonly [number, number, number, number, number, number, number, number, number];

export const product = (a: Turn, b: Turn) =>
  a.map((_, i) => [0, 1, 2].reduce((sum, k) => sum + a[3 * Math.floor(i / 3) + k] * b[3 * k + (i % 3)], 0)) as unknown as Turn;
const back = ([a, b, c, d, e, f, g, h, i]: Turn): Turn => [a, d, g, b, e, h, c, f, i];

export function facing([longitude, latitude]: [number, number]): Turn {
  const [c, s] = [Math.cos(longitude), Math.sin(longitude)],
    [u, v] = [Math.cos(latitude), Math.sin(latitude)];
  return product([c, 0, s, 0, 1, 0, -s, 0, c], [1, 0, 0, 0, u, v, 0, -v, u]);
}

export function between(from: Turn, to: Turn, share: number): Turn {
  const way = product(to, back(from)),
    axis = [way[7] - way[5], way[2] - way[6], way[3] - way[1]],
    length = Math.hypot(...axis);
  if (length < 1e-6) return share < 0.5 ? from : to;
  const angle = share * Math.atan2(length, way[0] + way[4] + way[8] - 1),
    [x, y, z] = axis.map((v) => v / length),
    [c, s] = [Math.cos(angle), Math.sin(angle)],
    k = 1 - c;
  return product(
    [
      k * x * x + c,
      k * x * y - s * z,
      k * x * z + s * y,
      k * x * y + s * z,
      k * y * y + c,
      k * y * z - s * x,
      k * x * z - s * y,
      k * y * z + s * x,
      k * z * z + c,
    ],
    from,
  );
}

export function apart(a: Turn, b: Turn): number {
  return Math.acos(Math.min(1, (a.reduce((sum, v, i) => sum + v * b[i], 0) - 1) / 2));
}
