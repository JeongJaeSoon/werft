import { z } from "zod";
import { releaseLabelSchema } from "../agents/agents.ts";
import { securityLevelSchema } from "../agents/isolation.ts";
import {
  slackPermalinkSchema,
  slackStartChannelSchema,
  surfaceKindSchema,
} from "../agents/surfaces.ts";
import {
  BUDGET_OWNER_KIND_VALUES,
  budgetLinePercentSchema,
  SESSION_REFUSED_LIMIT_VALUES,
} from "../domain/budget.ts";
import { conversationIdSchema } from "../domain/conversation.ts";
import { costUsdSchema } from "../domain/cost.ts";
import { routineScheduleSchema } from "../domain/routine-schedule.ts";
import {
  PILED_SESSION_STATES,
  SESSION_STATE_REASON_VALUES,
  SESSION_STATE_VALUES,
  type SessionState,
} from "../domain/session-state.ts";
import { taskClosedReasonSchema } from "../domain/task.ts";
import { unconfirmedWorkSchema } from "../domain/unconfirmed-work.ts";
import {
  agentIdSchema,
  pageSchema,
  personSchema,
  photoUrlSchema,
  receiptIdSchema,
  requestIdSchema,
  revisionSchema,
  sessionIdSchema,
  sha256HexSchema,
  surfaceBindingIdSchema,
  timestampSchema,
  turnIdSchema,
  userIdSchema,
  workspaceLimitModeSchema,
} from "../shared/index.ts";
import {
  RUNTIME_KIND_OF_PROVIDER,
  RUNTIME_KIND_VALUES,
  RUNTIME_KINDS_WITH_AUTO_MODE,
  RUNTIME_KINDS_WITH_SKILLS,
  RUNTIME_SUBAGENT_TOOL,
  runtimeKindSchema,
} from "../shared/runtime-kind.ts";
import { ANSWERABLE_PENDING_REQUESTS_MAX } from "./pending.ts";
import { receiptStatusSchema } from "./receipt.ts";
import {
  sessionCarriedFromSchema,
  sessionCarryOnSchema,
} from "./session-carry.ts";

export {
  RUNTIME_KIND_OF_PROVIDER,
  RUNTIME_KIND_VALUES,
  RUNTIME_KINDS_WITH_AUTO_MODE,
  RUNTIME_KINDS_WITH_SKILLS,
  RUNTIME_SUBAGENT_TOOL,
  runtimeKindSchema,
};

export const SESSION_STATUS_VALUES = [
  "queued",
  "running",
  "needs_input",
  "idle",
  "failed",
  "stopped",
] as const;
export const ADMISSION_STATE_VALUES = [
  "active",
  "pausing",
  "paused",
  "resuming",
  "stopping",
  "stopped",
  "recovery_required",
  "closing",
  "closed",
] as const;
export const TURN_STATUS_VALUES = [
  "queued",
  "running",
  "needs_input",
  "completed",
  "failed",
  "interrupted",
  "cancelled",
  "outcome_unknown",
] as const;
export const TERMINAL_TURN_STATUS_VALUES = [
  "completed",
  "failed",
  "interrupted",
  "cancelled",
  "outcome_unknown",
] as const;
/** The rest of the turn statuses: waiting to run, or in flight. */
export const UNFINISHED_TURN_STATUSES = [
  "queued",
  "running",
  "needs_input",
] as const satisfies readonly (typeof TURN_STATUS_VALUES)[number][];
export const ATTEMPT_STATE_VALUES = [
  "allocated",
  "starting",
  "running",
  "draining",
  "exited",
  "lost",
] as const;
/** Typed as plain strings: callers test raw row states against it and pass it to `notInArray`. */
export const ENDED_ATTEMPT_STATES: string[] = [
  "exited",
  "lost",
] satisfies (typeof ATTEMPT_STATE_VALUES)[number][];
export const EXECUTION_STATE_VALUES = [
  "pending",
  "running",
  "suspended",
  "terminating",
  "terminated",
  "unknown",
] as const;
export const EXECUTION_BACKEND_VALUES = [
  "local_docker",
  "kubernetes",
  "lambda_microvm",
] as const;
export const PERMISSION_MODE_VALUES = [
  "default",
  "acceptEdits",
  "dontAsk",
  "plan",
  "bypassPermissions",
  "auto",
] as const;

/** What a session may be asked to do, each a route of its own. */
export const SESSION_ACTION_VALUES = [
  "message",
  "pause",
  "resume",
  "restart",
  "terminate",
  "abandon",
  "retry_restore",
  "start_fresh",
] as const;
export type SessionAction = (typeof SESSION_ACTION_VALUES)[number];

/**
 * How the last turn of a session ended that stopped before its first answer:
 * no worker took it, its worker was lost, it failed, or a person stopped it.
 */
export const STOPPED_BEFORE_ANSWER_REASONS = [
  "not_started",
  "outcome_unknown",
  "failed",
  "interrupted",
] as const;
export type StoppedBeforeAnswerReason =
  (typeof STOPPED_BEFORE_ANSWER_REASONS)[number];

export const sessionStatusSchema = z.enum(SESSION_STATUS_VALUES);
export const admissionStateSchema = z.enum(ADMISSION_STATE_VALUES);
export const turnStatusSchema = z.enum(TURN_STATUS_VALUES);
export const terminalTurnStatusSchema = z.enum(TERMINAL_TURN_STATUS_VALUES);
export const attemptStateSchema = z.enum(ATTEMPT_STATE_VALUES);
export const executionStateSchema = z.enum(EXECUTION_STATE_VALUES);
export const executionBackendSchema = z.enum(EXECUTION_BACKEND_VALUES);
export const permissionModeSchema = z.enum(PERMISSION_MODE_VALUES);

export const sessionRuntimeSchema = z.object({
  kind: runtimeKindSchema,
  version: z.string().min(1),
  connection_id: z.string().min(1).meta({
    description:
      "The provider connection the session's model is called through, as its agent settings named it.",
  }),
});
// The worker protocol carries the model in runtime_config instead.
export const sessionRuntimeViewSchema = sessionRuntimeSchema.extend({
  model: z.string().min(1).meta({
    description:
      "The model the session runs: the one named at create, or its agent settings' card model.",
  }),
  // Fixed with the session's spec: a later release does not change it.
  permission_mode: permissionModeSchema,
});
const runtimeCombinationSchema = z.object({
  engine: z.string().min(1),
  sdk_version: z.string().min(1),
  cli_version: z.string().min(1),
  profile_sha256: z.string().min(1),
});
// What the worker images actually ran, as checkpoints recorded it; `runtime`
// is what the release pinned.
export const sessionWorkerRuntimeSchema = z.object({
  first_image: z.string().min(1).nullable().meta({
    description:
      "The worker image pinned for the session's first launch, by digest where the backend resolves one. Null before the first launch, and on a session from before the record.",
  }),
  first: runtimeCombinationSchema.nullable().meta({
    description:
      "The runtime combination of the first checkpoint the session committed with one: the engine, its SDK and CLI versions, and the run settings' digest. Written once. Null before that checkpoint, and on a session from before the record.",
  }),
  checkpoint: runtimeCombinationSchema
    .extend({
      profile_digest_scheme: z.number().int().positive().meta({
        description:
          "How `profile_sha256` was computed. An image restores the checkpoint only when it has the same engine, SDK and CLI versions and still computes this scheme.",
      }),
    })
    .nullable()
    .meta({
      description:
        "The runtime combination of the checkpoint the session's next launch would restore, which the worker image it launches on has to match. Null when no checkpoint would be restored (none committed, or start_fresh retired it), and for a checkpoint committed before the combination was recorded.",
    }),
});
export const executionObservationSchema = z.object({
  backend: executionBackendSchema,
  state: executionStateSchema,
  observed_at: timestampSchema.nullable(),
});
// Why a pause has not reached its safe boundary once the drain deadline has
// passed: a turn still running, a turn waiting on a question or approval, a
// transcript mirror that lost entries, or a drain that ended with no committed
// checkpoint covering the last turn that ran. Showing it kills nothing;
// terminate is the caller's to choose.
export const PAUSE_BLOCKED_REASON_VALUES = [
  "long_turn",
  "pending_request",
  "mirror_error",
  "checkpoint_unavailable",
] as const;
export const pauseBlockedReasonSchema = z.enum(PAUSE_BLOCKED_REASON_VALUES);
// The same for a close, plus `execution_pending`: the worker has released
// and the execution has not been seen gone yet.
export const CLOSE_BLOCKED_REASON_VALUES = [
  ...PAUSE_BLOCKED_REASON_VALUES,
  "execution_pending",
] as const;
export const closeBlockedReasonSchema = z.enum(CLOSE_BLOCKED_REASON_VALUES);
export const TRANSCRIPT_LIMIT_REASON_VALUES = [
  "transcript_near_limit",
  "transcript_too_large",
  "transcript_part_too_large",
] as const;
export const sessionAttentionSchema = z.discriminatedUnion("code", [
  z.object({
    code: z.literal("PAUSE_BLOCKED"),
    reason: pauseBlockedReasonSchema,
  }),
  z.object({
    code: z.literal("CLOSE_BLOCKED"),
    reason: closeBlockedReasonSchema,
  }),
  // The session has spent SESSION_COST_LIMIT_USD or used SESSION_TOKEN_LIMIT
  // tokens, so no further turn is
  // dispatched; input is still queued. With budget_owner, the session's own
  // limit was not reached: the monthly budget account its calls are charged
  // to refused one (the requester's, `user`, the agent team's, `team`, or
  // the agent's own, `agent`).
  // With session_limit, what is stored is still under the session's limits:
  // a call's expected usage would have passed one (`spend`, its cost or
  // token limit), or the call named a model of unknown price, or an earlier
  // answer of the session did (`unknown_price_tokens`), so the call was
  // refused at its open. Either is told until a turn of the session
  // completes after it. With budget_short beside budget_owner, what the
  // account spent was under its line: only that call's reserved cost
  // (budget_reserve_cost_usd) went past what was left (budget_left_usd),
  // both amounts there only for who may read the agent's budget, the second
  // absent for an older refusal. budget_line_percent, beside the second, is
  // the share of the monthly budget it was left of: 100 for work someone
  // asked for, less for the agent's own. With budget_held beside it, other calls
  // held what the call needed until its wait ended: it goes once they end.
  // budget_time_zone, beside budget_owner, is the
  // installation's budget time zone whose next 1st lifts the refusal;
  // absent for a refusal kept before it was recorded, which lifts in UTC.
  // budget_lifts_on is that 1st, as a date in budget_time_zone; absent for
  // a refusal kept before it was recorded. With budget_zero, the agent has
  // no budget at all: no month lifts it, only an owner setting one.
  z.object({
    code: z.literal("BUDGET_EXCEEDED"),
    reason: z.string().min(1),
    budget_zero: z.literal(true).optional(),
    budget_owner: z.enum(BUDGET_OWNER_KIND_VALUES).optional(),
    budget_short: z.literal(true).optional(),
    budget_held: z.literal(true).optional(),
    budget_reserve_cost_usd: costUsdSchema.optional(),
    budget_left_usd: costUsdSchema.optional(),
    budget_line_percent: budgetLinePercentSchema.optional(),
    budget_time_zone: z.string().min(1).optional(),
    budget_lifts_on: z.iso.date().optional(),
    session_limit: z.enum(SESSION_REFUSED_LIMIT_VALUES).optional(),
  }),
  // A turn ran that no trusted checkpoint covers, so the next worker could
  // only start a new engine session without it. The session is
  // held in recovery_required (or cannot be resumed from stopped) until an
  // operator decides: start_fresh continues without that context, close
  // ends the session.
  z.object({
    code: z.literal("CONTEXT_GAP"),
    last_ran_turn_id: turnIdSchema,
    checkpointed_turn_id: turnIdSchema.nullable(),
  }),
  // The session's connection is disabled or gone, its model left the
  // connection's list, or its repository left the catalog, so no worker will
  // run it; a launch reserved for it fails the session with CATALOG_MISMATCH. Judged on every
  // read: restoring the pair or the settings clears it, and the next message
  // runs again.
  z.object({
    code: z.literal("CATALOG_MISMATCH"),
    reason: z.string().min(1),
  }),
  // Every worker image the installation lists for the session's engine is
  // retracted (runtime_retired), so its next launch has no image to take
  // and its messages wait. Judged on every read: listing an unretracted
  // image of that engine clears it. An engine with no image listed at all
  // reads CATALOG_MISMATCH instead, and a session whose checkpoint only a
  // retracted image restores is stopped and shows RESTORE_FAILED.
  z.object({
    code: z.literal("NO_WORKER_IMAGE"),
    reason: z.enum(["runtime_retired"]),
  }),
  // Workers claimed with the session's checkpoint kept ending before the
  // restore finished. While retry_at is set the next launch waits
  // for it; null means the limit was reached and the session is held in
  // recovery_required. A deterministic runtime mismatch stops after
  // the first launch with reason incompatible_checkpoint, and an engine
  // that lacks a feature the settings need after the first launch with
  // reason unsupported_features. What a worker said in its own words reads
  // worker_failed: the server log has them. A checkpoint only a retracted worker image
  // restores stops before any launch with reason runtime_retired. After the
  // cause is fixed, retry_restore tries the same checkpoint again; start_fresh
  // continues without it, close ends the session. A restore that succeeds
  // clears it. When a repository attached to the session cannot be read, the
  // reason is remote_base_refused and repository_id names it. An older API
  // leaves it out.
  z.object({
    code: z.literal("RESTORE_FAILED"),
    reason: z.string().min(1),
    failures: z.number().int().positive(),
    retry_at: timestampSchema.nullable(),
    repository_id: z.string().optional(),
  }),
  // The same for a session with no checkpoint to restore
  // workers kept ending before they were ready for input, while preparing
  // the workspace or starting the engine. An engine that lacks a feature
  // the settings need stops it after the first launch. At the limit
  // start_fresh launches again once the cause is fixed; close ends the session.
  z.object({
    code: z.literal("STARTUP_FAILED"),
    reason: z.string().min(1),
    failures: z.number().int().positive(),
    retry_at: timestampSchema.nullable(),
  }),
  // The session's checkpoint transcript is near the limit one checkpoint
  // may carry (transcript_near_limit: the last committed checkpoint is at
  // 80% of it or more), or past it (transcript_too_large, or
  // transcript_part_too_large for a single part). Past it the session takes
  // no new turn: completed turns and the last checkpoint stay, and
  // start_fresh or a new session goes on from there. transcript_bytes is the
  // last committed checkpoint's total; limit_bytes is the limit the reason
  // names (the part limit for transcript_part_too_large).
  z.object({
    code: z.literal("TRANSCRIPT_LIMIT"),
    reason: z.enum(TRANSCRIPT_LIMIT_REASON_VALUES),
    transcript_bytes: z.number().int().nonnegative().nullable(),
    limit_bytes: z.number().int().positive(),
  }),
  // A Slack message among the sources of one of the session's turns, its
  // own or one it inherited, was deleted. The turn running then finishes
  // and the session stops: it takes no message and does not resume, and
  // close is the only control left. It outranks every other attention.
  z.object({ code: z.literal("SOURCE_DELETED") }),
]);
export const sessionDurabilitySchema = z.object({
  last_transcript_persisted_at: timestampSchema.nullable(),
  checkpoint_committed_at: timestampSchema.nullable(),
  checkpoint_revision: revisionSchema.nullable(),
  last_completed_turn_id: turnIdSchema.nullable(),
  last_checkpointed_turn_id: turnIdSchema.nullable(),
  checkpoint_pending_reason: z.string().min(1).nullable(),
  // What keeps the work from being saved, where the reason has a cause:
  // `kind` is one of SAVE_BLOCK_KINDS or a later one, `unknown` where nobody
  // knows, and `path` the submodule or file it is about, null where there is
  // none or its name may not be shown. An older API leaves it out.
  checkpoint_pending_cause: z
    .object({ kind: z.string().min(1), path: z.string().nullable() })
    .nullable()
    .optional(),
  // A turn waits in line until the work before it is saved: it starts by
  // itself once a save lands. With no checkpoint_pending_reason that save is
  // still to be made. POST /v1/sessions/{id}/restart starts over without
  // waiting. An older API leaves it out.
  next_turn_waits_for_save: z.boolean().optional(),
  // The earlier revision the session was last restored from because the
  // checkpoint at checkpoint_revision was damaged. While set, the
  // session holds that revision's state and has lost what the newer ones
  // recorded; the next committed checkpoint clears it.
  checkpoint_fallback_revision: revisionSchema.nullable(),
  // The last turn whose context a start_fresh decision gave up: the engine
  // session running now began after it and does not remember it or anything
  // before. Null while the session has never been reset.
  context_reset_turn_id: turnIdSchema.nullable(),
});

const STATUS_PROJECTION =
  "While `admission_state` is `active`, what the session's turns say: running with one in flight, else queued with one waiting, else failed when the last turn that ran failed, else idle. A turn a person stopped leaves the session idle; how it ended is on the turn. A session whose model left its connection reads failed though input waits. needs_input is derived when read: a running session or turn with at least one pending request a client can still answer (open, unexpired, raised by the attempt that holds the turn), or an idle session whose turn was parked on requests still open (`input_wait.state: parked`). It returns to running as soon as none is left, whether by an answer, the worker settling the request, expiry or the attempt losing the session, with no change to updated_at. The event stream reports both edges as status events: needs_input right after the question that opened the wait, and the status read here once the wait ends — at the answer or settlement that ended it, or within one reconciler pass when nothing was written (expiry, a lost attempt).";

export const SESSION_TITLE_MAX_GRAPHEMES = 80;
// Bounds the input before it is segmented; a title never needs more.
export const SESSION_TITLE_MAX_CHARS = 1024;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Runs of whitespace, line breaks included, become one space; ends trimmed. */
export function normalizeSessionTitle(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

export function titleGraphemes(text: string): string[] {
  return Array.from(graphemes.segment(text), (part) => part.segment);
}

export const sessionTitleSchema = z
  .string()
  .max(SESSION_TITLE_MAX_CHARS)
  .refine((text) => normalizeSessionTitle(text) !== "", {
    message: "Title is empty once whitespace is collapsed",
  })
  .refine(
    (text) =>
      titleGraphemes(normalizeSessionTitle(text)).length <=
      SESSION_TITLE_MAX_GRAPHEMES,
    {
      message: `Title exceeds ${SESSION_TITLE_MAX_GRAPHEMES} characters`,
    },
  )
  .meta({
    description: `Stored with runs of whitespace and line breaks collapsed to one space and the ends trimmed; at most ${SESSION_TITLE_MAX_GRAPHEMES} characters (grapheme clusters) after that.`,
  });

export const sessionRepositorySchema = z.object({
  id: z.string().min(1).nullable().meta({
    description:
      "The catalog key, as `repository_id`. Null for a session created before the catalog existed.",
  }),
  full_name: z.string().min(1).nullable().meta({
    description:
      "A name to show: the path of the repository's http(s) URL without host, credentials, query or `.git` (`owner/name`, or `group/sub/name`), or else the catalog key; null when neither exists. Never the URL itself, which may embed a credential.",
  }),
  branch: z.string().min(1).meta({
    description:
      "The branch the session's workspace was cloned from. Not the branch a push writes to (`agent/<session-id>`).",
  }),
});

export const sessionAttachedRepositorySchema = z.object({
  id: z.string().min(1).meta({ description: "The catalog key." }),
  full_name: z.string().min(1).nullable().meta({
    description:
      "A name to show, chosen as `repository.full_name` is: the path of the catalog URL's http(s) address, or else the catalog key; null when the catalog no longer lists the repository.",
  }),
});

export const PAUSE_REASON_VALUES = [
  "awaiting_input",
  "emergency_stopped",
  "heavy_token_use",
] as const;
export const pauseReasonSchema = z.enum(PAUSE_REASON_VALUES);
/** Why a session's queued input has not started yet. */
export const SESSION_WAIT_REASON_VALUES = [
  "waiting_for_capacity",
  "waiting_for_slot",
  "waiting_after_slot_return",
  "waiting_for_isolation",
  "fetching_history",
] as const;
export const sessionWaitReasonSchema = z.enum(SESSION_WAIT_REASON_VALUES);
export type SessionWaitReason = z.infer<typeof sessionWaitReasonSchema>;
/** Where a wakeup the session's engine set for itself stands. */
export const SESSION_WAKEUP_STATE_VALUES = ["next", "paused"] as const;
export const sessionWakeupSchema = z.object({
  state: z.enum(SESSION_WAKEUP_STATE_VALUES),
  at: timestampSchema,
  set_at: timestampSchema.nullable().optional().meta({
    description:
      "When the notice that set `at` was written. Null when that notice is no longer there; absent from a server older than the field.",
  }),
  asked_by: personSchema.nullable().optional().meta({
    description:
      "The person whose turn the agent set `at` in, by their name now. Null when that turn came from a routine, an agent, a key or a Slack bot, or is unknown; absent from a server older than the field.",
  }),
});
export type SessionWakeup = z.infer<typeof sessionWakeupSchema>;
/** How far down the line a session's place is counted, at most. */
export const SESSION_WAIT_PLACE_COUNTED = 50;
export const sessionWaitPositionSchema = z
  .object({
    place: z.number().int().min(1).nullable().meta({
      description:
        "1 for the next to get a slot, in the order the scheduler hands them out. Null past `counted`.",
    }),
    counted: z.number().int().min(1),
  })
  .strict();
export const INPUT_WAIT_STATE_VALUES = [
  "waiting",
  "parking",
  "parked",
  "expired",
] as const;
export const inputWaitStateSchema = z.enum(INPUT_WAIT_STATE_VALUES);
export const PENDING_REQUEST_KIND_VALUES = ["permission", "question"] as const;
export type PendingRequestKind = (typeof PENDING_REQUEST_KIND_VALUES)[number];

export const inputWaitSchema = z
  .object({
    state: inputWaitStateSchema.meta({
      description:
        "`waiting`: a worker holds the turn open on the requests. `parking`: the platform is pausing the session to free its worker, and an answer can still reach the turn before it stops. `parked`: the turn stopped with its checkpoint and the session is paused; answering resumes it. `expired`: every request the parked turn waited on expired unanswered; the session stays paused until a person answers one, sends a message or resumes it.",
    }),
    since: timestampSchema.meta({
      description: "When the oldest of the requests was raised.",
    }),
    kinds: z.array(z.enum(PENDING_REQUEST_KIND_VALUES)).min(1),
    request_ids: z.array(requestIdSchema).min(1),
    park_at: timestampSchema.nullable().meta({
      description:
        "When the platform parks the turn if nobody answers: the earliest of the requests'. Null when none of them parks, so they wait for their worker until they expire.",
    }),
    expires_at: timestampSchema.meta({
      description:
        "When the earliest of the requests expires. An expired request is denied, unless its park still holds the session (`expired`).",
    }),
  })
  .strict();

export const SESSION_EXTENSION_SCOPE_VALUES = [
  "workspace",
  "agent",
  "session",
] as const;
export const sessionExtensionSchema = z
  .object({
    bundle_id: z.uuid(),
    name: z.string().min(1).meta({
      description:
        "The skill's workspace name when the session pinned it: an upload's name, or a repository skill's `<source>:<name>`. The engine shows its skill as `<plugin>:<skill>`, from the plugin name the bundle stored.",
    }),
    digest: sha256HexSchema,
    scope: z.enum(SESSION_EXTENSION_SCOPE_VALUES).meta({
      description:
        "The scope that put the bundle on the session: `workspace` or `agent` required it. `session` is only on a session created while a session's own request could turn an `optional` bundle on.",
    }),
  })
  .strict();
export type SessionExtension = z.infer<typeof sessionExtensionSchema>;

/**
 * Why a session was not pinned to its agent's active release at a turn
 * boundary, and so keeps running the release it holds.
 */
export const RELEASE_UNAPPLIED_REASONS = [
  "engine_changed",
  "connection_missing",
  "model_removed",
  "runtime_unshipped",
  "credential_unbound",
  "caller_limited",
  "spec_unverified",
  "skills_unresolved",
] as const;
export type ReleaseUnappliedReason = (typeof RELEASE_UNAPPLIED_REASONS)[number];

export const sessionSummarySchema = z.object({
  id: sessionIdSchema,
  routine_source: z
    .union([
      z.strictObject({
        id: z.uuid(),
        name: z.string().min(1),
        schedule_text: z.string().min(1).meta({
          description:
            "An English description of the routine's schedule in its own time zone.",
        }),
      }),
      z.strictObject({ withheld: z.literal(true) }),
    ])
    .nullable()
    .default(null)
    .optional()
    .meta({
      description:
        "The routine that opened the session. Returns `{ withheld: true }` if the caller cannot read it or it was deleted, and null for other sessions. Older servers may omit this field.",
    }),
  // Beside `routine_source`, whose strict shape an older web refuses to widen.
  routine_schedule: z
    .object({ schedule: routineScheduleSchema, time_zone: z.string().min(1) })
    .optional()
    .meta({
      description:
        "When the routine that opened the session runs, in its own time zone. Present only when `routine_source` names the routine, and absent from a server older than the field.",
    }),
  routine_deleted: z.boolean().optional().meta({
    description:
      "True when the routine that opened the session was deleted and the caller may read its agent; `routine_source` is then `{ withheld: true }`. Absent otherwise.",
  }),
  // Defaults so a reader ahead of its server, during a rollout, reads a
  // summary from before titles as having none.
  title: z
    .string()
    .min(1)
    .nullable()
    .default(null)
    .meta({
      description: `The session's name: the \`title\` it was created or renamed with, or else one derived from its first message (the people and channels a Slack message names left out, whitespace collapsed, cut to ${SESSION_TITLE_MAX_GRAPHEMES} characters with a trailing ellipsis). Null for sessions created before titles existed and for a first message that says nothing beside those names. A session a routine opened is named after the routine: until a person renames it, a caller who may not read that routine gets null and does not find the session by it.`,
    }),
  title_deleted_at: timestampSchema.nullable().default(null).meta({
    description:
      "When Slack deleted the message a derived or generated `title` came from (the first turn's instruction). Set, `title` is null and the session is not found by its words. A title a person gave is kept. Null otherwise, and from a server before the field.",
  }),
  // The three below default to null for the same rollout reason as title.
  agent: z
    .object({
      id: agentIdSchema,
      name: z.string().min(1),
      // Null from a server before the field, for the rollout reason above.
      settings_label: releaseLabelSchema.nullable().default(null),
      // Null from a server before the field, for the same rollout reason.
      settings_is_active: z.boolean().nullable().default(null),
      // Null from a server before the field, for the same rollout reason.
      settings_unapplied_reason: z
        .enum(RELEASE_UNAPPLIED_REASONS)
        .nullable()
        .default(null),
      // Null from a server before the field, for the same rollout reason.
      archived: z.boolean().nullable().default(null),
    })
    .nullable()
    .default(null)
    .meta({
      description:
        "The agent the session was created for and the settings it is pinned to: `settings_label` is their label (the Asia/Seoul second they were made, as `2026-10-30_14:30:28`, with `-2`, `-3`, … for later settings of the agent in the same second), `settings_is_active` whether they are the agent's active settings when read (false while it has none; a session not started as a preview is pinned to the active settings at its next turn), `settings_unapplied_reason` why the session's last turn boundary could not pin it to the active settings and their skills, so it keeps the settings and skills it holds (null when nothing held it back; `skills_unresolved` may come while `settings_is_active` is true), `archived` whether the agent is archived when read (an archived agent runs no new session; its past sessions keep their agent). `name` is the agent's name now, not when the session started. Null for an old session created without an agent.",
    }),
  preview: z.boolean().default(false).meta({
    description:
      "True for a preview session: started with `preview: true` by an agent's manager to try settings before publishing them. Fixed at create. False from a server older than the field.",
  }),
  agent_hidden: z.boolean().default(false).meta({
    description:
      "True when the session has an agent the caller may not use (for a Slack guest, one they are neither a manager of nor in the managing team or an additional team of): `agent` is then null, as are the agent's name and id everywhere else in this session, in usage and in the inbox. The session itself is shown as shared. False otherwise, including a session with no agent.",
  }),
  created_by: personSchema.nullable().default(null).meta({
    description:
      "Who started the session: the signed-in person, or for an API key the person who created the key. It stays the same when the session's requester changes, as older releases allowed. Null for sessions from before people were recorded and for a key with no creator.",
  }),
  channel: surfaceKindSchema.nullable().default(null).meta({
    description:
      "Where the request that created the session came from: `web` for the console, `api` for an API key, `slack` for a chat surface. Null for an older session whose creating request cannot be told from what was recorded.",
  }),
  slack_permalink: slackPermalinkSchema.nullable().default(null).meta({
    description:
      "The Slack message that started the session, as the link Slack gave for it (`chat.getPermalink`); it opens only for someone who can read that message in Slack. Null for a session not started from Slack, one from before links were kept, or when Slack did not give a link, and for a session of a private channel the caller cannot see.",
  }),
  slack_channel: slackStartChannelSchema.nullable().default(null).meta({
    description:
      "The Slack channel that started the session. `name` is the channel's name for a public channel, and for a private one only when the caller is a member of it; otherwise null with `is_private` true. `is_private` is also true when Slack could not say what the channel is. Null for a session not started from Slack, when the channel is not known, or for a session of a private channel the caller cannot see. Absent from a server older than the field.",
  }),
  revision: revisionSchema,
  admission_state: admissionStateSchema,
  status: sessionStatusSchema.meta({ description: STATUS_PROJECTION }),
  state: z.enum(SESSION_STATE_VALUES).optional().meta({
    description:
      "What the session is at, in the one word every screen and Slack show, judged from `admission_state`, `status` and the fields beside them. The first that holds, in this order: `ended` (it takes no more messages and its worker is gone), `ending` (it was ended, with its last save still to come), `stopping`, `stopped` (a person stopped or paused it, or an emergency stop holds), `resuming`, `needs_approval`, `needs_input`, `needs_look` (its last turn failed, or its saved workspace could not be opened), `cut_off` (its last turn was cut off partway), `background` (no turn is open, and work the last one started still runs), `idle`, `queued`, `running`. Absent from a server older than the field.",
  }),
  state_reason: z.enum(SESSION_STATE_REASON_VALUES).nullable().optional().meta({
    description:
      "Why it is at `state`, where the state alone does not say: of `ended`, `pr_merged` or `unfinished` (as `closed_unfinished`); of `needs_look`, `turn_failed` or `workspace_unopened`; of `queued`, `waiting_for_slot`. Null otherwise. Absent from a server older than the field.",
  }),
  awaiting: z.array(z.enum(PENDING_REQUEST_KIND_VALUES)).optional().meta({
    description:
      "While `status` is `needs_input`, the kinds of request it waits on: `permission`, `question` or both. Empty otherwise. Absent from a server older than the field.",
  }),
  // Optional, so a summary from an older server parses; the detail carries
  // the whole wait.
  input_wait: inputWaitSchema
    .pick({ state: true, since: true })
    .partial({ since: true })
    .nullable()
    .optional()
    .meta({
      description:
        "Which stage the session's wait for an answer is in, and `since` when the oldest of its requests was raised; null when it waits on none. `GET /v1/sessions/{id}` says what it waits on. Absent from a server older than the field, as is `since`.",
    }),
  wait_reason: sessionWaitReasonSchema.nullable().optional().meta({
    description:
      "Why the session's queued input has not started: `waiting_for_capacity` while its worker waits for room (on Kubernetes, a Pod marked Unschedulable; on Docker, no worker network free); the input waits however long that lasts and never fails for it. `waiting_for_slot` while it waits in line for an execution slot; `waiting_after_slot_return` while it does so again after its worker gave its slot back with input queued, to another owner or after 15 minutes with no node for its Pod; `waiting_for_isolation` while it is held because the installation cannot run the lowest isolation level it requires; `fetching_history` while its worker, which restores the session, takes long to fetch the history from the session's repositories again. Null otherwise, also when it could not be launched anyway. Absent from a server older than the field.",
  }),
  waiting_since: timestampSchema.nullable().optional().meta({
    description:
      "When the wait `wait_reason` names began; null with it. Absent from a server older than the field.",
  }),
  // What the session's spec runs, or null for a session without one (a
  // legacy row). Never an estimate.
  runtime: sessionRuntimeViewSchema.nullable(),
  model: z.string().min(1).nullable().meta({
    description:
      "The model the session was created to run: the one named at create, else the agent settings' card model. Null for a session from before the field.",
  }),
  // Catalog key only. Sessions created before the catalog existed (M0
  // legacy rows) carry no key and surface null; the stored repo URL is
  // never exposed because it may embed credentials.
  repository_id: z.string().min(1).nullable(),
  // Defaults like title, so a reader ahead of its server reads none.
  repository: sessionRepositorySchema.nullable().default(null).meta({
    description:
      "The repository the session was created against, as the session recorded it then: a later catalog change or removal does not alter it. Null for a session created without a repository.",
  }),
  attached_repository_ids: z
    .array(z.string().min(1))
    .nullable()
    .optional()
    .meta({
      description:
        "The catalog repositories besides `repository_id` the session works on: those it was created with (`attached_repository_ids` at create) and those its agent attached since with `attach_repository`. The session reaches only those of them its agent settings' GitHub settings still list. Null on a session that attaches none (no agent settings), and on one created before an omitted list meant `[]`: every repository those settings list, besides its own, is reachable. Absent from a server older than the field.",
    }),
  attached_repositories: z
    .array(sessionAttachedRepositorySchema)
    .optional()
    .meta({
      description:
        "`attached_repository_ids` with a name for each, in id order. `[]` is a session confirmed to attach none; absent when the server cannot tell (a server older than the field, or a session whose `attached_repository_ids` is null, where the repositories of its agent settings may be reachable).",
    }),
  extensions: z.array(sessionExtensionSchema).nullable().optional().meta({
    description:
      "The extension bundles the session runs with, resolved once when it was created: later changes to the workspace's or agent's bundles do not reach it. `[]` is a session that runs with none. Null on a session created before extensions; absent from a server older than the field.",
  }),
  current_turn_id: turnIdSchema.nullable(),
  queued_turn_count: z.number().int().nonnegative(),
  turn_time_ms: z.number().int().nonnegative().default(0).meta({
    description:
      "How long the session's finished turns ran, in milliseconds: the sum of each turn's end minus its start. Time spent idle between turns, waiting for an answer or paused is not counted, and neither is a turn still running. Absent from a server older than the field.",
  }),
  last_turn_cut_off: z.boolean().default(false).meta({
    description:
      "True when the session's last turn was cut off partway and no turn follows it yet, the platform's own run of it again included: its worker lost the session (`terminal_reason: worker_ownership_lost`), went away with no stop asked of it (`worker_gone`) or could not reach the object store (`storage_unavailable`), an owner emergency-stopped the agent in its Slack channel (`emergency_stopped`) or hid its conversation, brought back since (`conversation_hidden`), or a server shutdown stopped it (`worker_drained`) after repeated shutdowns had let no tool finish, so the session waits for a person (its stream says `turn_drain_held`). A shutdown stop that a new turn carries on is not one. The session goes on from its last checkpoint with its next input or, for every case but the shutdown one, `POST /v1/sessions/{id}/turns/{turn_id}/continue`. `state` reads `cut_off` for an `idle` session with this set. False otherwise, and from a server older than the field.",
  }),
  closed_unfinished: z.boolean().optional().meta({
    description:
      "True on a `closed` session whose task its own rules closed (its pull requests or its time rules) when it had failed or waited on a recovery decision: `status` reads `stopped` all the same, and `?status=` and the counts take it as that. `state` reads `ended` and `state_reason` `unfinished`. False for any other session, one a person closed included, and for one closed before the server kept this. Absent from a server older than the field.",
  }),
  wakeup: sessionWakeupSchema.nullable().optional().meta({
    description:
      "A wakeup the session's agent set for itself to check back later, read from its latest worker. `next`: one is still set and that worker is running; `at` is the earliest still set. `paused`: one went without running: that worker ended with it still set (`at` is the earliest such), or the worker said it dropped one (when the session goes idle, a person stopped its turn, its budget ran out, …) and no turn started since (`at` is the one dropped). Sending the session a message goes on from there; a wakeup is not carried to a new worker. Null when none is set or was dropped, for a closed session, and once those records were archived. Absent from a server older than the field.",
  }),
  termination: z
    .object({ at: timestampSchema, reason: z.string().min(1) })
    .strict()
    .nullable()
    .optional()
    .meta({
      description:
        "When an owner stopped the session through `POST /v1/workspace/sessions/{id}/terminate`, and the `justification` they gave (the stop's reason, which its `status` event already carries); not who. Such a session is not resumed and takes no `start_fresh` (403 FORBIDDEN, `details.reason_code` `terminated`): its requester goes on in a new session. Null otherwise, and for a session an owner stopped before the field. Absent from a server older than the field.",
    }),
  execution_revocation: z
    .object({
      at: timestampSchema,
      by: z.enum(["owner", "operator"]).nullable(),
      reason: z.string(),
      execution_gone: z.boolean(),
    })
    .strict()
    .nullable()
    .optional()
    .meta({
      description:
        "Set while an emergency stop of this one session holds (`POST /v1/workspace/sessions/{id}/execution-revocation`): when it was stopped and why, not who. `by` is `owner`,`operator` for a stop an earlier release's server command made, or null when that was not recorded. `reason` is one of that request's values, or the words written for a stop made before those values; it is empty once the session's content was cleaned up. The session takes no message and is not resumed until an owner lifts the stop, which works once `execution_gone` is true: the run it stopped was seen to end. Null otherwise. Absent from a server older than the field.",
    }),
  pause_reason: pauseReasonSchema.nullable().optional().meta({
    description:
      "Why the platform paused the session: `awaiting_input` while it is `pausing` or `paused` because its turn was parked on requests nobody answered; `emergency_stopped` when an owner emergency-stopped its agent, or its agent in its Slack channel (it resumes only once the agent, or the channel, is on again); `heavy_token_use` when a session that counts no cost (its model's calls are unmetered) used another 10,000,000 provider tokens since it was last paused for it, or when a routine run open in the session used the tokens its routine allows one run (`run_token_max`) since the later of the run's start and that last pause, between turns: a person's message (on the web, on Slack or on their own personal key) or a resume carries it on, while a bot's or an agent key's message is only queued; past the session token limit only an owner raising the limit lets it carry on. Null for a pause someone asked for, including one that took a park over, and for every other admission state. Absent from a server older than the field.",
  }),
  parent_conversation_id: conversationIdSchema.nullable().optional().meta({
    description:
      "The conversation whose turn opened the session as a task, or null: for a session no conversation opened, and for a caller who may not see that conversation. Absent from a server older than the field.",
  }),
  cost_usd: costUsdSchema.optional().meta({
    description:
      "What the session has cost so far. Told to whoever started it, its agent's managers, managing team and additional teams, and workspace owners; absent for anyone else, and from a server older than the field.",
  }),
  asked_person: z.boolean().optional().meta({
    description:
      "Whether the session asked a person for a permission or an answer since `finished_since`. Present only in a list read with it.",
  }),
  last_event_at: timestampSchema.nullable(),
  created_at: timestampSchema,
  updated_at: timestampSchema,
});
/** Who closed a task, by kind only: never a person's name or id. */
export const TASK_CLOSED_BY_VALUES = [
  "requester",
  "pull_request_event",
  "idle_rule",
  "operator",
] as const;
/** The time rule a task's estimated close comes from. */
export const TASK_CLOSE_RULE_VALUES = ["idle", "quiet_after_limit"] as const;

const positiveInt = z.number().int().positive();
const nonnegativeInt = z.number().int().nonnegative();

export const sessionTaskSchema = z.object({
  closing: z
    .object({
      event_rules: z.boolean(),
      idle_days: positiveInt,
      quiet_after_limit_days: positiveInt,
    })
    .meta({
      description:
        "The closing rules the task was opened under, fixed then: `event_rules`, whether its pull requests close it: one merged (`completed`), or one closed unmerged with none merged and none left open (`cancelled`), counting, for a session handed to a task from a DM, only those merged or closed at or after the hand-off; `idle_days`, the days without activity after which it is set aside; `quiet_after_limit_days`, the same once it reached `limits`.",
    }),
  limits: z.object({ turns: positiveInt, hours: positiveInt }).nullable().meta({
    description:
      "The limits the task works within: its turns, and the hours they ran. Null until the agent interpreted the request.",
  }),
  turns: nonnegativeInt.meta({
    description: "The task's turns, as its limits count them.",
  }),
  worked_ms: nonnegativeInt.meta({
    description:
      "How long its turns ran, in milliseconds, as its limits count it.",
  }),
  limits_reached: z.boolean().meta({
    description:
      "Whether `turns` or `worked_ms` reached `limits`, so `quiet_after_limit_days` applies; it does not to a task waiting on a recovery decision (`recovery_required`), which gets its full `idle_days`.",
  }),
  last_activity_at: timestampSchema.meta({
    description:
      "The task's last activity on the clock its time rules read: its creation, a turn queued, started or ended, a request answered, an input taken into its thread's topic, or a person's post in its thread (through its open link).",
  }),
  estimated_close_at: timestampSchema.nullable().meta({
    description:
      "When its time rules come due, from `last_activity_at`, so new activity moves it later: it is set aside then, or, waiting on a recovery decision (`recovery_required`), closed as `abandoned` on its `idle_days` alone. A turn queued or running (but for input queued behind a recovery decision), or a session they cannot act on yet, holds it off. Null on a task set aside, closing or closed, and on one in a state they do not judge (`pausing`, `stopping`, `resuming`).",
  }),
  estimated_close_rule: z.enum(TASK_CLOSE_RULE_VALUES).nullable().meta({
    description:
      "The rule `estimated_close_at` comes from: `idle` (`idle_days`) or `quiet_after_limit` (`quiet_after_limit_days`). Null when it is.",
  }),
  dormant_since: timestampSchema.nullable().optional().meta({
    description:
      "When its time rules set it aside: open, its workspace reclaimable. A turn queued clears it. Null otherwise; absent on an older server.",
  }),
  closed_reason: taskClosedReasonSchema.nullable().meta({
    description:
      "Why the task closed: `completed`, `cancelled`, `failed` or `abandoned`. Null while it is open, while a close drains, and when the close gave no reason, as a person's through the API does.",
  }),
  closed_by: z.enum(TASK_CLOSED_BY_VALUES).nullable().meta({
    description:
      "Who closed it, by kind: `requester` (a person who may control the session), `pull_request_event`, `idle_rule` (its time rules) or `operator`. Null until it is closed, and when the close's record does not say.",
  }),
  closed_at: timestampSchema.nullable().optional().meta({
    description:
      "When the task closed: the time `closed_reason` was recorded. Null while it is open, and for a task that closed before the server kept the time; absent on an older server.",
  }),
});
export type SessionTask = z.infer<typeof sessionTaskSchema>;
export type TaskClosedBy = (typeof TASK_CLOSED_BY_VALUES)[number];

/** What a session's work may wait on a person for. */
export const SESSION_PROGRESS_WAIT_VALUES = [
  "question",
  "permission",
  "pr_review",
] as const;
export type SessionProgressWait = (typeof SESSION_PROGRESS_WAIT_VALUES)[number];
export const isSessionProgressWait = (
  value: string | undefined,
): value is SessionProgressWait =>
  (SESSION_PROGRESS_WAIT_VALUES as readonly (string | undefined)[]).includes(
    value,
  );

export const sessionProgressSchema = z.object({
  now: z.string().min(1).meta({
    description: "The agent's own words, in Markdown.",
  }),
  updated_at: timestampSchema,
  waits_for: z.enum(SESSION_PROGRESS_WAIT_VALUES).nullable().meta({
    description:
      "What the work waits on a person for in its Slack thread: an answer, an approval or a pull request's review. Null when it waits on nobody, and for a session with no Slack thread.",
  }),
  waits_on_name: z.string().min(1).nullable().meta({
    description:
      "The member waited on. Null when `waits_for` is, or when more than one person may answer.",
  }),
  slack_url: z.url().nullable().meta({
    description:
      "The progress message in Slack; it opens only for someone who can read it there. Null when there is none.",
  }),
});
export type SessionProgress = z.infer<typeof sessionProgressSchema>;

/** The most recent forks a session detail lists. */
export const SESSION_FORKS_SHOWN = 20;
export const sessionForkedFromSchema = z.object({
  session_id: sessionIdSchema.nullable(),
  title: z.string().min(1).nullable(),
  revision: revisionSchema,
  readable: z.boolean(),
});
export type SessionForkedFrom = z.infer<typeof sessionForkedFromSchema>;
export const sessionForkSchema = z.object({
  id: sessionIdSchema,
  title: z.string().min(1).nullable(),
  status: sessionStatusSchema,
  state: z.enum(SESSION_STATE_VALUES).optional().meta({
    description:
      "As the session's own `state`. Absent from a server older than the field.",
  }),
  created_at: timestampSchema,
  revision: revisionSchema,
});
export type SessionFork = z.infer<typeof sessionForkSchema>;

export const SESSION_DOCKER_VALUES = ["on", "unavailable"] as const;
export type SessionDocker = (typeof SESSION_DOCKER_VALUES)[number];

/** Where a session's workspace is: on a worker, kept without one, or removed. */
export const SESSION_WORKSPACE_VALUES = ["on", "saved", "gone"] as const;
export type SessionWorkspace = (typeof SESSION_WORKSPACE_VALUES)[number];

export const sessionDetailSchema = sessionSummarySchema.extend({
  workspace: z.enum(SESSION_WORKSPACE_VALUES).nullable().optional().meta({
    description:
      "Where the session's workspace is: `on` while a worker has it, `saved` while it is kept for the session to go on from, `gone` once the session ended and it is removed. A session stopped on a workspace that could not be opened reads `saved`. Null before the session's first worker. Absent from a server older than the field.",
  }),
  workspace_retained_until: timestampSchema.nullable().optional().meta({
    description:
      "Until when the session's workspace volume is kept after the session closed: set when a task's closing rules closed it while it waited on a recovery decision nobody made, 14 days from that close. Null when no such time was set, and while a removal begun before the close is pending or once one removed the workspace; the workspace of a closed session is then reclaimed at once. Past it, the workspace is reclaimed as usual. Absent from a server older than the field.",
  }),
  task: sessionTaskSchema.nullable().optional().meta({
    description:
      "The session's task: its closing rules, how near they are, and why it closed. Null on a session that is no task; absent from a server older than the field.",
  }),
  workspace_limit_mode: workspaceLimitModeSchema.optional().meta({
    description:
      "The current attempt's workspace limit classification, recorded by the worker as a system event. Hard is storage enforcement, soft is best effort, unknown is unverified. Absent when no classification was recorded or on older servers; absence means unknown on both axes. This is not usage or an exceedance count.",
  }),
  execution: executionObservationSchema.nullable(),
  checkpoint_revision: revisionSchema.nullable(),
  input_wait: inputWaitSchema.nullable().optional().meta({
    description:
      "The requests the session waits on and the stage of that wait; null when it waits on none. `waiting`, `parking` and `parked` read the requests GET /v1/sessions/{id}/pending-requests lists; `expired` reads the parked turn's requests after the last one expired. Absent from a server older than the field.",
  }),
  emergency_stop_binding_id: surfaceBindingIdSchema.nullable().optional().meta({
    description:
      "The Slack binding whose emergency stop holds the session's channel, for POST /v1/agents/{id}/slack-bindings/{binding_id}/reenable. Null when none does.",
  }),
  emergency_stop_channel: slackStartChannelSchema.nullable().optional().meta({
    description:
      "The Slack channel whose emergency stop holds the session, the one `emergency_stop_binding_id` is of. `name` is told as `slack_channel`'s is: a private channel's only to a caller who is a member of it now, otherwise null with `is_private` true. Null when no channel's stop holds the session. Absent from a server older than the field.",
  }),
  emergency_stop_channel_only: z.boolean().nullable().optional().meta({
    description:
      "Whether that channel's emergency stop is all that holds the session, so that lifting it is enough. False while another channel's stop, its agent's or the workspace's holds it too. Null when no channel's stop holds the session. Absent from a server older than the field.",
  }),
  emergency_stopped: z.boolean().optional().meta({
    description:
      "True while an emergency stop holds the session, of its agent or of its agent in a Slack channel it works in, whatever its `admission_state`: it then takes no message, resume, `start_fresh` or `retry_restore` (403), and `start_fresh_available` is false. Absent from a server older than the field.",
  }),
  agent_emergency_stop: z
    .object({
      stopped_at: timestampSchema,
      /** Null when no person is recorded, and to a reader of the session who may not read its agent. */
      stopped_by: z
        .object({
          user_id: userIdSchema,
          name: z.string(),
          photo_url: photoUrlSchema,
        })
        .strict()
        .nullable(),
      /** Null to a reader of the session who may not read its agent. */
      reason: z.string().nullable(),
    })
    .strict()
    .nullable()
    .optional()
    .meta({
      description:
        "The emergency stop of the session's agent that paused it, while `pause_reason` is `emergency_stopped`: who stopped it, when and why. It stays after the agent is turned on again (POST /v1/agents/{id}/reenable), until the session is resumed. Null otherwise, and for a stop of the agent in a Slack channel. Who and why are for those who may read the agent (GET /v1/agents/{id}): a workspace owner or a member inside the agent; any other reader of the session, an API key too, gets `stopped_at` alone, `stopped_by` and `reason` null. Absent from a server older than the field.",
    }),
  audience_count: z.number().int().nonnegative().nullable().optional().meta({
    description:
      "How many live members of the workspace read the session by its share: its creator, the people or teams it is shared with, and for `workspace` every member, or only those inside an agent whose managing team limits its audience (for a public channel's session, whoever may use the agent). Each person once. Null for a session behind a private Slack channel, whose members decide who reads it, and for one in no workspace; the members of a public Slack channel it came from are not counted. Absent from a server older than the field.",
  }),
  wait_position: sessionWaitPositionSchema.nullable().optional().meta({
    description:
      "Its place in line while `wait_reason` is `waiting_for_slot` or `waiting_after_slot_return`; null otherwise, and for long work passed over. Absent from a server older than the field.",
  }),
  pending_request_count: z.number().int().nonnegative().meta({
    description:
      "The requests GET /v1/sessions/{id}/pending-requests lists, counted in the same read as status, parked sessions included: status reads needs_input exactly when this is above zero and the session would otherwise read running or, parked, idle.",
  }),
  background_work: z
    .object({ turn_id: turnIdSchema, stopping: z.boolean() })
    .nullable()
    .optional()
    .meta({
      description:
        "What still runs in the background after the session's last turn `turn_id` ended, while no turn is open: POST /v1/sessions/{id}/interrupt with that turn stops it. `stopping` while its worker is told to; false again once that has taken two minutes. Null when nothing runs. Absent from a server older than the field, whose interrupt does not stop it.",
    }),
  attention: sessionAttentionSchema.nullable(),
  start_fresh_available: z.boolean().optional().meta({
    description:
      "Whether `POST /v1/sessions/{id}/recovery-decisions` would take `start_fresh` on the session now, judged on its state alone, not on whether the caller may decide it. The turn it leaves behind is not run again. Absent from a server older than the field.",
  }),
  available_actions: z.array(z.enum(SESSION_ACTION_VALUES)).optional().meta({
    description:
      "What the session would take now, judged on its state alone, not on whether the caller may ask it; `abandon`, `retry_restore` and `start_fresh` are recovery decisions. Show a control only for what is listed. Absent from a server older than the field.",
  }),
  stopped_before_answer: z
    .object({
      reason: z.enum(STOPPED_BEFORE_ANSWER_REASONS),
      /** The turn whose request was left without an answer. */
      turn_id: turnIdSchema,
      outside_unknown: z.boolean(),
    })
    .strict()
    .nullable()
    .optional()
    .meta({
      description:
        "Set on a session that stopped before its first answer with nothing saved; null on any other. A person's next message starts a new context, and the request of `turn_id` is not run again. `reason` says how that turn ended (`not_started`: no worker took it). `outside_unknown`: it may have done something outside that nobody could confirm. Absent from a server older than the field.",
    }),
  continues_from_save: z
    .object({
      saved_at: timestampSchema,
      waits: z.boolean(),
      unconfirmed_work: z.array(unconfirmedWorkSchema),
    })
    .strict()
    .nullable()
    .optional()
    .meta({
      description:
        "Set on a session that was cut off and goes on from its last save, made at `saved_at`: its next turn has the conversation and the files of that time, and no turn since is run again. With `waits` true it starts no turn until a person sends a message, because it could not be confirmed how the work in `unconfirmed_work` ended (`other`: a request to an allowed address); what is already in line runs after that message. Null once a turn started from there, and on any other session. Absent from a server older than the field.",
    }),
  ending: z.boolean().optional().meta({
    description:
      "True on a session that was ended while its worker is not yet seen gone: what its last turn came to is not known until this turns false. Absent from a server older than the field.",
  }),
  unconfirmed_work: z.array(unconfirmedWorkSchema).optional().meta({
    description:
      "What the session was doing outside when a person ended it, whose result nobody could confirm (`other`: a request to an allowed address). It may already have taken effect; the agent does not do it again. Filled in up to about 15 minutes after the end; an item leaves once its result is known. Absent from a server older than the field.",
  }),
  durability: sessionDurabilitySchema,
  egress_denials_readable: z.boolean().optional().meta({
    description:
      "Whether the caller may read `GET /v1/sessions/{id}/egress-denials`: an owner of the workspace or a manager of the session's agent, or one of the people in that agent's managing team and additional teams. Absent from a server older than the field.",
  }),
  egress_accesses_readable: z.boolean().optional().meta({
    description:
      "Whether the caller may read `GET /v1/sessions/{id}/egress-accesses`: an owner of the workspace or a manager of the session's agent, or one of the people in that agent's managing team and additional teams. Absent from a server older than the field.",
  }),
  progress: sessionProgressSchema.nullable().optional().meta({
    description:
      "What the agent last said it is doing. Null when it said nothing, or when the message its turn came from was deleted. Absent from a server older than the field.",
  }),
  isolation_level: securityLevelSchema.nullable().optional().meta({
    description:
      "The isolation level of the worker running the session now. Null while no worker runs it. Absent from a server older than the field.",
  }),
  docker: z.enum(SESSION_DOCKER_VALUES).nullable().optional().meta({
    description:
      "How the worker running the session now was started, of Docker. `on`: with it, so the session's tools can read its session credentials. `unavailable`: without it, though a repository asked for it, because the installation does not provide it. Null when no repository asked, when the agent blocks Docker, and while no worker runs the session. Absent from a server older than the field.",
  }),
  launch_records_readable: z.boolean().optional().meta({
    description:
      "Whether the caller may read `GET /v1/sessions/{id}/launch-records`: an owner of the workspace or a manager of the session's agent, or one of the people in that agent's managing team and additional teams. Absent from a server older than the field.",
  }),
  worker_runtime: sessionWorkerRuntimeSchema.optional().meta({
    description:
      "What the session's worker images ran, as recorded at launch and checkpoint; `runtime.version` is instead the version its agent settings pinned. Absent from a server older than the field.",
  }),
  forked_from: sessionForkedFromSchema.nullable().optional().meta({
    description:
      "The session this one was forked from and the checkpoint `revision` of it that became this session's first checkpoint. `readable` is false when the caller may not read that session now, cleaned up included: its `session_id` and `title` are then null. `title` is null also for a session with no title or one withheld for its deleted Slack message. Null for a session that was not forked. Absent from a server older than the field.",
  }),
  forks: z
    .array(sessionForkSchema)
    .max(SESSION_FORKS_SHOWN)
    .optional()
    .meta({
      description: `The sessions forked from this one that the caller may read, newest first, at most ${SESSION_FORKS_SHOWN}; one the caller may not read is neither listed nor counted. \`revision\` is the checkpoint of this session each started from. Absent from a server older than the field.`,
    }),
  carried_from: sessionCarriedFromSchema.nullable().optional().meta({
    description:
      "The session whose conversation this one carries on (`GET /v1/sessions/{id}/carried-turns` lists what was said there). `readable` is false when the caller may not read that session now, cleaned up included: its `session_id` and `title` are then null, and the words stay. `title` is null also for a session with no title or one withheld for its deleted Slack message. Null for a session that carries none on. Absent from a server older than the field.",
  }),
  carry_on: sessionCarryOnSchema.optional().meta({
    description:
      "Why `POST /v1/sessions/{id}/carry` would refuse the caller for the session as it stands: `private_refused` for a private session, `team_refused` for one shared with the team that manages the agent. Null where the session is no reason to refuse; whether the caller may use the agent and whether it runs are judged beside it. Absent where the session cannot be carried on and the caller is not told which channel it came from, and from a server older than the field.",
  }),
  renamable: z.boolean().optional().meta({
    description:
      "Whether `PATCH /v1/sessions/{id}` would rename the session for the caller now, as its policy judges it: in a workspace, with `sessions:write`, the person who started it, an owner of the workspace or a manager of its agent. Always false for an API key, because the route takes a cookie session only. Absent from a server older than the field.",
  }),
  controllable: z.boolean().optional().meta({
    description:
      "Whether the caller may pause, resume, restart, terminate, close or recover the session now; with `view_only` true, only whether they may interrupt, pause, terminate or close it. When false, whoever may send it a message may still interrupt its turn. Absent from a server older than the field.",
  }),
  view_only: z.boolean().optional().meta({
    description:
      "Whether the caller may only view the session: whoever shared it chose so, or it has read a memory folder they may not see now. When true, sending it a message, interrupting or controlling it, deciding its recovery and renaming it answer 403 `FORBIDDEN` with `details.reason_code` `share_view_only`; the person or the API key that started it may still interrupt, pause, terminate and close it. Whoever may answer its pending requests still may. Absent from a server older than the field.",
  }),
  reads_only: z.boolean().optional().meta({
    description:
      "Whether the session's last started turn is a look-around run's, or the agent's own after one: its tools only read. False once a person's, a Slack bot's or an API key's turn has started in it. Absent from a server older than the field.",
  }),
  deleted_after: timestampSchema.nullable().optional().meta({
    description:
      "When the cleanup of sessions long unused deletes this one, its conversation with it, unless it is used before then. Set once the cleanup has given notice, 7 days ahead; null otherwise, and absent from a server older than the field.",
  }),
});

export const createSessionResponseSchema = z.object({
  session_id: sessionIdSchema,
  turn_id: turnIdSchema,
  receipt_id: receiptIdSchema,
  receipt_status: receiptStatusSchema,
  status: sessionStatusSchema,
  extensions: z.array(sessionExtensionSchema).optional().meta({
    description:
      "The extension bundles the new session runs with. Absent when the session runs with none.",
  }),
});
export const SESSION_RELATION_VALUES = [
  "all",
  "started",
  "shared",
  "assigned",
] as const;
export const sessionRelationSchema = z.enum(SESSION_RELATION_VALUES);
export const listSessionsResponseSchema = pageSchema(sessionSummarySchema);
/** The UTC days, today the last of them, a 30-day cost of agents sums. */
export const FLEET_COST_DAYS = 30;
/** When the last `days` UTC days began, today the last of them. */
export const lastDaysSince = (days: number, now: Date) =>
  new Date(
    Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate() + 1 - days,
    ),
  );
/**
 * Sessions that pile up (idle, cut off, failed, stopped) are counted one
 * past this and no further: a figure above it reads "more than this".
 */
export const SESSION_COUNT_EXACT_UP_TO = 1_000;
const sessionCountSchema = z.number().int().nonnegative();
const sessionStatusCountsSchema = z.object({
  queued: sessionCountSchema,
  running: sessionCountSchema,
  needs_input: sessionCountSchema,
  idle: sessionCountSchema,
  failed: sessionCountSchema,
  stopped: sessionCountSchema,
  // Defaults so a reader ahead of its server, during a rollout, reads none.
  cut_off: sessionCountSchema.default(0).meta({
    description:
      "How many of the `idle` items have `last_turn_cut_off` set: GET /v1/sessions with `status=idle&last_turn_cut_off=true`. They are counted in `idle` too. Absent from a server older than the field.",
  }),
} satisfies Record<SessionStatus | "cut_off", z.ZodType>);
const PILED_COUNTS = `\`queued\`, \`running\` and \`needs_input\` are counted to the end. \`failed\`, \`stopped\`, \`cut_off\` and the rest of \`idle\` are each counted up to ${SESSION_COUNT_EXACT_UP_TO + 1}. Any figure above ${SESSION_COUNT_EXACT_UP_TO} means more than ${SESSION_COUNT_EXACT_UP_TO}.`;
const sessionStateCountsSchema = z.object(
  Object.fromEntries(
    SESSION_STATE_VALUES.map((state) => [state, sessionCountSchema]),
  ) as Record<SessionState, typeof sessionCountSchema>,
);
const PILED_STATES = `${PILED_SESSION_STATES.map((state) => `\`${state}\``).join(", ")} are each counted up to ${SESSION_COUNT_EXACT_UP_TO + 1}, where a figure above ${SESSION_COUNT_EXACT_UP_TO} means more than ${SESSION_COUNT_EXACT_UP_TO}; the others to the end.`;
export const countSessionsResponseSchema = z.object({
  counts: sessionStatusCountsSchema.meta({
    description: `Counts by status across all pages of GET /v1/sessions with the same \`status\`, \`admission_state\`, \`relation\`, \`agent_id\`, \`requester_departed\`, \`finished_since\`, \`failed_since\`, \`long_wait\` and \`q\` filters. Statuses excluded by the filters count as zero. ${PILED_COUNTS}`,
  }),
  out_of_view: sessionStatusCountsSchema.optional().meta({
    description: `For a workspace owner, the same counts of the workspace's sessions the caller cannot read and \`counts\` leaves out: others' private sessions and those of private channels the caller is not in, narrowed by the same filters. Numbers only. ${PILED_COUNTS} Present only to an owner and only with no \`q\`, since a count of unreadable sessions matching \`q\` would tell whether their titles hold it. Nor is it present with \`finished_since\`, \`failed_since\` or \`long_wait\`. Absent from a server older than the field.`,
  }),
  states: sessionStateCountsSchema.optional().meta({
    description: `With \`by=state\`, the sessions of \`counts\` by their \`state\`, each in one of them. ${PILED_STATES}`,
  }),
  out_of_view_states: sessionStateCountsSchema.optional().meta({
    description:
      "With `by=state`, the sessions of `out_of_view` by their `state`, present when that is.",
  }),
  total: sessionCountSchema.meta({
    description: `The counts added up, \`cut_off\` once: above ${SESSION_COUNT_EXACT_UP_TO} it means more than ${SESSION_COUNT_EXACT_UP_TO}.`,
  }),
  cost_usd: costUsdSchema.optional().meta({
    description: `What the counted sessions created in the last ${FLEET_COST_DAYS} UTC days, today among them, cost, of those whose own \`cost_usd\` the caller is told. Absent when the caller is told none of theirs, and from a server older than the field.`,
  }),
  awaiting_me: sessionCountSchema.optional().meta({
    description:
      "The open question and permission requests of the counted sessions the caller may answer. Absent from a server older than the field.",
  }),
  awaiting_me_more: z
    .boolean()
    .optional()
    .meta({
      description: `True when more than ${ANSWERABLE_PENDING_REQUESTS_MAX} were open and judged one at a time, so \`awaiting_me\` counts only the oldest.`,
    }),
  agents: z
    .array(
      z.object({
        agent: z.object({ id: agentIdSchema, name: z.string() }).nullable(),
        agent_hidden: z.boolean(),
        sessions: z.object({
          running: sessionCountSchema,
          needs_input: sessionCountSchema,
          idle: sessionCountSchema,
        }),
      }),
    )
    .optional()
    .meta({
      description:
        "With `by=agent`, the counted sessions that are `running`, `needs_input` or `idle`, a row per agent, each counted to the end. The rows were read with `counts` and add up to it. The agents GET /v1/sessions does not name to the caller are one row with `agent` null and `agent_hidden` true; the sessions no agent runs are the row with `agent` null and `agent_hidden` false.",
    }),
});
export const getSessionResponseSchema = sessionDetailSchema;

export type SessionStatus = z.infer<typeof sessionStatusSchema>;
export type AdmissionState = z.infer<typeof admissionStateSchema>;
export type TurnStatus = z.infer<typeof turnStatusSchema>;
export type TerminalTurnStatus = z.infer<typeof terminalTurnStatusSchema>;
export type AttemptState = z.infer<typeof attemptStateSchema>;
export type ExecutionState = z.infer<typeof executionStateSchema>;
export type RuntimeKind = z.infer<typeof runtimeKindSchema>;
export type ExecutionBackend = z.infer<typeof executionBackendSchema>;
export type SessionWorkerRuntime = z.infer<typeof sessionWorkerRuntimeSchema>;
export type PermissionMode = z.infer<typeof permissionModeSchema>;
export type SessionRuntime = z.infer<typeof sessionRuntimeSchema>;
export type SessionRuntimeView = z.infer<typeof sessionRuntimeViewSchema>;
export type SessionAttention = z.infer<typeof sessionAttentionSchema>;
export type PauseBlockedReason = z.infer<typeof pauseBlockedReasonSchema>;
export type CloseBlockedReason = z.infer<typeof closeBlockedReasonSchema>;
export type SessionDurability = z.infer<typeof sessionDurabilitySchema>;
export type SessionRepository = z.infer<typeof sessionRepositorySchema>;
export type SessionAttachedRepository = z.infer<
  typeof sessionAttachedRepositorySchema
>;
export type SessionSummary = z.infer<typeof sessionSummarySchema>;
export type InputWait = z.infer<typeof inputWaitSchema>;
export type SessionDetail = z.infer<typeof sessionDetailSchema>;
export type CreateSessionResponse = z.infer<typeof createSessionResponseSchema>;
export type ListSessionsResponse = z.infer<typeof listSessionsResponseSchema>;
export type SessionRelation = z.infer<typeof sessionRelationSchema>;
export type CountSessionsResponse = z.infer<typeof countSessionsResponseSchema>;
export type GetSessionResponse = z.infer<typeof getSessionResponseSchema>;
