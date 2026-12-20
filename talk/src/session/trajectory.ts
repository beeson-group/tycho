export const TRAJECTORY_CALL = 'Beeson.trajectories';

export const NOT_TRAJECTORIES = `a trajectory file is copied only when its whole content is one call of ${TRAJECTORY_CALL} with JSON data`;

const space = (c: string | undefined): boolean => c !== undefined && /\s/.test(c);

export function trajectoryText(text: string): string | null {
  let start = 0;
  let end = text.length;
  while (start < end && space(text[start])) start++;
  while (end > start && space(text[end - 1])) end--;
  if (text[end - 1] === ';') end--;
  while (end > start && space(text[end - 1])) end--;
  if (!text.startsWith(TRAJECTORY_CALL, start)) return null;
  start += TRAJECTORY_CALL.length;
  while (start < end && space(text[start])) start++;
  if (text[start] !== '(' || text[end - 1] !== ')' || end - 1 <= start) return null;
  try {
    return `${TRAJECTORY_CALL}(${JSON.stringify(JSON.parse(text.slice(start + 1, end - 1)))});`;
  } catch {
    return null;
  }
}
