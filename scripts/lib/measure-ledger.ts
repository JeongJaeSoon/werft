import { z } from "zod";

const kept = z.object({
  runs: z.number().int().nonnegative(),
  usd: z.number().nonnegative(),
});

/** The most one run may cost, so that one that goes astray leaves the rest. */
const RUN_USD = 0.75;
/** Too little to come to an answer with. */
const LEAST_USD = 0.05;

/**
 * What the runs of a real model have cost so far, in a file that outlives the
 * script. No run begins past `most`, whichever of its two is reached first.
 */
export async function measureLedger(
  path: string,
  most: { runs: number; usd: number },
) {
  const file = Bun.file(path);
  const spent = (await file.exists())
    ? kept.parse(await file.json())
    : { runs: 0, usd: 0 };
  const save = () => Bun.write(path, `${JSON.stringify(spent)}\n`);
  return {
    spent: spent as Readonly<typeof spent>,
    /** The next run's `maxBudgetUsd`, or null when it may not begin. */
    async begin(): Promise<number | null> {
      const budget = Math.min(RUN_USD, most.usd - spent.usd);
      if (spent.runs >= most.runs || budget < LEAST_USD) return null;
      // Counted whole until it ends: a script cut short has it as spent.
      spent.runs += 1;
      spent.usd += budget;
      await save();
      return budget;
    },
    /** `cost` null: the run did not say, and is left counted whole. */
    async end(budget: number, cost: number | null): Promise<void> {
      if (cost !== null) spent.usd += cost - budget;
      await save();
    },
  };
}
