/**
 * Differences from the worker protocol baseline that do not break a worker of
 * that release, each with the test that shows why. A pull request lists its
 * own in worker-protocol-accepted/<ticket>.ts, whose default export is an
 * Accepted[] (docs/ci/release-fragments.md).
 *
 * Example: a field a control-host adds to a strict response object only for
 * workers that announce a capability the baseline worker cannot send, proved
 * by the gateway test that leaves it out without that capability.
 *
 * Refreshing the baseline turns entries stale; the command deletes the files
 * whose entries all are.
 */
import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { UNION_REFUSES } from "./schema-subset.ts";

export type Accepted = {
  /** The contract test's line, word for word. */
  problem: string;
  why: string;
  /** The repository path of the test. */
  proof: string;
};

const dir = join(import.meta.dir, "worker-protocol-accepted");
const files = existsSync(dir) ? readdirSync(dir).sort() : [];

export const ACCEPTED_BY_FILE: ReadonlyMap<string, readonly Accepted[]> =
  new Map(
    await Promise.all(
      files.map(
        async (file) =>
          [file, (await import(join(dir, file))).default] as const,
      ),
    ),
  );

const isUnion = (problem: string) => problem.endsWith(UNION_REFUSES);
const indent = (line: string) => line.search(/\S/);

/**
 * The problems no entry covers. A union's own line only introduces the lines
 * indented under it, so it is open while one of those is: two pull requests
 * that each add a field to one union need no entry in common.
 */
export function openProblems(
  problems: string[],
  entries: readonly Accepted[] = [...ACCEPTED_BY_FILE.values()].flat(),
): string[] {
  const accepted = new Set(entries.map((entry) => entry.problem));
  return problems.filter((line, at) => {
    if (!isUnion(line)) return !accepted.has(line);
    const rest = problems.slice(at + 1);
    const end = rest.findIndex((next) => indent(next) <= indent(line));
    const under = end === -1 ? rest : rest.slice(0, end);
    return (
      under.length === 0 ||
      under.some((next) => !isUnion(next) && !accepted.has(next))
    );
  });
}

/** Deletes the files whose differences are gone from `problems`; returns their names. */
export function deleteStale(problems: string[]): string[] {
  const stale = [...ACCEPTED_BY_FILE]
    .filter(([, entries]) =>
      entries.every(
        ({ problem }) => isUnion(problem) || !problems.includes(problem),
      ),
    )
    .map(([file]) => file);
  for (const file of stale) rmSync(join(dir, file));
  return stale;
}
