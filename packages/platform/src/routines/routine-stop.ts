import type { RoutineRunReason } from "@werft-ai/contracts";

// When a routine stops itself, and when one run has used its token allowance.
// Pure.

/** Runs in a row that did not go through before the routine stops itself. */
export const ROUTINE_STOP_AFTER = 3;

/** How one scheduled time ended: run through, or skipped or failed and why. */
export type RoutineRunResult = "succeeded" | RoutineRunReason;

/**
 * Whether a skip counts toward stopping the routine. A server that was down,
 * a Slack that could not say who is in a channel or whether another
 * organization shares it, a guest in a channel no guest may read, instructions
 * that wait for a member, an agent whose budget is used up or was never set, a
 * provider that refuses the connection's key, or a message a run rests on
 * being deleted is not the routine's fault, and a
 * look-around run with nothing changed to look at did not fail: these neither
 * count nor clear the streak.
 */
export function countsTowardStop(reason: RoutineRunReason): boolean {
  switch (reason) {
    case "previous_run_open":
    case "failed":
    case "agent_stopped":
    case "no_agent_admin":
    case "place_unreachable":
    case "thread_work_stopped":
    case "channel_shared":
    case "source_unreadable":
    case "awaited_input":
      return true;
    case "budget_refused":
    case "budget_zero":
    case "provider_refused":
    case "server_down":
    case "membership_unconfirmed":
    case "guest_instructions":
    case "writer_unconfirmed":
    case "sharing_unconfirmed":
    case "channel_guests":
    case "unchanged":
    case "source_deleted":
      return false;
  }
}

/**
 * The streak after one more result, and whether the routine stops now: only
 * a result that counts stops it, so a routine whose streak already reached
 * the stop stays on through a server that was down.
 */
export function nextFailStreak(
  streak: number,
  result: RoutineRunResult,
): { streak: number; stop: boolean } {
  if (result === "succeeded") return { streak: 0, stop: false };
  if (!countsTowardStop(result)) return { streak, stop: false };
  const next = streak + 1;
  return { streak: next, stop: next >= ROUTINE_STOP_AFTER };
}

export type RunTokenUse = {
  /** The routine's per-run token allowance; null when it has none. */
  maxTokens: number | null;
  /** The session's provider tokens so far. */
  providerTokens: number;
  /** Where the session's heavy token use pause last counted from. */
  tokenPauseBase: number;
  /** The session's provider tokens when this run opened. */
  runStartTokens: number;
};

/**
 * Whether the run has used its allowance and should pause between turns.
 * It counts from the later of the run's start and the session's last pause,
 * so a person's line that resumes the pause buys another allowance.
 */
export function runTokenPauseDue(use: RunTokenUse): boolean {
  const { maxTokens } = use;
  if (maxTokens === null) return false;
  if (!Number.isSafeInteger(maxTokens) || maxTokens <= 0) {
    throw new Error(
      "routine run tokens: maxTokens must be a whole number above zero",
    );
  }
  const base = Math.max(use.tokenPauseBase, use.runStartTokens);
  return use.providerTokens - base >= maxTokens;
}

export type RunTokenRecord = {
  state: "open" | "ended" | "skipped" | "failed";
  /** The session's provider tokens when the run opened; null with no session. */
  startTokens: number | null;
  /** When it ended; null while open, or on a row ended before it was kept. */
  endTokens: number | null;
  /** The session's tokens now, read for an open run. */
  nowTokens: number | null;
};

/**
 * The tokens a run used, from its start to its end, or to now while it is
 * open. What a person spends in its thread after it ended is no run's. Null
 * when a value it needs is not there.
 */
export function runTokensUsed(run: RunTokenRecord): number | null {
  if (run.state === "skipped" || run.startTokens === null) return null;
  const until = run.state === "open" ? run.nowTokens : run.endTokens;
  return until === null ? null : until - run.startTokens;
}
