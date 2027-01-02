import { z } from "zod";
import {
  agentIdSchema,
  installationIdSchema,
  opaqueIdSchema,
  revisionSchema,
  turnIdSchema,
  userIdSchema,
} from "../shared/ids.ts";
import { waitIdSchema } from "../waits/wait-words.ts";
import { receiptActorSchema, slackUserKindSchema } from "./authorization.ts";

/**
 * `turns.requester_kind`. Text with no CHECK: a release in the support
 * window writes the same column, and a reader takes a kind it does not know
 * as an unknown requester rather than an error.
 */
export const REQUESTER_KIND_VALUES = [
  "user",
  "api_key",
  "slack_bot",
  // A turn the platform queues as the agent's own work; no person asked.
  "agent",
  // A routine's run: the agent's work too. Whoever turned the routine on is
  // kept with the routine, never as this turn's requester.
  "routine",
] as const;
export const requesterKindSchema = z.enum(REQUESTER_KIND_VALUES);
export type RequesterKind = z.infer<typeof requesterKindSchema>;

export const webSessionIdSchema = z.uuid().brand<"WebSessionId">();
export type WebSessionId = z.infer<typeof webSessionIdSchema>;

/** Who a turn's instruction came from; `kind` decides what `id` is. */
export const turnRequesterSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("user"), id: userIdSchema }),
  z.object({ kind: z.literal("api_key"), id: opaqueIdSchema }),
  z.object({ kind: z.literal("slack_bot"), id: opaqueIdSchema }),
  z.object({ kind: z.literal("agent"), id: agentIdSchema }),
  z.object({ kind: z.literal("routine"), id: z.uuid() }),
]);
export type TurnRequester = z.infer<typeof turnRequesterSchema>;

/**
 * The turn that handed its requester down, and why. Only the one just
 * before: each carry writes it anew.
 */
export const carriedFromSchema = z.object({
  session_id: z.uuid().optional(),
  turn: turnIdSchema,
  reason: z.string().min(1),
});
export type CarriedFrom = z.infer<typeof carriedFromSchema>;

/**
 * Whose request a push follow-up turn comes from: the requester columns,
 * credential and `via` of the turn that asked for the push, or that turn's
 * own root when it was itself a follow-up, so roots never nest. Absent when
 * that turn was not found.
 */
export const pushRootSchema = z.object({
  requester_kind: z.string().nullable(),
  requester_id: z.string().nullable(),
  requester_auth: z.unknown().nullable(),
  via: z.array(z.unknown()),
  /**
   * The comment on GitHub the work goes on for. The request may be another
   * person's, so who wrote it is judged apart for a merge or a close; every
   * turn that carries the root on keeps it.
   */
  mention_id: z.uuid().optional(),
  /** The person's own routine the work goes on for: nobody waits on it. */
  routine_id: z.uuid().optional(),
});
export type PushRoot = z.infer<typeof pushRootSchema>;

// What the requester columns do not say: the credential the instruction
// came in on. Holds no secret and no Slack user id.
const carried = {
  carried_from: carriedFromSchema.optional(),
  /** The agents the request passed through, first first; copied on a carry. */
  via: z.array(z.unknown()).optional(),
  /**
   * Who had a turn that ended unknown run again, null when that was not kept;
   * copied on a carry.
   */
  recovered_by: receiptActorSchema.nullable().optional(),
  /**
   * The turn asks to undo what was done for a message its person took out, by
   * the sequence of the turn that message was: no word that has work which was
   * stopped go on. Copied on a carry.
   */
  undoes: z.number().int().positive().optional(),
};
export const requesterAuthSchema = z.discriminatedUnion("method", [
  z.object({
    method: z.literal("web_session"),
    web_session_id: webSessionIdSchema,
    ...carried,
  }),
  z.object({
    method: z.literal("personal_key"),
    api_key_id: opaqueIdSchema,
    ...carried,
  }),
  z.object({
    method: z.literal("agent_key"),
    agent_id: agentIdSchema,
    ...carried,
  }),
  z.object({ method: z.literal("service_key"), ...carried }),
  z.object({
    method: z.literal("slack_link"),
    installation_id: installationIdSchema,
    linked_account_id: z.uuid(),
    linked_account_revision: revisionSchema,
    /**
     * Who the person was to the installing workspace when the input came;
     * absent on a turn from before it was kept.
     */
    slack_user_kind: slackUserKindSchema.optional(),
    ...carried,
  }),
  z.object({
    method: z.literal("slack_bot"),
    installation_id: installationIdSchema,
    agent_id: agentIdSchema,
    ...carried,
  }),
  z.object({ method: z.literal("unauthenticated"), ...carried }),
  // Not a credential: whose word a routine's run was given. A run from before
  // it was kept has none.
  z.object({
    method: z.literal("routine"),
    /** Who wrote them to the workspace; absent when that could not be told. */
    slack_user_kind: slackUserKindSchema.optional(),
    ...carried,
  }),
  // Not a credential: the platform queued the turn after this decision.
  z.object({
    method: z.literal("push_decision"),
    push_request_id: z.uuid(),
    decision: z.enum(["approve", "reject"]),
    root: pushRootSchema.optional(),
    ...carried,
  }),
  // Not a credential: the platform queued the turn when what a wait waited
  // for happened. `root` is the requester of the turn that armed it, as for
  // a push follow-up; the turn itself stays the agent's own work.
  z.object({
    method: z.literal("wait"),
    wait_id: waitIdSchema,
    root: pushRootSchema,
    /** No person asked for what it waited for: the turn merges nothing. */
    unasked: z.literal(true).optional(),
    ...carried,
  }),
  // As a wait's, of what a conversation turn that a follow-up woke started.
  z.object({
    method: z.literal("follow_up"),
    follow_up_id: z.uuid(),
    root: pushRootSchema,
    ...carried,
  }),
  // As a wait's, of a run of a person's own routine: `root` is that person,
  // with the credential they last set the routine's words on.
  z.object({
    method: z.literal("person_routine"),
    routine_id: z.uuid(),
    root: pushRootSchema,
    ...carried,
  }),
  // A person known by the GitHub account they linked: only ever the
  // credential of a root, as GitHub logs nobody in here.
  z.object({
    method: z.literal("github_link"),
    linked_account_id: z.uuid(),
    linked_account_revision: revisionSchema,
    ...carried,
  }),
  // Not a credential: a person called the agent in a comment on GitHub.
  // `root` is whose permission the turn runs on: whoever first asked for the
  // session's work, or the writer for a session the comment started.
  z.object({
    method: z.literal("github_mention"),
    mention_id: z.uuid(),
    root: pushRootSchema,
    /** It asks for a change: rounds of fixing CI are counted anew. */
    asks_change: z.literal(true).optional(),
    ...carried,
  }),
]);
export type RequesterAuth = z.infer<typeof requesterAuthSchema>;

/**
 * The credentials of the agent's own work that something a person asked for
 * woke, days later as may be: no person waits on it, and the person is judged
 * as they are now.
 */
export const WOKEN_REQUESTER_METHODS = [
  "wait",
  "follow_up",
  "person_routine",
] as const satisfies readonly RequesterAuth["method"][];

/**
 * The credentials whose `root` names whose request the turn carries on:
 * approvals, the Slack standing of the person and the place a request is
 * asked in are read from it. Neither nests: a root is never one of these.
 */
export const ROOTED_REQUESTER_METHODS: ReadonlySet<unknown> = new Set([
  "push_decision",
  "github_mention",
  ...WOKEN_REQUESTER_METHODS,
]);
