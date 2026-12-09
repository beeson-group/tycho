export const MASS_RATIO_SHARE = 0.05;
export const DRAWN = ["system", "equilibrium-point", "periodic-orbit"];

const planetOf = (code) =>
  Number.isInteger(code) && code >= 1 && code <= 9 ? 100 * code + 99 : code;
const share = (mu, pair) => Math.abs(mu - pair.mu) / pair.mu;

export function codesOf(object) {
  const block = object.system ?? {};
  const own = object.kind === "system" ? object.recipe : {};
  const primary = block.primary_naif ?? own.primary;
  const secondary = block.secondary_naif ?? own.secondary;
  return primary === undefined || secondary === undefined
    ? null
    : [planetOf(primary), planetOf(secondary)];
}

export function pairOf(
  object,
  pairs,
  tycho,
  nameOf = (body) => body,
  kinds = DRAWN,
) {
  const refusal = tycho.objectRefusal(object, kinds);
  if (refusal !== null) return { refusal };
  const noun = `This ${tycho.kindNoun(object.kind)}`;
  const mu = object.recipe.mass_ratio;
  const codes = codesOf(object);
  if (codes !== null) {
    const pair = pairs.find(
      (p) => p.naif[0] === codes[0] && p.naif[1] === codes[1],
    );
    if (pair === undefined) {
      const { primary, secondary } = object.system ?? {};
      const bodies =
        primary !== undefined && secondary !== undefined
          ? ` ${primary} and ${secondary},`
          : "";
      return {
        refusal: `${noun} was computed for${bodies} a pair of bodies not shown on this page.`,
      };
    }
    if (share(mu, pair) > MASS_RATIO_SHARE)
      return {
        refusal: `${noun} was computed with a mass ratio more than 5% away from the one of ${nameOf(pair.primary)} and ${nameOf(pair.secondary)} on this page.`,
      };
    return { pair };
  }
  let best = null;
  for (const pair of pairs)
    if (
      share(mu, pair) <= MASS_RATIO_SHARE &&
      (best === null || share(mu, pair) < share(mu, best))
    )
      best = pair;
  if (best === null)
    return {
      refusal: `${noun} was computed with a mass ratio more than 5% away from the one of every pair of bodies on this page.`,
    };
  return { pair: best };
}
