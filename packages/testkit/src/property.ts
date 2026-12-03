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

type PropertyOptions<Ts> = { runs?: number; examples?: Ts[] };

/**
 * fc.assert on the fixed seed. A failure prints its seed, path and shrunk
 * counterexample; PROPERTY_SEED=<seed> PROPERTY_PATH=<path> replays it.
 * Examples run first, and `runs` values are generated after them.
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
  return fc.assert(property, {
    ...replayFromEnv(),
    numRuns: (options.runs ?? 200) + examples.length,
    examples,
  });
}
