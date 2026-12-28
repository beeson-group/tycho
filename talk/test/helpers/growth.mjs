import assert from 'node:assert/strict';

export const UNCLOSED = ['<!--', '<script>', '<script ', '<script src="', '<script src = ', '<img ', '<img a="x" ', "<img a='x' ", '<img "', '<div ', '<div a="x"', '<cite ', '<cite data-key="x" '];

const REPEATS = 10;
const LENGTHS = [5_000, 40_000];

export function assertLinear(read, tail, kept = '') {
  const [short, long] = LENGTHS.map((length) => {
    const text = kept + tail.repeat(Math.ceil(length / tail.length));
    let least = Infinity;
    for (let i = 0; i < REPEATS; i++) {
      const start = performance.now();
      read(text);
      least = Math.min(least, performance.now() - start);
    }
    return least;
  });
  const longer = LENGTHS[1] / LENGTHS[0];
  assert.ok(long < 3 * longer * short, `${tail} is read ${(long / short).toFixed(1)} times longer in a text that is ${longer} times longer`);
}
