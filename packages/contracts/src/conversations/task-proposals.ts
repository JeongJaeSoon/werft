import { z } from "zod";
import { CONVERSATION_PROPOSAL_EFFECT_VALUES } from "../domain/task.ts";
import { agentIdSchema, sessionIdSchema } from "../shared/ids.ts";

// A task an agent proposes in a thread on its own. It starts only when a
// person starts it; until then it is open, and it ends started, expired, or
// withdrawn (its source message went away, or other work took its thread).

export type TaskProposalId = string & z.core.$brand<"TaskProposalId">;

export const TASK_PROPOSAL_STATE_VALUES = [
  "open",
  "started",
  "expired",
  "withdrawn",
] as const;
export type TaskProposalState = (typeof TASK_PROPOSAL_STATE_VALUES)[number];

/**
 * Where a proposal came from: a conversation turn in a thread, or a
 * look-around routine's run about one target of a place it watches.
 */
export const TASK_PROPOSAL_SOURCE_KIND_VALUES = [
  "conversation",
  "look_around",
] as const;
export type TaskProposalSourceKind =
  (typeof TASK_PROPOSAL_SOURCE_KIND_VALUES)[number];

/**
 * How much a look-around proposal matters beside its run's others, as the
 * run judged it: its run's list puts the most important first. There is no
 * count limit, only this order.
 */
export const LOOK_AROUND_IMPORTANCE_VALUES = ["high", "medium", "low"] as const;
export type LookAroundImportance =
  (typeof LOOK_AROUND_IMPORTANCE_VALUES)[number];

/**
 * Why a look-around proposal never went up in Slack: Slack did not take the
 * message. The rest are of a run that watched other channels, whose proposals
 * go in the agent's home channel alone: it has none, or is turned off there;
 * a guest or another organization is in it, or nobody could say; or it was
 * archived in Slack.
 */
export const LOOK_AROUND_UNPOSTED_REASON_VALUES = [
  "unposted",
  "no_home",
  "home_off",
  "home_outsiders",
  "home_unconfirmed",
  "home_archived",
] as const satisfies readonly TaskProposalWithdrawnReason[];
export type LookAroundUnpostedReason =
  (typeof LOOK_AROUND_UNPOSTED_REASON_VALUES)[number];

/**
 * Why a proposal was withdrawn: its source message was deleted, or work was
 * opened in its thread by another way than its [Start]; a look-around one's
 * issue or pull request was found gone, or closed after it was proposed, or
 * it never went up in Slack.
 */
export const TASK_PROPOSAL_WITHDRAWN_REASON_VALUES = [
  "source_deleted",
  "thread_work",
  "target_gone",
  "target_closed",
  "unposted",
  "no_home",
  "home_off",
  "home_outsiders",
  "home_unconfirmed",
  "home_archived",
] as const;
export type TaskProposalWithdrawnReason =
  (typeof TASK_PROPOSAL_WITHDRAWN_REASON_VALUES)[number];
/** What a look-around proposal's target alone withdraws it for. */
export type LookAroundWithdrawnReason = Extract<
  TaskProposalWithdrawnReason,
  "target_gone" | "target_closed"
>;

/** A look-around proposal's issue or pull request as read when proposed. */
export const LOOK_AROUND_TARGET_STATE_VALUES = ["open", "closed"] as const;
export type LookAroundTargetState =
  (typeof LOOK_AROUND_TARGET_STATE_VALUES)[number];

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

/** The results the console can name. */
export const taskProposalResultSchema = z.enum(TASK_PROPOSAL_OUTCOME_VALUES);

/**
 * A turn's proposal as the console shows it. `effect` is null until the
 * decision's effect ran; `state` is null when it posted no proposal. `result`
 * is null while the proposal is open, once it is withdrawn, and when there is
 * none. `id` names a posted proposal in a turn's own read; a list and an
 * older server leave it out.
 */
export const taskProposalViewSchema = z
  .object({
    id: z.uuid().optional(),
    effect: z.enum(CONVERSATION_PROPOSAL_EFFECT_VALUES).nullable(),
    state: z.enum(TASK_PROPOSAL_STATE_VALUES).nullable(),
    result: taskProposalResultSchema.nullable(),
  })
  .strict();
export type TaskProposalView = z.infer<typeof taskProposalViewSchema>;

export const taskProposalParamsSchema = z.object({
  id: agentIdSchema,
  proposal_id: z.uuid(),
});

/**
 * What a console press of a proposal's [Start] came to. `reason` is
 * `unlinked` when the person has no Slack account linked in the proposal's
 * team, so nothing was pressed; null otherwise. `session_id` is the session
 * the proposal opened, only for one who may read it: a server older than the
 * field, a session not open yet and one kept from the caller all leave it out.
 */
export const startTaskProposalResponseSchema = z
  .object({
    result: z.enum(TASK_PROPOSAL_START_RESULT_VALUES),
    reason: z.enum(["unlinked"]).nullable(),
    session_id: sessionIdSchema.optional(),
  })
  .strict();
export type StartTaskProposalResponse = z.infer<
  typeof startTaskProposalResponseSchema
>;

/** How long a proposal stays open by default before it expires: 24 hours. */
export const TASK_PROPOSAL_OPEN_FOR_MS = 24 * 60 * 60 * 1000;
