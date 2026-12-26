import { createHash } from "node:crypto";
import type {
  LookAroundSource,
  LookAroundSourceKind,
  TaskProposalOutcome,
} from "@werft-ai/contracts";
import { ROUTINE_STOP_AFTER } from "./routine-stop.ts";

// When a look-around run counts as ignored and the routine stops for it, and
// whether a run has anything new to look at. Pure.

/** Where one of a run's proposals stands: still open, withdrawn, or its result. */
export type LookAroundProposalStanding =
  | TaskProposalOutcome
  | "open"
  | "withdrawn";

/**
 * What a run's proposals came to: every one ignored, a person answered at
 * least one, not settled while one is open, or nothing to count (it proposed
 * nothing, or every proposal was withdrawn).
 */
export type LookAroundRunVerdict = "ignored" | "answered" | "pending" | "none";

export function lookAroundRunVerdict(
  proposals: readonly LookAroundProposalStanding[],
): LookAroundRunVerdict {
  const counted = proposals.filter((p) => p !== "withdrawn");
  if (counted.length === 0) return "none";
  if (counted.every((p) => p === "ignored")) return "ignored";
  if (counted.every((p) => p === "ignored" || p === "open")) return "pending";
  return "answered";
}

/**
 * Ignored runs in a row, read from the oldest of `runs` (those since the
 * routine last started or resumed), and whether the routine stops now. An
 * answered run clears the streak; a run with nothing to count neither counts
 * nor clears it. Reading stops at the first run not settled yet: what comes
 * after it is not in a row until it settles.
 */
export function lookAroundIgnoredStreak(
  runs: readonly LookAroundRunVerdict[],
): { streak: number; stop: boolean } {
  let streak = 0;
  for (const run of runs) {
    if (run === "pending") break;
    if (run === "ignored") streak += 1;
    if (run === "answered") streak = 0;
  }
  return { streak, stop: streak >= ROUTINE_STOP_AFTER };
}

/**
 * A place's cheap mark of change: the latest commit sha, when its issues,
 * pull requests or CI last changed, or when Werft last recorded work. Null
 * when it could not be read cheaply.
 */
export type LookAroundSourceMark = {
  sourceId: string;
  kind: LookAroundSourceKind | "routine";
  mark: string | null;
};

/**
 * The mark of what the routine is to look for and where, kept beside its
 * places': the first run after either was saved as another looks, though no
 * place changed. Its name and its times are no part of it.
 */
export function lookAroundRoutineMark(routine: {
  instructions: string;
  sources: readonly LookAroundSource[] | null;
}): LookAroundSourceMark {
  return {
    sourceId: "routine",
    kind: "routine",
    mark: createHash("sha256")
      .update(JSON.stringify([routine.instructions, routine.sources]))
      .digest("hex"),
  };
}

/**
 * Whether a run should look at all. It does on its first run, when it watches
 * a connector (no cheap mark tells a connector's change), and when any mark
 * is none now, was none last run, or is another one.
 */
export function lookAroundShouldOpen(input: {
  marks: readonly LookAroundSourceMark[];
  /** The last run's marks; null before the first run. */
  previous: readonly { sourceId: string; mark: string | null }[] | null;
}): boolean {
  if (input.previous === null) return true;
  const before = new Map(input.previous.map((p) => [p.sourceId, p.mark]));
  return input.marks.some(
    (m) =>
      m.kind === "connector" ||
      m.mark === null ||
      before.get(m.sourceId) !== m.mark,
  );
}
