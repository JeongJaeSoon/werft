import type { z } from "zod";

// A task an agent proposes in a thread on its own. It starts only when a
// person starts it; until then it is open, and it ends started, expired, or
// withdrawn (its source message went away).

export type TaskProposalId = string & z.core.$brand<"TaskProposalId">;

export const TASK_PROPOSAL_STATE_VALUES = [
  "open",
  "started",
  "expired",
  "withdrawn",
] as const;
export type TaskProposalState = (typeof TASK_PROPOSAL_STATE_VALUES)[number];

/** What came of a proposal, recorded with no score. */
export const TASK_PROPOSAL_OUTCOME_VALUES = [
  "started",
  "ignored",
  "expired",
  "completed",
  "failed",
] as const;
export type TaskProposalOutcome = (typeof TASK_PROPOSAL_OUTCOME_VALUES)[number];

/**
 * What a press on a proposal's [Start] came to: the task started, or why not
 * (past its time, someone started it first, the presser may not ask for a
 * task here and was told why, or it cannot start now).
 */
export const TASK_PROPOSAL_START_RESULT_VALUES = [
  "started",
  "expired",
  "already_started",
  "refused",
  "unavailable",
] as const;
export type TaskProposalStartResult =
  (typeof TASK_PROPOSAL_START_RESULT_VALUES)[number];

/** How long a proposal stays open by default before it expires: 24 hours. */
export const TASK_PROPOSAL_OPEN_FOR_MS = 24 * 60 * 60 * 1000;
