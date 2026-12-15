import {
  type LookAroundSourceKind,
  slackChannelSharingOf,
  type TaskProposalOutcome,
} from "@werft-ai/contracts";
import { ROUTINE_STOP_AFTER } from "./routine-stop.ts";

// When a look-around run counts as ignored and the routine stops for it,
// whether a run has anything new to look at, and where one may be set up.
// Pure.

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
  kind: LookAroundSourceKind;
  mark: string | null;
};

/**
 * Whether a run should look at all. It does on its first run, when it watches
 * a connector (no cheap mark tells a connector's change), and when any place
 * has no mark now, had none last run, or has another one.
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

/**
 * Where a look-around routine is set up. A channel is `conversations.info`'s,
 * as `slackChannelSharingOf` reads it.
 */
export type LookAroundPlace =
  | { kind: "channel"; channel: { is_ext_shared?: boolean | undefined } }
  | { kind: "direct_message" }
  | { kind: "thread" };

/**
 * Only a channel of the workspace's own organization: people of another one
 * never agreed to be watched for, and a direct message or a thread is not
 * offered yet.
 */
export function lookAroundPlaceAllowed(place: LookAroundPlace): boolean {
  switch (place.kind) {
    case "channel":
      return slackChannelSharingOf(place.channel) === "internal";
    case "direct_message":
    case "thread":
      return false;
  }
}
