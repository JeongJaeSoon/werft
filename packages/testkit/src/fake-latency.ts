// z of the 90th percentile of the standard normal.
const Z90 = 1.2815515655446004;

/**
 * What FAKE_MESSAGES_LATENCY asks of the fake Messages API: a delay before
 * every reply, drawn anew per request. Unset or empty is no delay, so a stack
 * that never names it answers as fast as before. `fixed:<ms>` is the same
 * delay each time; `lognormal:<p50 ms>:<p90 ms>` draws from the log-normal
 * with that median and 90th percentile. Anything else throws: a typo must not
 * pass for "no delay" in a load run.
 */
export function latencyFrom(
  spec: string | undefined,
  random: () => number = Math.random,
): (() => number) | undefined {
  if (spec === undefined || spec.trim() === "") return undefined;
  const [kind, ...args] = spec.trim().split(":");
  const values = args.map(Number);
  const valid = values.every((value) => Number.isFinite(value) && value >= 0);
  if (kind === "fixed" && values.length === 1 && valid) {
    const [ms = 0] = values;
    return () => ms;
  }
  if (kind === "lognormal" && values.length === 2 && valid) {
    const [p50 = 0, p90 = 0] = values;
    if (p50 > 0 && p90 >= p50) {
      const sigma = Math.log(p90 / p50) / Z90;
      return () => {
        // Box-Muller; 1 - random() keeps the log away from 0.
        const u = 1 - random();
        const normal =
          Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * random());
        return Math.round(p50 * Math.exp(sigma * normal));
      };
    }
  }
  throw new Error(
    `FAKE_MESSAGES_LATENCY must be fixed:<ms> or lognormal:<p50 ms>:<p90 ms> with p90 >= p50 > 0, not ${JSON.stringify(spec)}`,
  );
}
