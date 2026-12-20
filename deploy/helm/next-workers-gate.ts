// No imports: the helm job installs nothing, and render-check.ts reads this.

/**
 * Whether render-check runs the checks that run next-workers.jq. Without jq
 * on the PATH, which a bare bun image lacks, none of them can: CI (CI=true)
 * has jq and fails without it, anywhere else the run ends saying how many it
 * left out.
 */
export function nextWorkersGate(
  hasJq: boolean,
  ci: string | undefined,
  runs: number,
  errors: string[],
  skipped: string[],
): boolean {
  if (hasJq) return true;
  const left = `${runs} next-workers.jq runs`;
  if (ci === "true") {
    errors.push(`next-workers: jq is not on the PATH, and CI runs ${left}`);
  } else {
    skipped.push(`${left}: jq is not on the PATH`);
  }
  return false;
}
