import { z } from "zod";
import { followUpItemSchema } from "../conversations/follow-ups-api.ts";
import {
  agentIdSchema,
  pageSchema,
  receiptIdSchema,
  sessionIdSchema,
  turnIdSchema,
  userIdSchema,
} from "../shared/ids.ts";
import { photoUrlSchema, timestampSchema } from "../shared/index.ts";
import {
  INBOUND_KIND_VALUES,
  INBOUND_STATE_VALUES,
  WAIT_STATE_VALUES,
  WAIT_TARGET_KIND_VALUES,
  waitIdSchema,
} from "./wait-words.ts";

// What agents are watching, as the console lists it: the follow-ups set for a
// time and the waits set for something to happen, in one list. The fields are
// explained in the operations' descriptions, not here: the response schemas
// ship in the client bundle.

export * from "./watches-query.ts";

const countSchema = z.number().int().nonnegative();

/** One thing that came in for a wait, and what became of it. */
export const waitEventSchema = z.object({
  id: z.uuid(),
  kind: z.enum(INBOUND_KIND_VALUES),
  received_at: timestampSchema,
  state: z.enum(INBOUND_STATE_VALUES),
  /**
   * Why a `dropped` event woke no one, an {@link InboundDropReason}; null for
   * any other.
   */
  drop_reason: z.string().nullable(),
  /** The turn of the wait's session a `delivered` event started. */
  turn_id: turnIdSchema.nullable(),
  /** What finished, for `pr_checks`: the first 20 failed names. */
  checks: z
    .object({ failed_count: countSchema, failed: z.array(z.string()) })
    .nullable(),
  /** For `pr_review`, with the state as GitHub names it. */
  review: z
    .object({ author: z.string().nullable(), state: z.string() })
    .nullable(),
  /** For a comment on the pull request, which starts no turn by itself. */
  comment: z.object({ author: z.string().nullable() }).optional(),
  /** For `pr_merged`: false when it was closed unmerged. */
  merged: z.boolean().nullable(),
  /**
   * Why the push it waited on did not go through, or `server_updated` where
   * that is not known; null for any other.
   */
  push_failure: z.string().nullable(),
});

export const waitItemSchema = z.object({
  id: waitIdSchema,
  /** Null for an agent the caller is not told of. */
  agent_id: agentIdSchema.nullable(),
  /** The session that carries on; null where the agent does in its thread. */
  session_id: sessionIdSchema.nullable(),
  state: z.enum(WAIT_STATE_VALUES),
  /** Its pull request is the session's work: it goes on by itself. */
  follows: z.literal(true).optional(),
  /** A {@link WaitHeldReason}, or any word a later server adds. */
  held_reason: z.string().nullable(),
  /**
   * For `same_failure`: its turns were refused the model for this, a
   * {@link WaitHeldCause}, or any word a later server adds.
   */
  held_cause: z.string().optional(),
  /**
   * While `waiting`: what it waited for came, but the model provider refuses
   * the session's connection. It carries on once the connection works.
   */
  connection_refused: z.boolean(),
  /** A {@link WaitEndReason}, or any word a later server adds. */
  end_reason: z.string().nullable(),
  /** What it waits for: a pull request, a reply in its own thread, or a time. */
  target: z.object({
    kind: z.enum(WAIT_TARGET_KIND_VALUES),
    /** The time it was set for; only for `time`. */
    due_at: timestampSchema.optional(),
    /** `owner/name`; null for a reply and a time. */
    repository: z.string().nullable(),
    /**
     * Null where the commit has none, or it is still to be opened, and for a
     * reply and a time.
     */
    pull_request_number: z.number().int().positive().nullable(),
    /** The commit whose checks it waits for; absent from an older server. */
    commit_sha: z.string().nullable().optional(),
    url: z.url().nullable(),
  }),
  asked_by: followUpItemSchema.shape.asked_by,
  created_at: timestampSchema,
  /** When it ends if nothing happens. */
  expires_at: timestampSchema,
  held_at: timestampSchema.nullable(),
  ended_at: timestampSchema.nullable(),
  /**
   * The replies on its pull request are off, and whoever may turn them off
   * may turn them on again. Left out otherwise.
   */
  can_turn_on: z.literal(true).optional(),
  slack_thread: followUpItemSchema.shape.slack_thread,
  /** Null once it ended. */
  note: z.string().nullable(),
  /** The last 50, oldest first. */
  events: z.array(waitEventSchema),
});

export const watchItemSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("follow_up"),
    /** Null for an agent the caller is not told of. */
    agent_id: agentIdSchema.nullable(),
    /** The newest session of its Slack thread; null when it has none. */
    session_id: sessionIdSchema.nullable(),
    follow_up: followUpItemSchema.omit({ withheld: true }),
  }),
  z.object({ type: z.literal("wait"), wait: waitItemSchema }),
]);

export const listWatchesResponseSchema = pageSchema(watchItemSchema).extend({
  /** The rows this reader sees in each state, whatever the page holds. */
  open_count: countSchema,
  ended_count: countSchema,
});

export const cancelWaitResponseSchema = z.object({
  wait: waitItemSchema,
  /** Null when it had ended already: nothing changed. */
  receipt_id: receiptIdSchema.nullable(),
  /**
   * True when a turn the wait had started was at work: it goes on to its end,
   * and its answer still comes. Left out otherwise.
   */
  turn_goes_on: z.literal(true).optional(),
});

export const turnOnWaitResponseSchema = z.object({
  /** The wait that goes on from now; where nothing changed, the one named. */
  wait: waitItemSchema,
  /**
   * Null when nothing changed: it could not be turned on any more, or, where
   * `wait` has `can_turn_on` still, not now.
   */
  receipt_id: receiptIdSchema.nullable(),
});

const restartedItemBase = {
  id: z.guid(),
  /** When a wait ends, or when the thread would be looked at. */
  until: timestampSchema,
  /**
   * Why it may not be armed again, a {@link RearmBlock} or any word a later
   * server adds; null while it may be.
   */
  block: z.string().nullable(),
};

/** What starting a session over ended, that a person may arm again. */
export const restartedItemSchema = z.discriminatedUnion("type", [
  z.object({
    ...restartedItemBase,
    type: z.literal("wait"),
    target: waitItemSchema.shape.target.omit({ url: true }),
  }),
  z.object({ ...restartedItemBase, type: z.literal("follow_up") }),
]);

export const sessionRestartSchema = z.object({
  at: timestampSchema,
  /** Null when an API key asked. */
  by: z
    .object({
      user_id: userIdSchema,
      name: z.string().nullable(),
      photo_url: photoUrlSchema,
    })
    .nullable(),
  /** The last turn before it; null when the session had none. */
  through_turn_id: turnIdSchema.nullable(),
  /** No turn had started, so the session closed; `items` may still be armed. */
  closed: z.boolean(),
  stopped_turn: z.boolean(),
  requests_cancelled: countSchema,
  items: z.array(restartedItemSchema),
});

export const listSessionRestartsResponseSchema = z.object({
  items: z.array(sessionRestartSchema),
  /** The reader may write in the session, so they may arm an item again. */
  can_rearm: z.boolean(),
});

export const rearmSessionWaitResponseSchema = z.object({
  /** Why nothing was armed, as the item's `block`; null when it was. */
  block: z.string().nullable(),
  receipt_id: receiptIdSchema.nullable(),
});

export type SessionRestartItem = z.infer<typeof sessionRestartSchema>;
export type ListSessionRestartsResponse = z.infer<
  typeof listSessionRestartsResponseSchema
>;
export type RearmSessionWaitResponse = z.infer<
  typeof rearmSessionWaitResponseSchema
>;
export type WaitEventItem = z.infer<typeof waitEventSchema>;
export type WaitItem = z.infer<typeof waitItemSchema>;
export type WatchItem = z.infer<typeof watchItemSchema>;
export type ListWatchesResponse = z.infer<typeof listWatchesResponseSchema>;
export type CancelWaitResponse = z.infer<typeof cancelWaitResponseSchema>;
export type TurnOnWaitResponse = z.infer<typeof turnOnWaitResponseSchema>;
