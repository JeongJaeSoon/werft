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

type PropertyOptions<Ts> = {
  runs?: number;
  examples?: Ts[];
  share?: { nth: number; of: number };
  /**
   * Where the daily job sets a time limit, this one instead: for a property
   * whose rare orders the job's limit would not reach.
   */
  dailyTimeLimitMs?: number;
};

/**
 * fc.assert on the fixed seed. A failure prints its seed, path and shrunk
 * counterexample; PROPERTY_SEED=<seed> PROPERTY_PATH=<path> replays it.
 * Examples run first, and `runs` values (times PROPERTY_RUNS_MULTIPLIER) are
 * generated after them, until PROPERTY_TIME_LIMIT_MS (a passing cut-off).
 * Under a time limit it prints how many values ran.
 *
 * A property too long for one test is split with `share`, the `nth` (from 1)
 * of `of` tests. `runs` stays the number of all of them together: every test
 * generates the same values, so each has to run its own part of them.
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
  const { nth, of } = options.share ?? { nth: 1, of: 1 };
  // fast-check counts examples in numRuns, and in a path.
  const all =
    (options.runs ?? 200) *
      (positiveIntFromEnv("PROPERTY_RUNS_MULTIPLIER", 4) ?? 1) +
    examples.length;
  const from = Math.floor((all * (nth - 1)) / of);
  const daily = positiveIntFromEnv("PROPERTY_TIME_LIMIT_MS", 7);
  const parameters = {
    ...(from === 0 ? {} : { path: String(from) }),
    ...replayFromEnv(),
    numRuns: Math.floor((all * nth) / of) - from,
    examples,
  };
  if (daily === undefined) return fc.assert(property, parameters);
  const limit = options.dailyTimeLimitMs ?? daily;
  // The limit passes what it never ran, so say how much did run.
  let ran = 0;
  const run = property.run.bind(property);
  property.run = (value) => {
    ran += 1;
    return run(value);
  };
  const say = () =>
    console.log(
      `property: ran ${ran} of ${parameters.numRuns} values (time limit ${limit} ms)`,
    );
  const result = fc.assert(property, {
    ...parameters,
    interruptAfterTimeLimit: limit,
  });
  if (result instanceof Promise) return result.finally(say);
  say();
}
