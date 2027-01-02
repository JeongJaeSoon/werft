import { z } from "zod";
import { SESSION_STATE_VALUES } from "../domain/session-state.ts";
import {
  attemptIdSchema,
  opaqueCursorSchema,
  requestIdSchema,
  requiredUnknownSchema,
  sessionIdSchema,
  timestampSchema,
  turnIdSchema,
} from "../shared/index.ts";
import { FILES_WITHHELD_VALUES } from "./output.ts";
import { admissionStateSchema, SESSION_STATUS_VALUES } from "./session.ts";

export const SESSION_EVENT_NAMES = [
  "system",
  "assistant",
  "tool_use",
  "tool_result",
  "question",
  "result",
  "status",
  "error",
] as const;
export const SSE_SCHEMA_VERSION = 1;
/**
 * The `error` event code for a provider call a monthly budget account
 * refused; `data.budget_owner` (`user`, `team` or `agent`) says whose. Written once
 * per turn. Carried as an extra field: the worker sends `error` events too,
 * and a field the schema named would refuse a value an older worker sent.
 */
export const BUDGET_ACCOUNT_REFUSED_EVENT_CODE = "BUDGET_EXCEEDED";
/**
 * The `error` event code for a session's model call held because the
 * installation's own addresses could not be told for longer than a restart
 * takes: its grant was refused, so it is not the provider's failure.
 * `data.reason_code` is `installation_hosts_pending` for a public endpoint
 * waiting on them and `installation_hosts_unavailable` for a private one that
 * is not granted without them, and `data.cause`, when
 * the API saw one, says what the operator fixes (the installation status
 * names it too). Written once per attempt since its last completed turn.
 */
export const INSTALLATION_HOSTS_PENDING_EVENT_CODE =
  "INSTALLATION_HOSTS_PENDING";
export type InstallationHostsHeldReason =
  | "installation_hosts_pending"
  | "installation_hosts_unavailable";
/** The `error` event code for an attempt cut because its model left the list. */
export const MODEL_NOT_ALLOWED_EVENT_CODE = "MODEL_NOT_ALLOWED";
/**
 * Why the session's model stopped being allowed, as `data.cause` of that
 * event: the connection's list no longer has it, or the connection is gone
 * altogether. Events written before the field are `model_removed`.
 */
export const MODEL_CUT_CAUSE_VALUES = [
  "model_removed",
  "connection_removed",
] as const;
export type ModelCutCause = (typeof MODEL_CUT_CAUSE_VALUES)[number];
// A status event reports the session's projected status, or a control step
// that no stored status names: an interrupt the worker has taken and is
// waiting on the engine's terminal for (`interrupting`), and the engine
// having stopped the turn on that interrupt (`engine_stopped`). The
// latter is the interrupt's effect; the turn is `interrupted` only once its
// checkpoint is committed, which may come later or not at all.
export const STATUS_EVENT_PHASE_VALUES = [
  ...SESSION_STATUS_VALUES,
  "interrupting",
  "engine_stopped",
] as const;
export const statusEventPhaseSchema = z.enum(STATUS_EVENT_PHASE_VALUES);

// The `system` subtypes the control plane writes, as opposed to the
// engine's: a reader may act on these without reading any engine output.
// They ride the v1 `system` event, whose payload is open, so a reader that
// does not know one shows it as an ordinary system line.
export const PLATFORM_SYSTEM_SUBTYPE_VALUES = [
  "session_closed",
  "input_wait",
  "context_gap_detected",
  "checkpoint_objects_lost",
  // Never stored: in place of the `event_count` events of an archive file the
  // object store lost. `turn_ids`: the turns some of them may have been of.
  "archived_events_lost",
  "checkpoint_restore_failed",
  "checkpoint_restore_fallback",
  "startup_failed",
  "transcript_near_limit",
  "execution_revoked",
  "execution_restored",
  "source_deleted",
  "emergency_stopped",
  // Its agent was deleted: what ran or waited in the session ended.
  "agent_deleted",
  // An owner hid its conversation: the same, and a later message goes on.
  "conversation_hidden",
  "recovery_decision",
  "transcript_limit_reached",
  "workspace_limit_mode",
  "approval_checkpoint_failed",
  "repository_restore_failed",
  // What a repository's configuration asked the agent to run, and how it went.
  "repository_commands",
  "repository_command_result",
  "repository_commands_stopped",
  "repository_environment",
  "repository_attachment_config",
  "repository_docker_no_recipient",
  // Written by a worker: what came of the tool versions the repository's files
  // ask for (ToolOutcome), when one was installed or could not be had.
  "tool_versions",
  "isolation_lowered",
  "worker_image_replaced",
  // Stored as `agent_release_changed`, which a running server of an earlier
  // release looks for; readers get `agent_settings_changed`.
  "agent_release_changed",
  "agent_settings_changed",
  // No longer written; stored sessions still hold it.
  "model_migrated",
  "catalog_mcp_skipped",
  "no_approver",
  "unattended_refusal",
  // A push or a pull request the platform makes after a turn did not happen.
  "github_action_failed",
  // GitHub, asked later, has the pull request of a call whose answer never
  // came (pullRequestFoundOf).
  "pull_request_found",
  // Written by a worker: a turn runs without an MCP server's tools, for one
  // of MCP_SERVER_LEFT_OUT_FOR (mcpServerLeftOutOf).
  "mcp_server_left_out",
  // Written by a worker, not the control plane: background work it stopped
  // before an idle exit, by command name (stoppedBackgroundCommands), with
  // `reason: "seat_handover"` when it was stopped early for a waiting person,
  // `"worker_change"` when it was so that a new worker takes the next turn,
  // `"turn_interrupted"` when it went with a turn that was interrupted,
  // `"session_paused"` when it went with a session that was paused,
  // `"asker_gone"` when whoever asked for it may not ask any more. The
  // control plane stores STOPPED_BY_PERSON_FIELD beside a wrong reason and
  // STOP_UNEXPLAINED_FIELD beside one no reader is told, and writes the event
  // itself, `"worker_gone"`, for a worker that did not.
  "background_tasks_stopped",
  // Paths a restored checkpoint left out (unrestoredPathsOf).
  "workspace_paths_not_restored",
  // Stash entries a restored checkpoint did not carry (stashLeftOutOf).
  "workspace_stash_not_restored",
  // A checkpoint merged onto a branch that moved on (replacedBaseOf).
  "workspace_base_missing",
  // The last workspace went with its worker and no checkpoint of it could be
  // brought back: the session started on a new one.
  "workspace_started_over",
  // An idle worker went without what it could not save (unsavedWorkOf).
  "unsaved_work_dropped",
  // A session went on from its last save (continuedFromSaveOf).
  "continued_from_save",
  // A task an earlier release set aside, open, by the rule that came due.
  "task_dormant",
  // A turn stopped before a tool to give its slot to another owner's
  // session, and the start of the turn that carries it on.
  "turn_yielded",
  "turn_yield_resumed",
  // A turn stopped before a tool because it had run long; the turn it
  // names carries it on. Nothing failed.
  "turn_ran_long",
  // A turn stopped before a tool because its worker was told to stop; the
  // turn it names carries it on in another worker. Nothing failed.
  "turn_worker_drained",
  // A turn drains kept cutting before any tool finished: nothing carries it
  // on, and the next message does.
  "turn_drain_held",
  // Written by a worker: a wakeup the engine set for itself, one that went
  // without firing, by WAKEUP_DROP_REASON_VALUES, and one that fired, right
  // before the answer it woke for. A control plane that lacks these stores
  // them as engine events for good, so they reach it a release before any
  // worker writes them.
  "wakeup_set",
  "wakeup_dropped",
  "wakeup_fired",
  // A person's, a Slack bot's or an API key's turn started in a look-around
  // run's session, which from then on is an ordinary one that may write.
  "look_around_interjected",
] as const;
/** Why a `wakeup_dropped` wakeup never fired. */
export const WAKEUP_DROP_REASON_VALUES = [
  "idle_exit",
  "drained",
  "parked",
  // A person stopped the turn, so the engine's calls between turns are refused.
  "turn_stopped",
  "budget",
  // The answers it woke for came out the same three times running.
  "repeated",
  // A person turned the session's wakeups off.
  "turned_off",
  "paused",
  "failed",
] as const;
export type WakeupDropReason = (typeof WAKEUP_DROP_REASON_VALUES)[number];
// The wakeup notices a worker writes. `at` is when the wakeup was due, as
// the engine set it.
export const wakeupSetEventDataSchema = z
  .object({
    type: z.literal("system"),
    subtype: z.literal("wakeup_set"),
    at: timestampSchema,
  })
  .strict();
export const wakeupFiredEventDataSchema = z
  .object({
    type: z.literal("system"),
    subtype: z.literal("wakeup_fired"),
    at: timestampSchema,
  })
  .strict();
export const wakeupDroppedEventDataSchema = z
  .object({
    type: z.literal("system"),
    subtype: z.literal("wakeup_dropped"),
    reason: z.enum(WAKEUP_DROP_REASON_VALUES),
    at: timestampSchema,
  })
  .strict();
// Why an approval request waits without the checkpoint the worker tried to
// take for it, so a crash during the wait cannot resume it: the capture
// failed, ran past the wait's time limit, or the control plane could not
// verify what it captured.
export const APPROVAL_CHECKPOINT_FAILURE_VALUES = [
  "capture_failed",
  "capture_timed_out",
  "verification_failed",
] as const;
export const approvalCheckpointFailureSchema = z.enum(
  APPROVAL_CHECKPOINT_FAILURE_VALUES,
);
export const approvalCheckpointFailedEventDataSchema = z
  .object({
    type: z.literal("system"),
    subtype: z.literal("approval_checkpoint_failed"),
    request_id: requestIdSchema,
    reason: approvalCheckpointFailureSchema,
  })
  .strict();
// An attached repository a worker could not fetch again at the commit the
// session recorded for it. Written once per recorded commit; the session
// hands the repository out no more until the agent attaches it again.
export const repositoryRestoreFailedEventDataSchema = z
  .object({
    type: z.literal("system"),
    subtype: z.literal("repository_restore_failed"),
    repository_id: z.string().min(1),
    commit: z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/),
  })
  .strict();
// The installation catalog MCP server the session's release names was
// retired, so the session runs without it. Written once per session, by the
// first claim that leaves it out.
export const catalogMcpSkippedEventDataSchema = z
  .object({
    type: z.literal("system"),
    subtype: z.literal("catalog_mcp_skipped"),
    server: z.string().min(1).max(32),
  })
  .strict();
/**
 * Where a request was asked, which decides who may answer it. A session its
 * starter keeps to themselves is `private_session` wherever it was asked.
 */
export const APPROVAL_PLACE_VALUES = [
  "private_session",
  "public_channel",
  "private_channel",
  "dm",
  "console",
  "api",
  "scheduled",
] as const;
export const approvalPlaceSchema = z.enum(APPROVAL_PLACE_VALUES);
export type ApprovalPlace = z.infer<typeof approvalPlaceSchema>;
// A request refused at once because no one may answer it where it was asked.
// Written once per request, however often its registration comes again.
export const noApproverEventDataSchema = z
  .object({
    type: z.literal("system"),
    subtype: z.literal("no_approver"),
    request_id: requestIdSchema,
    place: approvalPlaceSchema,
  })
  .strict();
// A request of a routine's run, refused without asking anyone as no one is
// there to answer. Written once per request. `tool` is absent for a question;
// `reason` is auto mode's own words, when it refused the call.
export const unattendedRefusalEventDataSchema = z
  .object({
    type: z.literal("system"),
    subtype: z.literal("unattended_refusal"),
    request_id: requestIdSchema,
    tool: z.string().min(1).optional(),
    reason: z.string().min(1).optional(),
  })
  .strict();
export const GITHUB_ACTION_FAILURE_VALUES = [
  "push_failed",
  "push_cancelled",
  "pr_failed",
  "pr_closed",
  "pr_uncertain",
] as const;
export type GitHubActionFailure = (typeof GITHUB_ACTION_FAILURE_VALUES)[number];
// `parked` when a park commits, `expired` when a parked group's last
// requests expire, `held` when they expire while the platform's park keeps
// the session paused on them, still taking an answer, `ended` when they
// expire with no save point to pause on and the turn ends there, `lost` when
// the worker that held them went away first, `team_changed` when the agent's
// managing team changed and cancelled them, `unused` when the turn that went
// on with their allows ended without the calls. It reports a stage of the
// wait; each request's own outcome is still the question and status events'.
export const INPUT_WAIT_STAGE_VALUES = [
  "parked",
  "expired",
  "held",
  "ended",
  "lost",
  "team_changed",
  "unused",
] as const;
export const inputWaitEventDataSchema = z
  .object({
    type: z.literal("system"),
    subtype: z.literal("input_wait"),
    stage: z.enum(INPUT_WAIT_STAGE_VALUES),
    request_ids: z.array(requestIdSchema).min(1),
  })
  .strict();

// Engine-neutral fields. The session's runtime codec adds them beside the
// v1 payload when an event is stored; everything outside the runtime
// adapters reads these and never the engine's own fields, which stay in
// v1 for API compatibility as opaque values.
const ENGINE_SPECIFIC =
  "Engine-specific and opaque: its shape belongs to the session's runtime and may be absent for another one. Read the engine-neutral fields instead.";
const opaque = <T extends z.ZodType>(schema: T) =>
  schema.meta({ description: ENGINE_SPECIFIC });

export const toolCallSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  input: requiredUnknownSchema,
});
export const toolResultSchema = z.object({
  tool_call_id: z.string().min(1),
  // Null when the engine said something other than true or false.
  is_error: z.boolean().nullable(),
  text: z.string(),
  // The call never ran: it was refused before it started, or its turn was
  // stopped before it. Absent on a call that ran, whatever its result.
  not_run: z.literal(true).optional(),
});
// What a reader shows for a `system` event the engine wrote; the platform's
// own subtypes are PLATFORM_SYSTEM_SUBTYPE_VALUES and carry none.
export const ENGINE_EVENT_CATEGORY_VALUES = [
  "started",
  "thinking",
  "workspace",
  "internal",
  "other",
] as const;
export const engineEventSchema = z.object({
  name: z.string(),
  category: z.enum(ENGINE_EVENT_CATEGORY_VALUES),
});
export const turnEndSchema = z.object({
  outcome: z.string().min(1),
  is_error: z.boolean(),
  terminal_reason: z.string().min(1).nullable(),
  // Input plus output tokens, when the engine counted any.
  tokens: z.number().nonnegative().nullable(),
});
export const runtimeRefSchema = z.object({
  kind: z.string().min(1),
  // The engine's own id for the session, not the platform's.
  session_ref: z.string().min(1).nullable(),
});

const assistantMessagePayloadSchema = z.object({
  type: z.literal("assistant"),
  message: opaque(requiredUnknownSchema.optional()),
  parent_tool_use_id: z.string().min(1).nullable().optional(),
  // The number the provider gave the answer this is a part of.
  provider_message_id: z.string().min(1).optional(),
  text: z.string().optional(),
  thinking: z.string().optional(),
  tool_call: toolCallSchema.optional(),
});

// Per-kind payloads: the worker projects native SDK messages into these and the
// server wraps them into the public envelope.
export const sessionEventVariants = {
  system: z.object({
    event: z.literal("system"),
    data: z.looseObject({
      type: z.literal("system"),
      engine_event: engineEventSchema.optional(),
      native_type: opaque(z.unknown().optional()),
      schema_version: opaque(z.unknown().optional()),
      sdk_version: opaque(z.unknown().optional()),
      correlation_id: opaque(z.unknown().optional()),
    }),
  }),
  assistant: z.object({
    event: z.literal("assistant"),
    data: assistantMessagePayloadSchema.extend({
      continues: z.literal(true).optional().meta({
        description:
          "`text` goes straight on from the previous `assistant` event's: join the two with nothing between them. A very long answer is sent as several events.",
      }),
    }),
  }),
  tool_use: z.object({
    event: z.literal("tool_use"),
    data: assistantMessagePayloadSchema,
  }),
  tool_result: z.object({
    event: z.literal("tool_result"),
    // Any value the engine sent; an object carries `tool_result`
    // (toolResultSchema) once the codec read it.
    data: requiredUnknownSchema.meta({
      description: `${ENGINE_SPECIFIC} An object here carries the engine-neutral \`tool_result\` field: { tool_call_id, is_error, text, not_run? }. \`not_run\` is \`true\` when the call never ran.`,
    }),
  }),
  question: z.object({
    event: z.literal("question"),
    data: z.object({
      request_id: requestIdSchema,
      tool_use_id: z.string().min(1),
      kind: z.enum(["permission", "question"]),
      tool: z.string().min(1).optional(),
      input: requiredUnknownSchema,
      // When the control plane stops taking answers for it. Absent on
      // questions an older worker published itself.
      expires_at: timestampSchema.optional(),
    }),
  }),
  result: z.object({
    event: z.literal("result"),
    data: z.looseObject({
      type: z.literal("result"),
      subtype: opaque(z.string().min(1).optional()),
      session_id: opaque(z.string().min(1).optional()),
      usage: opaque(requiredUnknownSchema.optional()),
      turn: turnEndSchema.optional(),
      runtime: runtimeRefSchema.optional(),
      background: z
        .object({
          running: z.boolean(),
          failed: z.boolean(),
          ended_meanwhile: z.boolean(),
        })
        .optional()
        .meta({
          description:
            "Present on a `result` that ends an answer the engine gave on its own after its turn, for example once background work ended. `running` is `true` while other background work of the session still runs, so the answer is news on the way and not the result. `failed` is `true` when background work failed since the engine's previous `result`, or the answer itself did. `ended_meanwhile` is `true` when background work ended while the answer was given, so another answer about it may follow. Absent from an older worker.",
        }),
    }),
  }),
  status: z.object({
    event: z.literal("status"),
    data: z.looseObject({
      phase: statusEventPhaseSchema,
      admission_state: admissionStateSchema.optional(),
      // Set on the event a rename or a generated title writes: the
      // session's title from then on.
      title: z.string().min(1).optional(),
    }),
  }),
  error: z.object({
    event: z.literal("error"),
    data: z.looseObject({
      message: z.string().min(1),
      // MODEL_NOT_ALLOWED: the session takes no new turn because its model
      // left the connection's list (`model`, `connection_id`), or the proxy
      // cut the attempt because the connection is gone.
      code: z.string().min(1).optional(),
    }),
  }),
} as const;

const v = sessionEventVariants;

// What the control plane stores beside an event (neutral-event.ts) and a
// reader gets merged into its data. Named on what is read only: a worker
// never sends it, and the variants above are what a worker's request is
// checked against.
const afterTurn = {
  after_turn: z.literal(true).optional().meta({
    description:
      "Present (`true`) on an event its attempt published while it had no turn open, for example an answer the engine gave on its own once background work ended. The envelope's `turn_id` then names the turn that attempt ended last, and the event came after that turn's `result`. Absent otherwise.",
  }),
};
const publishedVariants = {
  ...v,
  system: v.system.extend({ data: v.system.shape.data.extend(afterTurn) }),
  assistant: v.assistant.extend({
    data: v.assistant.shape.data.extend(afterTurn),
  }),
  tool_use: v.tool_use.extend({
    data: v.tool_use.shape.data.extend(afterTurn),
  }),
  question: v.question.extend({
    data: v.question.shape.data.extend(afterTurn),
  }),
  result: v.result.extend({ data: v.result.shape.data.extend(afterTurn) }),
} as const;
const p = publishedVariants;
type EventVariant = (typeof publishedVariants)[keyof typeof publishedVariants];

const sseEnvelopeSchema = z.object({
  schema_version: z.literal(SSE_SCHEMA_VERSION),
  session_id: sessionIdSchema,
  turn_id: turnIdSchema.nullable(),
  attempt_id: attemptIdSchema.nullable(),
  source_deleted_at: timestampSchema.optional().meta({
    description:
      "Present on an event of a turn whose instruction Slack deleted (the turn's `source_deleted_at`): its text is left out. An `assistant` or `tool_use` keeps its `type` and the tool call's `id` and `name`, with an empty `input`; a `tool_result` keeps `tool_result.tool_call_id` and `is_error` with an empty `text`; a `question` an empty `input`; a `result` its `type`, `subtype`, `usage`, `turn` (with a null `terminal_reason`) and `runtime`; an engine's `system` event its `type` and `engine_event`, the platform's own as it is, but for the `reason` of `unattended_refusal`; an `error` its `code`, with a fixed `message`; a `status` event no `title`. Absent otherwise. A client that already streamed the event reads it again to see it withheld.",
  }),
  files_withheld: z.enum(FILES_WITHHELD_VALUES).optional().meta({
    description:
      "Present on an event of a turn whose files are given to nobody, as `withheld` of `GET /v1/sessions/{id}/outputs` says why: what its tools were told and returned is left out. An `assistant` or `tool_use` with a tool call keeps that call's `id` and `name`, with an empty `input`, and the agent's own `text`; one a subagent wrote keeps no `text`; a `tool_result` keeps `tool_result.tool_call_id` and `is_error` with an empty `text`; a `question` of `kind` `permission` keeps an empty `input`, and one the agent asked in words stays as it is; a `system` event of `workspace_paths_not_restored` names no path, and one of `unattended_refusal` gives no `reason`. Absent otherwise, and from a server older than the field.",
  }),
  occurred_at: timestampSchema.meta({
    description:
      "When the event happened: for an engine event, when the worker published it; for a control-plane event, when the control plane recorded it. A new event is stamped no earlier than the one before it in `id` order; events stored before that rule may still go back. Order and resume by `id`, not by this time: events can share it.",
  }),
});

function record<V extends EventVariant>(variant: V) {
  return variant.extend({ id: opaqueCursorSchema });
}
function frame<V extends EventVariant>(variant: V) {
  return z.object({
    id: opaqueCursorSchema,
    event: variant.shape.event,
    data: sseEnvelopeSchema.extend({ data: variant.shape.data }),
  });
}

export const sessionEventPayloadSchema = z.discriminatedUnion("event", [
  v.system,
  v.assistant,
  v.tool_use,
  v.tool_result,
  v.question,
  v.result,
  v.status,
  v.error,
]);
// Stored/projected event: server-assigned cursor plus kind and payload.
export const sessionEventSchema = z.discriminatedUnion("event", [
  record(p.system),
  record(p.assistant),
  record(p.tool_use),
  record(p.tool_result),
  record(p.question),
  record(p.result),
  record(p.status),
  record(p.error),
]);
// Public SSE frame: `id` is the replay cursor, `data` is the versioned envelope.
export const sseEventSchema = z.discriminatedUnion("event", [
  frame(p.system),
  frame(p.assistant),
  frame(p.tool_use),
  frame(p.tool_result),
  frame(p.question),
  frame(p.result),
  frame(p.status),
  frame(p.error),
]);
/** How a session the caller sees stands right after it changed. */
export const consoleSessionChangeSchema = z.object({
  session_id: z.uuid(),
  status: z.enum(SESSION_STATUS_VALUES),
  state: z.enum(SESSION_STATE_VALUES).optional().meta({
    description:
      "As the session's own `state`. Absent from a server older than the field.",
  }),
  open_request_ids: z.array(z.string()).meta({
    description:
      "The requests of the session a person can still answer now, as GET /v1/sessions/{id}/pending-requests lists them; empty when none.",
  }),
});

// A frame of GET /v1/console/stream. `resync` stands for changes that may
// have gone untold (the server's listener came back): read everything again.
export const consoleEventSchema = z.discriminatedUnion("event", [
  z.object({
    event: z.literal("sessions"),
    data: z.object({ items: z.array(consoleSessionChangeSchema).min(1) }),
  }),
  z.object({
    event: z.literal("talk"),
    data: z.object({ agent_id: z.uuid() }),
  }),
  z.object({ event: z.literal("resync"), data: z.object({}) }),
]);

// A stored row as it is read: the payload a worker sent with the fields
// stored beside it.
const storedEventPayloadSchema = z.discriminatedUnion("event", [
  p.system,
  p.assistant,
  p.tool_use,
  p.tool_result,
  p.question,
  p.result,
  p.status,
  p.error,
]);

// A stored row the contract does not read (written before every writer was
// held to it) would otherwise stop each read at that row for good:
// no page past it could be served and the cursor could never move on. It
// reads instead as an `error` event under its own cursor. This code is not
// terminal; the session's state is read from the session, not from here.
// The flip side: a reader cannot tell such a row from one a newer writer
// stored, so widening this contract (a new kind or enum value) must reach
// every reader before any writer uses it.
export const UNREADABLE_EVENT_CODE = "EVENT_UNREADABLE";

// `after_turn` is the control plane's to set, and only ever to true. A
// payload that came with a key of that name is read without it: the row was
// taken from its worker, and must not become unreadable for it.
function withoutForeignMark(data: unknown): unknown {
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return data;
  }
  const { after_turn: mark, ...rest } = data as Record<string, unknown>;
  return mark === undefined || mark === true ? data : rest;
}

export function readStoredEvent(
  event: string,
  data: unknown,
): { payload: SessionEventPayload; readable: boolean } {
  const parsed = storedEventPayloadSchema.safeParse({
    event,
    data: withoutForeignMark(data),
  });
  if (parsed.success) return { payload: parsed.data, readable: true };
  return {
    payload: {
      event: "error",
      data: {
        message: "This event could not be read and was replaced",
        code: UNREADABLE_EVENT_CODE,
      },
    },
    readable: false,
  };
}

export type SessionEventName = (typeof SESSION_EVENT_NAMES)[number];
export type ToolCall = z.infer<typeof toolCallSchema>;
export type ToolResult = z.infer<typeof toolResultSchema>;
export type EngineEvent = z.infer<typeof engineEventSchema>;
export type EngineEventCategory = EngineEvent["category"];
export type TurnEnd = z.infer<typeof turnEndSchema>;
export type StatusEventPhase = z.infer<typeof statusEventPhaseSchema>;
export type InputWaitEventData = z.infer<typeof inputWaitEventDataSchema>;
export type ApprovalCheckpointFailure = z.infer<
  typeof approvalCheckpointFailureSchema
>;
export type SessionEventPayload = z.infer<typeof sessionEventPayloadSchema>;
export type SessionEvent = z.infer<typeof sessionEventSchema>;
export type SseEvent = z.infer<typeof sseEventSchema>;
export type ConsoleSessionChange = z.infer<typeof consoleSessionChangeSchema>;
export type ConsoleEvent = z.infer<typeof consoleEventSchema>;
