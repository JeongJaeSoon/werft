// No imports: the helm job installs nothing, and render-check.ts reads this.

export type NextWorkersGate =
  | { run: true }
  | { error: string }
  | { skipped: string };

/**
 * What render-check does with the checks that run next-workers.jq. Without jq
 * on the PATH, which a bare bun image lacks, none of them can: CI (CI=true)
 * has jq and fails without it, anywhere else the run ends saying how many it
 * left out.
 */
export function nextWorkersGate(
  hasJq: boolean,
  ci: string | undefined,
  runs: number,
): NextWorkersGate {
  if (hasJq) return { run: true };
  const left = `${runs} next-workers.jq runs`;
  if (ci === "true") {
    return {
      error: `next-workers: jq is not on the PATH, and CI runs ${left}`,
    };
  }
  return { skipped: `${left}: jq is not on the PATH` };
}
