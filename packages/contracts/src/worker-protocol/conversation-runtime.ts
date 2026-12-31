import { z } from "zod";
import { agentErrorSchema } from "../action/action-broker.ts";
import type { BindingListen } from "../agents/surfaces.ts";
import { SESSION_TITLE_MAX_GRAPHEMES } from "../api/session.ts";
import { CHANNEL_READ_TOOL_VALUES } from "../domain/channel-reads.ts";
import {
  CONVERSATION_TURN_DECISION_VALUES,
  CONVERSATION_TURN_LIMIT_VALUES,
  CONVERSATION_TURN_REASON_MAX,
  type ConversationKind,
  type ConversationTurnDecision,
  conversationIdSchema,
  conversationTopicIdSchema,
  slackTsSchema,
} from "../domain/conversation.ts";
import { memoryFolderNameSchema, memoryPathSchema } from "../domain/memory.ts";
import { routineScheduleSchema } from "../domain/routine-schedule.ts";
import { TASK_INTERPRETATION_TEXT_MAX } from "../domain/task.ts";
import {
  CONVERSATION_INSTRUCTIONS_MAX_BYTES,
  CONVERSATION_TURN_FRESH_TEXT_MAX,
} from "../shared/conversation-bounds.ts";
import {
  agentIdSchema,
  timestampSchema,
  workspaceIdSchema,
} from "../shared/ids.ts";
import { hideAskSchema } from "./claim-session.ts";
import {
  CONVERSATION_TURN_TEXT_MAX,
  conversationTurnIdSchema,
} from "./conversation-turn.ts";
import { runtimeProviderSchema } from "./index.ts";
import {
  claimEngineTelemetrySchema,
  claimTelemetrySchema,
} from "./telemetry.ts";

export {
  CONVERSATION_TURN_TEXT_MAX,
  type ConversationTurnId,
  conversationTurnIdSchema,
} from "./conversation-turn.ts";
export { FOLLOW_UP_WAKING } from "./follow-up-waking.ts";

/**
 * The conversation runtime's protocol: one shared process that runs the
 * conversation turns of every agent and topic of an installation. It pulls a
 * turn from the control host, runs it, and reports its result; a turn's read
 * tools are answered there too. Nothing connects to it. The runtime bearer
 * opens its own routes and the ingest listener for spans of the turn it
 * holds, up to 300 s after that turn ends.
 */

export const conversationTurnLeaseIdSchema = z
  .uuid()
  .brand<"ConversationTurnLeaseId">();
export type ConversationTurnLeaseId = z.infer<
  typeof conversationTurnLeaseIdSchema
>;
/** One runtime process, named by itself at start; a restart is another. */
export const conversationRuntimeIdSchema = z
  .uuid()
  .brand<"ConversationRuntimeId">();
export type ConversationRuntimeId = z.infer<typeof conversationRuntimeIdSchema>;

/** How long one conversation turn may run. */
export const CONVERSATION_TURN_LIMIT_MS = 2 * 60_000;
/**
 * How long a runtime holds a turn it took: the turn's limit and the time to
 * report it. A turn not reported by then is closed as failed, never run again.
 */
export const CONVERSATION_TURN_LEASE_MS = CONVERSATION_TURN_LIMIT_MS + 30_000;
/**
 * How long a lease lasts from the last beat the control host took for it,
 * never past the lease's own end: a runtime that beats for a turn and then
 * goes quiet holds it this long, not the turn's whole lease. A lease never
 * beaten for runs its whole length, or, for a runtime that beats at once,
 * `CONVERSATION_TURN_FIRST_BEAT_LEASE_MS`. With beats
 * `WORKER_HEARTBEAT_INTERVAL_MS` apart, each given up after as long, a runtime
 * that cannot reach the control host for 25 s still holds its turns when it
 * can again.
 */
export const CONVERSATION_TURN_BEAT_LEASE_MS = 30_000;
/**
 * How long a lease lasts until its first beat, for a runtime that says it
 * beats for a turn as it takes it (`beats_at_once`): one whose answer was cut
 * on its way never knew of the turn, and this is how long that is waited for.
 * Counted from the answer: the control host beats for the lease itself while
 * it gets the turn ready.
 * Beats `WORKER_HEARTBEAT_INTERVAL_MS` apart, four in a row may be missed.
 */
export const CONVERSATION_TURN_FIRST_BEAT_LEASE_MS = 10_000;
/** The most leases one beat names: far past what a runtime runs at once. */
const CONVERSATION_BEAT_LEASES_MAX = 256;
/** The longest a poll for the next turn is held open. */
export const CONVERSATION_NEXT_TURN_MAX_WAIT_MS = 20_000;
/**
 * How long after its last poll a runtime is still taken to be there. No poll
 * is made while as many turns run as the runtime runs at once, each of which
 * its lease bounds, and the poll after one ends is held for up to the wait and
 * its request timeout. Staler than all of that is a loop that no longer
 * reaches the control host.
 */
export const CONVERSATION_RUNTIME_STALE_MS =
  CONVERSATION_TURN_LEASE_MS + CONVERSATION_NEXT_TURN_MAX_WAIT_MS + 30_000;
/** How many provider calls one conversation turn may make. */
export const CONVERSATION_TURN_MODEL_CALL_LIMIT = 8;
/** How many tool calls one conversation turn may make, whatever their outcome. */
export const CONVERSATION_TURN_TOOL_CALL_LIMIT = 12;
/** How long a topic's session lives past its last turn's end. */
export const CONVERSATION_TOPIC_SESSION_IDLE_MS = 10 * 60_000;

/**
 * What bounds a turn: the one topic, of the one conversation of the one
 * agent, it runs for. Its working directory is keyed by the topic, and so is
 * every tool call it makes.
 */
export const conversationTurnScopeSchema = z
  .object({
    workspace_id: workspaceIdSchema,
    agent_id: agentIdSchema,
    conversation_id: conversationIdSchema,
    topic_id: conversationTopicIdSchema,
  })
  .strict();
export type ConversationTurnScope = z.infer<typeof conversationTurnScopeSchema>;

export const conversationTurnDecisionSchema = z.enum(
  CONVERSATION_TURN_DECISION_VALUES,
);
/**
 * What a person's turn may end on, and the decision tools every runtime
 * knows, whatever its release: one past these goes only to a runtime that
 * said it knows it.
 */
const PERSON_DECISIONS = [
  "reply",
  "route_to_task",
  "spawn_task",
  "no_reply",
] as const satisfies readonly ConversationTurnDecision[];
const ANSWER_ONLY = ["reply", "no_reply"] as const;
const AGENT_DECISIONS = [
  ...ANSWER_ONLY,
  "propose_task",
] as const satisfies readonly ConversationTurnDecision[];
// The agent's own turn that something a person asked for woke: a task it opens
// or hands on is that person's request going on.
const WOKEN_DECISIONS = [
  ...PERSON_DECISIONS,
  "propose_task",
] as const satisfies readonly ConversationTurnDecision[];
// A person in a Slack channel may also ask for a routine there.
const SLACK_PERSON_DECISIONS = [
  ...PERSON_DECISIONS,
  "propose_routine",
] as const satisfies readonly ConversationTurnDecision[];
/**
 * The decision tools each kind of turn requester is given: a person, and the
 * operator's own test turn, the four that answer, make a task or hand one on;
 * another agent (a Slack bot) only to answer or stay quiet; the agent's own
 * unasked turn (`agent`) those and to propose a task, which starts nothing
 * until a person starts it: an unasked message never makes a task or hands
 * one on. A person in a Slack channel may also draft a routine, which runs
 * nothing until someone starts it; the operator's test turn has no thread
 * to post its card in. One table, for what the runtime loads and what the
 * server checks again.
 */
const DECISION_TOOLS_BY_REQUESTER: Record<
  string,
  readonly ConversationTurnDecision[]
> = {
  user: SLACK_PERSON_DECISIONS,
  slack_user: SLACK_PERSON_DECISIONS,
  operator: PERSON_DECISIONS,
  slack_bot: ANSWER_ONLY,
  agent: AGENT_DECISIONS,
};
/**
 * The decision tools of a turn whose requester is of `kind`; a kind not
 * known gets the fewest. A DM's turn gets the same as a channel's, its task
 * bound to the DM thread, but no routine: a routine posts in a channel.
 * `runtimeKnows` is what the runtime that takes the turn said it knows
 * (`known_decision_tools`): one that said nothing is given none past the
 * first four, which it would not parse. `listen` is the channel's, as the
 * turn was issued: the agent proposes only where it hears every message,
 * never where it was only called (or no longer listens). `woken`: the agent's
 * own turn, woken by what a person had it wait for or come back to.
 */
export function conversationDecisionTools(
  kind: string,
  place: ConversationKind = "channel",
  runtimeKnows: readonly string[] = [],
  listen?: BindingListen,
  woken = false,
): readonly ConversationTurnDecision[] {
  const tools =
    woken && kind === "agent"
      ? WOKEN_DECISIONS
      : Object.hasOwn(DECISION_TOOLS_BY_REQUESTER, kind)
        ? (DECISION_TOOLS_BY_REQUESTER[kind] ?? ANSWER_ONLY)
        : ANSWER_ONLY;
  return conversationDecisionToolsKnown(
    tools.filter(
      (tool) =>
        !(place !== "channel" && tool === "propose_routine") &&
        !(listen !== undefined && listen !== "free" && tool === "propose_task"),
    ),
    runtimeKnows,
  );
}

/**
 * Of a turn's decision tools, those a runtime that said it knows
 * `runtimeKnows` can parse: the first four, and the others it named.
 */
export function conversationDecisionToolsKnown(
  tools: readonly ConversationTurnDecision[],
  runtimeKnows: readonly string[] = [],
): ConversationTurnDecision[] {
  return tools.filter(
    (tool) =>
      (PERSON_DECISIONS as readonly string[]).includes(tool) ||
      runtimeKnows.includes(tool),
  );
}

/**
 * The decision tools of a channel introduction's turn, and those alone: the
 * introduction, or nothing said. No other turn is given `introduce`.
 */
export const CHANNEL_INTRODUCTION_DECISIONS = [
  "introduce",
  "no_reply",
] as const satisfies readonly ConversationTurnDecision[];
/** The most tasks one introduction offers. */
export const CHANNEL_INTRODUCTION_PROPOSALS_MAX = 3;
/** The longest one offered task's line in the introduction. */
export const CHANNEL_INTRODUCTION_TITLE_MAX = 200;

/**
 * The decision tools of a turn that reads one channel for a look-around run,
 * and those alone. No other turn is given `report_channel`.
 */
export const CHANNEL_REPORT_DECISIONS = [
  "report_channel",
  "no_reply",
] as const satisfies readonly ConversationTurnDecision[];
/** The most findings one report holds, and posts one finding rests on. */
export const CHANNEL_REPORT_FINDINGS_MAX = 10;
export const CHANNEL_REPORT_POSTS_MAX = 5;
/** The longest one finding. */
export const CHANNEL_REPORT_TEXT_MAX = 300;

/** Most messages a proposal may name as what it rests on. */
export const CONVERSATION_PROPOSAL_EVIDENCE_MAX = 20;
/** The longest words a proposal is posted with: one Slack section's text. */
export const CONVERSATION_PROPOSAL_TEXT_MAX = 3_000;

const decisionReasonSchema = z
  .string()
  .min(1)
  .max(CONVERSATION_TURN_REASON_MAX);
// A task as a turn drafts it, to start now or to propose.
const taskDraftShape = {
  goal: z.string().trim().min(1).max(TASK_INTERPRETATION_TEXT_MAX),
  done_when: z.string().trim().min(1).max(TASK_INTERPRETATION_TEXT_MAX),
  repository: z.string().min(1).max(128).optional(),
};
/**
 * Where a routine's results go, as its asker said it: the thread the draft is
 * in, or a new one in the channel each run; `unsaid` when they named neither.
 */
export const ROUTINE_RESULTS_IN_VALUES = [
  "thread",
  "channel",
  "unsaid",
] as const;
const watchedRepository = <K extends "code" | "issues" | "ci">(kind: K) =>
  z
    .object({
      kind: z.literal(kind),
      // Left out where the thread names none: the agent's only one is meant.
      repository: z.string().min(1).max(128).optional(),
    })
    .strict();
/**
 * A place a look-around routine is asked to watch, by the name the thread
 * gave it: the server finds the agent's repository or workspace MCP server.
 */
const watchedPlaceSchema = z.discriminatedUnion("kind", [
  watchedRepository("code"),
  watchedRepository("issues"),
  watchedRepository("ci"),
  z.object({ kind: z.literal("past_tasks") }).strict(),
  z
    .object({
      kind: z.literal("connector"),
      server: z.string().min(1).max(128),
    })
    .strict(),
  // A Slack channel, by its name or link; left out, the thread's own.
  z
    .object({
      kind: z.literal("channel"),
      channel: z.string().min(1).max(128).optional(),
    })
    .strict(),
]);
/**
 * The one decision a turn's model makes, as its decision tool was called. The
 * reply's body is kept as the turn's answer, and a new task's goal, end and
 * repository as its draft: the agent's reading of the request, never the
 * request itself, which the server attaches. The repository is the model's
 * pick, checked by the server against the agent's.
 */
export const conversationDecisionSchema = z.discriminatedUnion("tool", [
  z
    .object({
      tool: z.literal("reply"),
      body: z.string().min(1).max(CONVERSATION_TURN_TEXT_MAX),
      // It asks what the work cannot go on without: whoever asked for the work
      // is called to it. Only from a turn with `reply_calls_asker`.
      needs_answer: z.boolean().optional(),
      reason: decisionReasonSchema,
    })
    .strict(),
  z
    .object({
      tool: z.literal("route_to_task"),
      // An open task of the conversation, by the id find_work gives.
      task_id: z.uuid(),
      reason: decisionReasonSchema,
    })
    .strict(),
  z
    .object({
      tool: z.literal("spawn_task"),
      ...taskDraftShape,
      // The message that asked does not itself say what to do: its person is
      // shown the draft and starts it. Only from a turn with
      // `draft_unclear_tasks`.
      unclear: z.boolean().optional(),
      reason: decisionReasonSchema,
    })
    .strict(),
  z
    .object({ tool: z.literal("no_reply"), reason: decisionReasonSchema })
    .strict(),
  z
    .object({
      tool: z.literal("propose_task"),
      // What the thread is told, above the proposal's [Start].
      body: z.string().trim().min(1).max(CONVERSATION_PROPOSAL_TEXT_MAX),
      // The task a person may start, drafted as spawn_task drafts its own.
      ...taskDraftShape,
      // Whether that task would change files, GitHub or another service, which
      // the post says; a runtime from before the field leaves it out.
      changes: z.boolean().optional(),
      // The messages it rests on, by the ts a read gave: places, never text.
      evidence: z
        .array(slackTsSchema)
        .max(CONVERSATION_PROPOSAL_EVIDENCE_MAX)
        .optional(),
      reason: decisionReasonSchema,
    })
    .strict(),
  z
    .object({
      tool: z.literal("propose_routine"),
      // What the thread is told, above the draft's card and its [Start].
      body: z.string().trim().min(1).max(CONVERSATION_PROPOSAL_TEXT_MAX),
      // The routine as the person asked for it, in the model's reading.
      name: z.string().trim().min(1).max(SESSION_TITLE_MAX_GRAPHEMES),
      instructions: z.string().trim().min(1).max(TASK_INTERPRETATION_TEXT_MAX),
      schedule: routineScheduleSchema,
      // An IANA name; the server checks it is one it knows. Left out where the
      // thread names none: the zone of the person's own profile is meant.
      time_zone: z.string().min(1).max(128).optional(),
      // Only when the person named a most each run may use.
      run_token_max: z.int().positive().optional(),
      // `unsaid` is refused with where they go, so the words posted name that
      // place; left out by a runtime from before it. A look-around's is unread.
      results_in: z.enum(ROUTINE_RESULTS_IN_VALUES).optional(),
      // Only for a look-around routine: the places each run reads.
      sources: z.array(watchedPlaceSchema).min(1).optional(),
      reason: decisionReasonSchema,
    })
    .strict(),
  z
    .object({
      tool: z.literal("introduce"),
      // What the channel is told, above the tasks offered.
      body: z.string().trim().min(1).max(CONVERSATION_PROPOSAL_TEXT_MAX),
      // Each task a person may start there: its line, and its draft.
      proposals: z
        .array(
          z
            .object({
              title: z
                .string()
                .trim()
                .min(1)
                .max(CHANNEL_INTRODUCTION_TITLE_MAX),
              ...taskDraftShape,
            })
            .strict(),
        )
        .min(1)
        .max(CHANNEL_INTRODUCTION_PROPOSALS_MAX),
      reason: decisionReasonSchema,
    })
    .strict(),
  z
    .object({
      tool: z.literal("report_channel"),
      findings: z
        .array(
          z
            .object({
              // In the model's own words, never a post's.
              text: z.string().trim().min(1).max(CHANNEL_REPORT_TEXT_MAX),
              // The posts it rests on, by the ts the read gave.
              posts: z
                .array(slackTsSchema)
                .min(1)
                .max(CHANNEL_REPORT_POSTS_MAX),
            })
            .strict(),
        )
        .min(1)
        .max(CHANNEL_REPORT_FINDINGS_MAX),
      reason: decisionReasonSchema,
    })
    .strict(),
]);
export type ConversationDecision = z.infer<typeof conversationDecisionSchema>;

const FRESH_TEXT_WITH_INSTRUCTIONS_MAX =
  CONVERSATION_TURN_FRESH_TEXT_MAX + CONVERSATION_INSTRUCTIONS_MAX_BYTES;

const handoffToolNameSchema = z.string().regex(/^[a-z_]{1,64}$/);
/** One tool as the model is given it, `input_schema` a JSON Schema. */
const conversationHandoffToolSchema = z
  .object({
    name: handoffToolNameSchema,
    description: z.string().min(1).max(8_000),
    input_schema: z.record(z.string(), z.unknown()),
  })
  .strict();
export type ConversationHandoffTool = z.infer<
  typeof conversationHandoffToolSchema
>;

export const conversationRuntimeTurnSchema = z
  .object({
    turn_id: conversationTurnIdSchema,
    lease_id: conversationTurnLeaseIdSchema,
    lease_expires_at: timestampSchema,
    scope: conversationTurnScopeSchema,
    model: z.string().min(1).max(128),
    // `auth.token` is the turn's permit: the egress proxy trades it for the
    // connection's credential on each Messages request of the turn, each
    // reserved on its own as the proxy asks.
    provider: runtimeProviderSchema,
    call: z
      .object({
        /** Each call's output cap, as it is reserved; a request over it is refused. */
        max_tokens: z.number().int().positive(),
      })
      .strict(),
    /** What the turn says to a session of its topic that is still alive. */
    input: z
      .object({
        id: z.uuid(),
        text: z.string().min(1).max(CONVERSATION_TURN_TEXT_MAX),
      })
      .strict(),
    /**
     * What a new session of the topic starts from instead: the context the
     * control host assembled for this turn, its input included.
     */
    fresh_input: z
      .object({
        id: z.uuid(),
        // Past CONVERSATION_TURN_FRESH_TEXT_MAX only beside `instructions_bytes`.
        text: z.string().min(1).max(FRESH_TEXT_WITH_INSTRUCTIONS_MAX),
      })
      .strict(),
    /**
     * The control host's check of what the topic's live session has seen:
     * `keep` lets the turn go on in it; `drop`, or no check, starts anew.
     */
    topic_session: z.enum(["keep", "drop"]).optional(),
    /**
     * The decision tools the engine is given, as the server chose them for
     * the turn's requester; absent, only reply and no_reply.
     */
    decision_tools: z
      .array(conversationTurnDecisionSchema)
      .max(CONVERSATION_TURN_DECISION_VALUES.length)
      .optional(),
    /**
     * From a control host older than `memory_folders`: the agent's one memory
     * folder. Parsed so that its turn is not refused, and laid out no more.
     */
    memory: z
      .object({
        files: z.array(
          z.object({ path: memoryPathSchema, body: z.string() }).strict(),
        ),
      })
      .strict()
      .optional(),
    /**
     * The folders of the agent's memory the turn may read, as they stand when
     * it is taken, for a new session of the topic; a conversation turn never
     * writes them. `key` stands for those folders: a session started with
     * another goes on for no turn of it. Only in a turn handed to a runtime
     * that said it takes the field (`takes`); absent while the agent's memory
     * is off, and when the turn may read none.
     */
    memory_folders: z
      .object({
        key: z.string().min(1).max(256),
        folders: z.array(memoryFolderNameSchema).min(1),
        index: z.string(),
        files: z.array(
          z
            .object({
              folder: memoryFolderNameSchema,
              path: memoryPathSchema,
              body: z.string(),
            })
            .strict(),
        ),
      })
      .strict()
      .optional(),
    /**
     * The read tools an earlier try of this turn's input used, by name, in
     * the order it first used them: a new session reads them again, as of
     * now, before its engine's first word. Only in a turn handed to a runtime
     * that said it takes the field (`takes`); absent on a first try, and
     * when no earlier try read anything.
     */
    reads_first: z.array(z.string().min(1).max(64)).min(1).max(32).optional(),
    /**
     * The repository read tools the engine is given beside the read tools,
     * by name: those of the agent's own turn in a channel. Only in a turn
     * handed to a runtime that said it takes the field (`takes`), which
     * offers those of them it knows.
     */
    repository_read_tools: z
      .array(z.string().min(1).max(64))
      .min(1)
      .max(32)
      .optional(),
    /**
     * The follow-up tools the engine is given, by name: those of a person's
     * call in a channel's thread, which sets the thread's follow-up. Only in a
     * turn handed to a runtime that said it takes the field (`takes`).
     */
    follow_up_tools: z
      .array(z.string().min(1).max(64))
      .min(1)
      .max(32)
      .optional(),
    /**
     * The tools the engine waits with, by name: those of a person's call, and
     * of a turn such a wait woke. Only in a turn handed to a runtime that said
     * it takes the field (`takes`).
     */
    wait_tools: z.array(z.string().min(1).max(64)).min(1).max(32).optional(),
    /**
     * The tools over what the agent does at set times the engine is given, by
     * name: those of a person's call. Only in a turn handed to a runtime that
     * said it takes the field (`takes`).
     */
    scheduled_work_tools: z
      .array(z.string().min(1).max(64))
      .min(1)
      .max(32)
      .optional(),
    /**
     * The tools the engine hands work to other agents with, whole: a runtime
     * gives them to it as they are and sends each call on as it came. Of a
     * person's call, and of a turn such an agent's answer woke. The tool that
     * reads a DM's own record comes the same way. Only in a turn handed to a
     * runtime that said it takes the field (`takes`).
     */
    handoff_tools: z
      .array(conversationHandoffToolSchema)
      .min(1)
      .max(32)
      .optional(),
    /**
     * The tools that read the chat's other channels the engine is given, by
     * name: those of a person's turn, and of the agent's reply in a thread it
     * is in. A runtime ends the topic's session after a turn that read with
     * one. Only in a turn handed to a runtime that said it takes the field
     * (`takes`).
     */
    channel_read_tools: z
      .array(z.string().min(1).max(64))
      .min(1)
      .max(32)
      .optional(),
    /**
     * A task reads the files attached to the messages it is given: a web
     * message's, or a Slack one's when the agent's Slack app holds the
     * permission. Absent, nothing can open them. Only in a
     * turn handed to a runtime that said it takes the field (`takes`).
     */
    tasks_read_files: z.literal(true).optional(),
    /**
     * spawn_task takes `unclear`: such a task is drafted for its person to
     * start. Only in a turn handed to a runtime that said it takes the field
     * (`takes`).
     */
    draft_unclear_tasks: z.literal(true).optional(),
    /**
     * reply takes `needs_answer`, which calls whoever asked. In a channel's
     * thread alone, for what a person asked there. Only in a turn handed to a
     * runtime that said it takes the field (`takes`).
     */
    reply_calls_asker: z.literal(true).optional(),
    /**
     * A task of this turn sets reminders and drafts routines for its person:
     * the assistant's. Only in a turn handed to a runtime that said it takes
     * the field (`takes`).
     */
    tasks_keep_times: z.literal(true).optional(),
    /**
     * What to tell a session that goes on when its agent's instructions are
     * not the ones it was given: put ahead of `input`, and left out of a new
     * session, whose `fresh_input` holds the instructions. Only in a turn
     * handed to a runtime that said it takes the field (`takes`).
     */
    instructions_notice: z
      .string()
      .min(1)
      .max(FRESH_TEXT_WITH_INSTRUCTIONS_MAX)
      .optional(),
    /**
     * What the agent's instructions add to the bounds of `fresh_input`,
     * `instructions_notice`, the topic's session and each request of the
     * turn, as the control host measured them. Only in a turn handed to a
     * runtime that said it takes the field (`takes`); absent, they add nothing.
     */
    instructions_bytes: z
      .number()
      .int()
      .min(1)
      .max(CONVERSATION_INSTRUCTIONS_MAX_BYTES)
      .optional(),
    /**
     * Where and how the turn's spans go, as a session claim says it; absent
     * while tracing is off. Never stored with the turn. Only in a turn handed
     * to a runtime that said it takes the field (`takes`).
     */
    telemetry: claimTelemetrySchema.optional(),
    /**
     * What an engine this turn starts is to send of itself, as a session claim
     * says it. Never stored with the turn. Only in a turn handed to a runtime
     * that said it takes the field (`takes`).
     */
    engine_telemetry: claimEngineTelemetrySchema.optional(),
    /**
     * For a new session of the topic, which keeps it. Only in a turn handed to
     * a runtime that said it takes the field (`takes`).
     */
    hide_ask: hideAskSchema.optional(),
  })
  .strict();
export type ConversationRuntimeTurn = z.infer<
  typeof conversationRuntimeTurnSchema
>;
/**
 * The turn fields a runtime names in `takes`. A runtime reads a turn strictly,
 * and one it cannot read holds its lease to the end, so the control host puts
 * such a field only in a turn for a runtime that named it. `beats_at_once` is
 * no field: the runtime beats for a turn as it takes it, so a lease it does not
 * beat for is short (`CONVERSATION_TURN_FIRST_BEAT_LEASE_MS`).
 */
export const CONVERSATION_TURN_TAKES = [
  "reads_first",
  "repository_read_tools",
  "follow_up_tools",
  "wait_tools",
  "scheduled_work_tools",
  "handoff_tools",
  "channel_read_tools",
  "tasks_read_files",
  "draft_unclear_tasks",
  "reply_calls_asker",
  "tasks_keep_times",
  "instructions_notice",
  "instructions_bytes",
  "hide_ask",
  "beats_at_once",
  "memory_folders",
  "telemetry",
  "engine_telemetry",
] as const;
export type ConversationTurnTake = (typeof CONVERSATION_TURN_TAKES)[number];

/** The headers that name one turn's lease on the ingest listener, beside the runtime's bearer. */
export const CONVERSATION_LEASE_HEADERS = {
  turnId: "x-werft-conversation-turn-id",
  runtimeId: "x-werft-conversation-runtime-id",
  leaseId: "x-werft-conversation-lease-id",
} as const;

export const CONVERSATION_TURN_FAILURE_VALUES = [
  // The engine ended the turn without a clean answer.
  "engine_failed",
  // The runtime could not start or drive the engine.
  "runtime_failed",
  // The runtime cut the turn at one of its limits.
  ...CONVERSATION_TURN_LIMIT_VALUES,
  // The runtime was stopping.
  "interrupted",
] as const;

export const conversationTurnResultSchema = z.discriminatedUnion("outcome", [
  z
    .object({
      outcome: z.literal("completed"),
      text: z.string().max(CONVERSATION_TURN_TEXT_MAX),
      /** The decision the server accepted in the turn; absent, it made none. */
      decision: conversationDecisionSchema.optional(),
    })
    .strict(),
  z
    .object({
      outcome: z.literal("failed"),
      reason: z.enum(CONVERSATION_TURN_FAILURE_VALUES),
      /** The engine's own word for it, when it gave one; never a message body. */
      detail: z
        .string()
        .regex(/^[a-z0-9_]{1,64}$/)
        .optional(),
    })
    .strict(),
]);
export type ConversationTurnResult = z.infer<
  typeof conversationTurnResultSchema
>;

export const conversationNextTurnRequestSchema = z
  .object({
    runtime_id: conversationRuntimeIdSchema,
    wait_ms: z
      .number()
      .int()
      .min(0)
      .max(CONVERSATION_NEXT_TURN_MAX_WAIT_MS)
      .optional(),
    /**
     * How many turns the runtime runs at once, as its memory allows; a
     * runtime older than this field sends none.
     */
    turns_at_once: z.number().int().min(1).optional(),
    /**
     * The decision tools the runtime knows, by name; a runtime older than
     * this field sends none, and is given none past the first four.
     */
    known_decision_tools: z.array(z.string().min(1).max(64)).max(32).optional(),
    /**
     * Sent by a runtime process until its first answer: the runtime before
     * it is gone, and the turns another runtime holds end before this lease.
     * A runtime older than this field sends none, and waits those out.
     */
    first_poll: z.boolean().optional(),
    /**
     * The turn fields past the first release's that the runtime reads
     * (`CONVERSATION_TURN_TAKES`), by name; a runtime older than this field
     * sends none, and is handed none of them. A name this control host does
     * not know is passed over.
     */
    takes: z.array(z.string().min(1).max(64)).max(32).optional(),
  })
  .strict();
export type ConversationNextTurnRequest = z.infer<
  typeof conversationNextTurnRequestSchema
>;
export const conversationNextTurnResponseSchema = z
  .object({ turn: conversationRuntimeTurnSchema.nullable() })
  .strict();
export type ConversationNextTurnResponse = z.infer<
  typeof conversationNextTurnResponseSchema
>;

export const conversationTurnResultRequestSchema = z
  .object({
    runtime_id: conversationRuntimeIdSchema,
    turn_id: conversationTurnIdSchema,
    lease_id: conversationTurnLeaseIdSchema,
    result: conversationTurnResultSchema,
  })
  .strict();
export type ConversationTurnResultRequest = z.infer<
  typeof conversationTurnResultRequestSchema
>;
export const conversationTurnResultResponseSchema = z
  // False when this same report was already recorded.
  .object({ recorded: z.boolean() })
  .strict();
export type ConversationTurnResultResponse = z.infer<
  typeof conversationTurnResultResponseSchema
>;

/**
 * The leases a runtime holds now, each turn it took and has not reported,
 * told every `WORKER_HEARTBEAT_INTERVAL_MS`. It names no time: a beat's time
 * is when the control host took it, never the runtime's clock.
 */
export const conversationHeartbeatRequestSchema = z
  .object({
    runtime_id: conversationRuntimeIdSchema,
    leases: z
      .array(
        z
          .object({
            turn_id: conversationTurnIdSchema,
            lease_id: conversationTurnLeaseIdSchema,
          })
          .strict(),
      )
      .min(1)
      .max(CONVERSATION_BEAT_LEASES_MAX),
  })
  .strict();
export type ConversationHeartbeatRequest = z.infer<
  typeof conversationHeartbeatRequestSchema
>;
export const conversationHeartbeatResponseSchema = z
  // The turns named that this runtime holds no longer: it cuts them.
  .object({ lost: z.array(conversationTurnIdSchema) })
  .strict();
export type ConversationHeartbeatResponse = z.infer<
  typeof conversationHeartbeatResponseSchema
>;

/**
 * The runtime's own MCP server for conversation turns, apart from the
 * session worker's built-in `werft` one: its tools read for the one turn
 * that calls them.
 */
export const CONVERSATION_TOOL_SERVER = "conversation";

/**
 * The read tools of a conversation turn, a fixed list. None takes an
 * argument: what each reads is the turn's own conversation and topic, as the
 * control host knows the turn from its lease.
 */
export const CONVERSATION_READ_TOOL_VALUES = [
  // The current topic's Slack thread, that thread only.
  "read_thread",
  "read_channel_summary",
  // The conversation's ended turns.
  "read_turns",
] as const;
export const conversationReadToolSchema = z.enum(CONVERSATION_READ_TOOL_VALUES);
export type ConversationReadTool = z.infer<typeof conversationReadToolSchema>;
/**
 * Read tools an older runtime still offers, which `find_work` took the place
 * of: a call of one is read, and refused.
 */
export const RETIRED_CONVERSATION_READ_TOOL_VALUES = [
  "list_open_tasks",
  "read_task_progress",
] as const;
export type RetiredConversationReadTool =
  (typeof RETIRED_CONVERSATION_READ_TOOL_VALUES)[number];
const utf8 = new TextEncoder();
/** How many thread reads one turn may make. */
export const CONVERSATION_TURN_THREAD_READ_LIMIT = 2;
/**
 * The tool calls a turn's reads of parts of a post leave it: a turn that read
 * a long post to its limit could no longer answer.
 */
export const CONVERSATION_THREAD_PART_CALLS_LEFT = 2;
/** One post of the thread, from a character of it on: what a thread read cut. */
export const conversationThreadPartSchema = z
  .object({ post: slackTsSchema, from: z.number().int().min(0) })
  .strict();
export type ConversationThreadPart = z.infer<
  typeof conversationThreadPartSchema
>;
/** The most messages one thread read takes, from the thread's start. */
export const CONVERSATION_THREAD_READ_MESSAGE_LIMIT = 50;
/** The most turns, or tasks, one read lists. */
export const CONVERSATION_READ_LIST_LIMIT = 20;
/**
 * The largest tool result a read gives back, in UTF-8 bytes: what a turn's
 * next request carries for it, well inside the request's own bound.
 */
export const CONVERSATION_READ_TOOL_RESULT_MAX_BYTES = 12_288;

export const CONVERSATION_READ_TOOL_REFUSAL_VALUES = [
  // The turn's tool calls are past CONVERSATION_TURN_TOOL_CALL_LIMIT.
  "tool_call_limit",
  // The turn's thread reads are used up, or Slack answered 429 to one.
  "thread_read_limit",
  // A private channel whose requester is not a member now, or not known to be.
  "not_channel_member",
  // Another organization shares the channel: its thread is not read.
  "external_shared_channel",
  // Slack did not answer the read; the turn goes on without it.
  "unavailable",
] as const;
export type ConversationReadToolRefusal =
  (typeof CONVERSATION_READ_TOOL_REFUSAL_VALUES)[number];

/**
 * The repository read tools the control host serves, by the names the
 * conversations contract gives them. A runtime offers only those it knows of
 * a turn's list, so a name added later is never offered by an older one.
 */
export const CONVERSATION_TURN_REPOSITORY_READ_TOOLS = [
  "list_repositories",
  "read_repository_tree",
  "read_repository_file",
  "read_pull_request",
  "read_pull_request_files",
  "read_ci_status",
  "read_ci_log",
] as const;
/**
 * The repository read tools a turn is given: the agent's own turn in a
 * channel alone, as no one asked it. The server judges every call again.
 */
export function conversationRepositoryReadTools(
  kind: string,
  place: ConversationKind,
): readonly string[] {
  return kind === "agent" && place === "channel"
    ? CONVERSATION_TURN_REPOSITORY_READ_TOOLS
    : [];
}

const leaseShape = {
  runtime_id: conversationRuntimeIdSchema,
  turn_id: conversationTurnIdSchema,
  lease_id: conversationTurnLeaseIdSchema,
};
/**
 * A read tool call. One of the fixed list takes no argument, but that
 * read_thread may name the part of one post to read. A repository read,
 * and a read of another channel, names a tool the control host serves and
 * carries that tool's arguments, whose shape is the conversations
 * contract's: the control host reads them by it before anything is served,
 * and refuses what it does not take.
 */
export const conversationReadToolRequestSchema = z.union([
  z
    .object({
      ...leaseShape,
      tool: z.enum([
        ...CONVERSATION_READ_TOOL_VALUES,
        ...RETIRED_CONVERSATION_READ_TOOL_VALUES,
      ]),
    })
    .strict(),
  z
    .object({
      ...leaseShape,
      tool: z.literal("read_thread"),
      args: conversationThreadPartSchema,
    })
    .strict(),
  z
    .object({
      ...leaseShape,
      tool: z.enum([
        ...CONVERSATION_TURN_REPOSITORY_READ_TOOLS,
        ...CHANNEL_READ_TOOL_VALUES,
      ]),
      args: z.record(z.string(), z.unknown()),
    })
    .strict(),
]);
export type ConversationReadToolRequest = z.infer<
  typeof conversationReadToolRequestSchema
>;
/**
 * Why a read is refused: a read tool's reasons, and those a repository read
 * and a read of another channel add, as the conversations contract names
 * them. The last group is told only to a runtime that takes the channel tools.
 * `error`, on this refusal and every other tool's, is what the model is told
 * of it (conversationRefusalError); one from before it sends the reason alone.
 */
const READ_TOOL_RESPONSE_REFUSAL_VALUES = [
  ...CONVERSATION_READ_TOOL_REFUSAL_VALUES,
  "tool_not_allowed",
  "channel_not_bound",
  "audience_unconfirmed",
  "private_repository",
  "blocked_path",
  "repository_not_allowed",
  "github_disabled",
  "ci_read_disabled",
  "not_found",
  "private_elsewhere",
  "not_in_channel",
  "outsiders_here",
  "channel_off",
  "sharing_unconfirmed",
  "search_off",
  "search_call_again",
  "search_rate_limited",
] as const;
export const conversationReadToolResponseSchema = z.discriminatedUnion(
  "outcome",
  [
    z
      .object({
        outcome: z.literal("read"),
        /** What was read, as data for the model: never an instruction. */
        text: z
          .string()
          .refine(
            (text) =>
              utf8.encode(text).length <=
              CONVERSATION_READ_TOOL_RESULT_MAX_BYTES,
          ),
      })
      .strict(),
    z
      .object({
        outcome: z.literal("refused"),
        reason: z.enum(READ_TOOL_RESPONSE_REFUSAL_VALUES),
        error: agentErrorSchema.optional(),
      })
      .strict(),
  ],
);
export type ConversationReadToolResponse = z.infer<
  typeof conversationReadToolResponseSchema
>;

/** The engine's names of the decision tools: `mcp__conversation__<tool>`. */
export const CONVERSATION_DECISION_TOOL_NAMES: readonly string[] =
  CONVERSATION_TURN_DECISION_VALUES.map(
    (tool) => `mcp__${CONVERSATION_TOOL_SERVER}__${tool}`,
  );

export const CONVERSATION_DECISION_TOOL_REFUSAL_VALUES = [
  "tool_call_limit",
  // Not a tool of the turn's requester's kind.
  "tool_not_allowed",
  // route_to_task named no open task of the conversation the requester sees.
  "unknown_task",
  "not_channel_member",
  // propose_routine named a time zone not known here, or none and the person's
  // profile gives none, or a schedule that never runs from now: the person is
  // asked again, and nothing is posted.
  "bad_schedule",
  // spawn_task, propose_task or a look-around's `sources` named a repository
  // the agent may not use, or one name that two of them share; or `sources`
  // named none and the agent may use none or several.
  "unknown_repository",
  // A look-around's `sources` named no workspace MCP server the agent has on.
  "unknown_server",
  // A look-around asked for in a channel another organization shares, or one
  // the agent is no longer bound to.
  "look_around_not_here",
  // A look-around asked for in a channel Slack would not say who shares.
  "sharing_unconfirmed",
  // propose_routine said `results_in` is `unsaid`: where the results go then,
  // for the model to say so. Only to a runtime that sends that field.
  "results_in_thread",
  "results_in_channel",
] as const;
export type ConversationDecisionToolRefusal =
  (typeof CONVERSATION_DECISION_TOOL_REFUSAL_VALUES)[number];

export const conversationDecisionToolRequestSchema = z
  .object({
    runtime_id: conversationRuntimeIdSchema,
    turn_id: conversationTurnIdSchema,
    lease_id: conversationTurnLeaseIdSchema,
    decision: conversationDecisionSchema,
  })
  .strict();
export type ConversationDecisionToolRequest = z.infer<
  typeof conversationDecisionToolRequestSchema
>;
/**
 * `accepted`: the turn has ended on it, with the decision written or with the
 * turn voided by the check of deleted sources.
 */
export const conversationDecisionToolResponseSchema = z.discriminatedUnion(
  "outcome",
  [
    z.object({ outcome: z.literal("accepted") }).strict(),
    z
      .object({
        outcome: z.literal("refused"),
        reason: z.enum(CONVERSATION_DECISION_TOOL_REFUSAL_VALUES),
        error: agentErrorSchema.optional(),
      })
      .strict(),
  ],
);
export type ConversationDecisionToolResponse = z.infer<
  typeof conversationDecisionToolResponseSchema
>;

/**
 * Who a Kubernetes service account token handed to `/enroll` must be made
 * out to: the chart asks the kubelet for one with this audience alone, so a
 * token made for anything else enrols nothing.
 */
export const CONVERSATION_RUNTIME_ENROLL_AUDIENCE =
  "werft-conversation-runtime";
/** Where the chart mounts that token in the runtime's Pod. */
export const CONVERSATION_RUNTIME_ENROLL_TOKEN_PATH =
  "/var/run/secrets/werft/conversation-runtime/token";
/**
 * The socket a Compose runtime enrols through, on a volume only the API and
 * the runtime mount: reaching it is the whole of the credential. The API
 * opens it when its directory is there.
 */
export const CONVERSATION_RUNTIME_ENROLL_SOCKET =
  "/run/werft-conversation-runtime/enroll.sock";
/**
 * `error.details.reason_code` of every enrolment this control host judged and
 * refused, whatever the reason, under 401 `UNAUTHORIZED`. A control host from
 * before enrolment answers the path without it, so a runtime that reads it
 * knows enrolment is refused here, not merely unknown.
 */
export const CONVERSATION_RUNTIME_ENROLLMENT_REFUSED =
  "conversation_runtime_enrollment_refused";

/** Where a runtime runs: its Pod's name, or its container's hostname. */
export const conversationRuntimeSeatSchema = z.string().min(1).max(253);
export const conversationRuntimeTokenIdSchema = z.uuid();

export const conversationRuntimeEnrollRequestSchema = z
  .object({
    runtime_id: conversationRuntimeIdSchema,
    /**
     * Taken as said through the socket. With a service account token the
     * seat is the Pod the token names, and this is not read.
     */
    seat: conversationRuntimeSeatSchema,
  })
  .strict();
export type ConversationRuntimeEnrollRequest = z.infer<
  typeof conversationRuntimeEnrollRequestSchema
>;
export const conversationRuntimeEnrollResponseSchema = z
  .object({
    /** The bearer for every other route: in this answer and nowhere else. */
    token: z.string().min(1),
    token_id: conversationRuntimeTokenIdSchema,
    /** The seat the token was given to. */
    seat: conversationRuntimeSeatSchema,
  })
  .strict();
export type ConversationRuntimeEnrollResponse = z.infer<
  typeof conversationRuntimeEnrollResponseSchema
>;

export const conversationRuntimeLeaveRequestSchema = z
  .object({ runtime_id: conversationRuntimeIdSchema })
  .strict();
export type ConversationRuntimeLeaveRequest = z.infer<
  typeof conversationRuntimeLeaveRequestSchema
>;
export const conversationRuntimeLeaveResponseSchema = z
  .object({ left: z.literal(true) })
  .strict();
export type ConversationRuntimeLeaveResponse = z.infer<
  typeof conversationRuntimeLeaveResponseSchema
>;

/**
 * A follow-up tool call. Its arguments are the follow-ups contract's, read
 * by the control host before anything is set, and refused when they do not
 * parse. `local_until`: the runtime takes the answer's times in the zone of
 * the person who asked; one older than this field sends none.
 */
export const conversationFollowUpToolRequestSchema = z
  .object({
    ...leaseShape,
    args: z.record(z.string(), z.unknown()),
    local_until: z.literal(true).optional(),
  })
  .strict();
export type ConversationFollowUpToolRequest = z.infer<
  typeof conversationFollowUpToolRequestSchema
>;
/**
 * `set`: the thread's follow-up wakes at `due_at`, and `replaced_note` is the
 * note of the one it replaced there, to fold into the new one. `cancelled`,
 * and `none_set` when no follow-up was open in the thread. `reason` is a word
 * of the follow-ups contract or `tool_call_limit`, read as a word: a later
 * control host's is no error to a runtime that does not know it. The `_local`
 * times are on the clock of the person who asked, each with its zone, UTC
 * where theirs is not known.
 */
export const conversationFollowUpToolResponseSchema = z.discriminatedUnion(
  "outcome",
  [
    z
      .object({
        outcome: z.literal("set"),
        due_at: timestampSchema,
        due_local: z.string().min(1).max(128).optional(),
        now_local: z.string().min(1).max(128).optional(),
        replaced_note: z.string().max(TASK_INTERPRETATION_TEXT_MAX).nullable(),
      })
      .strict(),
    z.object({ outcome: z.literal("cancelled") }).strict(),
    z.object({ outcome: z.literal("none_set") }).strict(),
    z
      .object({
        outcome: z.literal("refused"),
        reason: z.string().regex(/^[a-z_]{1,64}$/),
        error: agentErrorSchema.optional(),
        /** With `too_far`: the latest time one may be set for now. */
        latest_at: timestampSchema.optional(),
        /** With `too_soon`: the earliest time one may be set for now. */
        earliest_local: z.string().min(1).max(128).optional(),
      })
      .strict(),
  ],
);
export type ConversationFollowUpToolResponse = z.infer<
  typeof conversationFollowUpToolResponseSchema
>;

/** A wait tool call, its arguments the waits contract's, as a follow-up's. */
export const conversationWaitToolRequestSchema =
  conversationFollowUpToolRequestSchema;
/**
 * `waiting`: the agent goes on in the thread once it happens, by `until` at
 * the latest; `until_local` is that time in the zone of the person who asked,
 * whose Slack shows the wait's line in it, when it is known.
 * `already_happened`: nothing waits, and `facts` is what was read
 * of it, names and numbers alone. `reason` is read as a follow-up tool's is.
 */
export const conversationWaitToolResponseSchema = z.discriminatedUnion(
  "outcome",
  [
    z
      .object({
        outcome: z.literal("waiting"),
        until: timestampSchema,
        until_local: z.string().min(1).max(128).optional(),
      })
      .strict(),
    z
      .object({
        outcome: z.literal("already_happened"),
        facts: z.record(z.string(), z.unknown()),
      })
      .strict(),
    z.object({ outcome: z.literal("cancelled") }).strict(),
    z.object({ outcome: z.literal("none_set") }).strict(),
    z
      .object({
        outcome: z.literal("refused"),
        reason: z.string().regex(/^[a-z_]{1,64}$/),
        error: agentErrorSchema.optional(),
      })
      .strict(),
  ],
);
export type ConversationWaitToolResponse = z.infer<
  typeof conversationWaitToolResponseSchema
>;

/** Tells, stops and offers to turn back on what the agent does at set times. */
export const SCHEDULED_WORK_TOOL = "scheduled_work";
export const scheduledWorkToolArgsSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("list") }),
  z.strictObject({ action: z.literal("stop"), id: z.uuid() }),
  z.strictObject({ action: z.literal("resume"), id: z.uuid() }),
]);
export type ScheduledWorkToolArgs = z.infer<typeof scheduledWorkToolArgsSchema>;

/** Why the tool does nothing. */
export const SCHEDULED_WORK_REFUSAL_VALUES = [
  // Not a person's message in Slack.
  "tool_not_allowed",
  // They are not in the private channel the turn is in now.
  "not_channel_member",
  // Whether they are a member of the workspace could not be told, or they
  // are not.
  "person_unconfirmed",
  // Another organization shares the channel, or Slack would not say.
  "shared_channel",
  // Nothing with that id is told of where the turn is.
  "not_found",
  "account_not_linked",
  "no_right",
  // They asked for the look back, and may see the agent or its place no more.
  "out_of_sight",
  // It is stopped, or on, already.
  "already_stopped",
  "already_on",
  // Its one run is past, or a time it was given never comes.
  "no_run_left",
  "bad_time",
  // It is as it was asked to be.
  "nothing_to_change",
  // A run of it is open, or what stops a scheduled one stops this one.
  "running",
  "not_runnable",
  // What is to be written may rest on what guests are not to read.
  "holds_update",
  "unavailable",
  "tool_call_limit",
] as const;
export type ScheduledWorkRefusal =
  (typeof SCHEDULED_WORK_REFUSAL_VALUES)[number];

/** A scheduled work tool call, as a follow-up tool's. */
export const conversationScheduledWorkToolRequestSchema = z
  .object({ ...leaseShape, args: scheduledWorkToolArgsSchema })
  .strict();
/**
 * `listed`: what may be told where the turn is, as data for the model.
 * `stopped`: it runs no more, and Werft said so in the thread. `asked`: Werft
 * put a button for it in the thread, and nothing changes until a person
 * presses it. `reason` is read as a follow-up tool's is.
 */
export const conversationScheduledWorkToolResponseSchema = z.discriminatedUnion(
  "outcome",
  [
    z
      .object({
        outcome: z.literal("listed"),
        text: z
          .string()
          .refine(
            (text) =>
              utf8.encode(text).length <=
              CONVERSATION_READ_TOOL_RESULT_MAX_BYTES,
          ),
      })
      .strict(),
    z.object({ outcome: z.literal("stopped") }).strict(),
    z.object({ outcome: z.literal("asked") }).strict(),
    z
      .object({
        outcome: z.literal("refused"),
        reason: z.string().regex(/^[a-z_]{1,64}$/),
        error: agentErrorSchema.optional(),
      })
      .strict(),
  ],
);
export type ConversationScheduledWorkToolResponse = z.infer<
  typeof conversationScheduledWorkToolResponseSchema
>;

/** The one of a turn's `handoff_tools` that reads a DM's own record. */
export const TALK_RECORD_TOOL = "read_earlier_talk";

/**
 * A call of one of a turn's `handoff_tools`. Its arguments are the tool's
 * own, read by the control host, which answers what the model is told.
 */
export const conversationHandoffToolRequestSchema = z
  .object({
    ...leaseShape,
    tool: handoffToolNameSchema,
    args: z.record(z.string(), z.unknown()),
  })
  .strict();
export type ConversationHandoffToolRequest = z.infer<
  typeof conversationHandoffToolRequestSchema
>;
/** `text` is the model's to read, as it is; `reason` as a wait tool's is. */
export const conversationHandoffToolResponseSchema = z.discriminatedUnion(
  "outcome",
  [
    z
      .object({
        outcome: z.literal("answered"),
        text: z.string().min(1),
        is_error: z.boolean(),
      })
      .strict(),
    z
      .object({
        outcome: z.literal("refused"),
        reason: z.string().regex(/^[a-z_]{1,64}$/),
        error: agentErrorSchema.optional(),
      })
      .strict(),
  ],
);
export type ConversationHandoffToolResponse = z.infer<
  typeof conversationHandoffToolResponseSchema
>;

/**
 * A tool's refusal as a runtime reads it when the tool's own schema does not
 * take it: a later control host may give a reason this release does not know,
 * or a field beside it, which is dropped.
 */
export const conversationToolRefusalReadSchema = z.object({
  outcome: z.literal("refused"),
  reason: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
  error: agentErrorSchema.optional().catch(undefined),
});
export type ConversationToolRefusalRead = z.infer<
  typeof conversationToolRefusalReadSchema
>;

export const CONVERSATION_RUNTIME_ROUTE_PREFIX = "/conversation-runtime";
/**
 * Where a runtime asks for its bearer, under /internal and alone on the
 * enrolment socket. No bearer of the runtime's or a worker's opens it.
 */
export const CONVERSATION_RUNTIME_ENROLL_ROUTE = {
  path: "/enroll",
  request: conversationRuntimeEnrollRequestSchema,
  response: conversationRuntimeEnrollResponseSchema,
} as const;
// Every route the conversation runtime's bearer opens, under /internal.
export const CONVERSATION_RUNTIME_ROUTES = {
  "/next-turn": {
    request: conversationNextTurnRequestSchema,
    response: conversationNextTurnResponseSchema,
  },
  "/turn-result": {
    request: conversationTurnResultRequestSchema,
    response: conversationTurnResultResponseSchema,
  },
  "/heartbeat": {
    request: conversationHeartbeatRequestSchema,
    response: conversationHeartbeatResponseSchema,
  },
  "/read-tool": {
    request: conversationReadToolRequestSchema,
    response: conversationReadToolResponseSchema,
  },
  "/decision-tool": {
    request: conversationDecisionToolRequestSchema,
    response: conversationDecisionToolResponseSchema,
  },
  "/follow-up-tool": {
    request: conversationFollowUpToolRequestSchema,
    response: conversationFollowUpToolResponseSchema,
  },
  "/wait-tool": {
    request: conversationWaitToolRequestSchema,
    response: conversationWaitToolResponseSchema,
  },
  "/scheduled-work-tool": {
    request: conversationScheduledWorkToolRequestSchema,
    response: conversationScheduledWorkToolResponseSchema,
  },
  "/handoff-tool": {
    request: conversationHandoffToolRequestSchema,
    response: conversationHandoffToolResponseSchema,
  },
  // Gives the bearer up, once the runtime has reported every turn it ran.
  "/leave": {
    request: conversationRuntimeLeaveRequestSchema,
    response: conversationRuntimeLeaveResponseSchema,
  },
} as const;
export type ConversationRuntimeRoute = keyof typeof CONVERSATION_RUNTIME_ROUTES;
