import fc from "fast-check";

export { fc };

// Pull request runs all use this seed, so one commit always gets one verdict.
const FIXED_SEED = 20_261_203;

function replayFromEnv(): { seed: number; path?: string } {
  const seed = process.env.PROPERTY_SEED;
  const path = process.env.PROPERTY_PATH;
  if (seed === undefined || seed === "") {
    if (path !== undefined && path !== "") {
      throw new Error(
        "PROPERTY_PATH replays a failure only with its PROPERTY_SEED",
      );
    }
    return { seed: FIXED_SEED };
  }
  if (!/^-?\d+$/.test(seed) || !Number.isSafeInteger(Number(seed))) {
    throw new Error(`PROPERTY_SEED is not an integer: ${seed}`);
  }
  return path === undefined || path === ""
    ? { seed: Number(seed) }
    : { seed: Number(seed), path };
}

// The daily seed job (property-daily.yml) sets both: a factor on every
// property's runs, and a per-property time limit so that a database property
// stays under the timeout its test file gives it. Unset, a property runs
// exactly `runs` values with no time limit.
function positiveIntFromEnv(
  name: string,
  maxDigits: number,
): number | undefined {
  const value = process.env[name];
  if (value === undefined || value === "") return undefined;
  if (!new RegExp(`^[1-9]\\d{0,${maxDigits - 1}}$`).test(value)) {
    throw new Error(`${name} is not a positive integer: ${value}`);
  }
  return Number(value);
}

type PropertyOptions<Ts> = { runs?: number; examples?: Ts[] };

/**
 * fc.assert on the fixed seed. A failure prints its seed, path and shrunk
 * counterexample; PROPERTY_SEED=<seed> PROPERTY_PATH=<path> replays it.
 * Examples run first, and `runs` values (times PROPERTY_RUNS_MULTIPLIER) are
 * generated after them, until PROPERTY_TIME_LIMIT_MS (a passing cut-off).
 */
export function assertProperty<Ts>(
  property: fc.IProperty<Ts>,
  options?: PropertyOptions<Ts>,
): void;
export function assertProperty<Ts>(
  property: fc.IAsyncProperty<Ts>,
  options?: PropertyOptions<Ts>,
): Promise<void>;
export function assertProperty<Ts>(
  property: fc.IRawProperty<Ts>,
  options: PropertyOptions<Ts> = {},
): Promise<void> | void {
  const examples = options.examples ?? [];
  // fast-check counts examples in numRuns.
  const limit = positiveIntFromEnv("PROPERTY_TIME_LIMIT_MS", 7);
  return fc.assert(property, {
    ...replayFromEnv(),
    numRuns:
      (options.runs ?? 200) *
        (positiveIntFromEnv("PROPERTY_RUNS_MULTIPLIER", 4) ?? 1) +
      examples.length,
    examples,
    ...(limit === undefined ? {} : { interruptAfterTimeLimit: limit }),
  });
}
