import { z } from "zod";
import {
  slackPermalinkSchema,
  slackStartChannelSchema,
  surfaceKindSchema,
} from "../agents/surfaces.ts";
import {
  HANDED_FILE_STATE_VALUES,
  messageFileSchema,
} from "../domain/message-files.ts";
import {
  SENT_FILE_KEPT_VALUES,
  UNCHECKED_WHY_VALUES,
} from "../domain/sent-file.ts";
import {
  TURN_FILE_UNREAD_VALUES,
  turnFileIdSchema,
} from "../domain/turn-file-unread.ts";
import {
  attemptIdSchema,
  epochSchema,
  pageSchema,
  paginationQuerySchema,
  personSchema,
  receiptIdSchema,
  revisionSchema,
  sessionIdSchema,
  timestampSchema,
  turnIdSchema,
} from "../shared/index.ts";
import { messageTextSchema } from "../shared/message-text.ts";
import { FILES_WITHHELD_VALUES } from "./output.ts";
import { receiptStatusSchema } from "./receipt.ts";
import { attemptStateSchema, turnStatusSchema } from "./session.ts";

export const sessionMessageSchema = z
  .object({ message: messageTextSchema })
  .strict();
export const postSessionMessageResponseSchema = z.object({
  turn_id: turnIdSchema,
  receipt_id: receiptIdSchema,
  receipt_status: receiptStatusSchema,
  // Absent from a server older than it, and whenever the input woke nothing.
  resumed: z.literal(true).optional().meta({
    description:
      "Present when this input woke a session paused on expired requests or for heavy token use.",
  }),
  // Absent from a server older than it, and whenever nothing held the input.
  held_by: z.literal("session_limit").optional().meta({
    description:
      "Present when a person's input did not wake a session paused for heavy token use because its spend is past the session's cost or token limit: the input stays queued until an owner raises the limit.",
  }),
});

export const attemptSummarySchema = z.object({
  attempt_id: attemptIdSchema,
  state: attemptStateSchema,
  lease_epoch: epochSchema,
  execution_generation: epochSchema,
  started_at: timestampSchema.nullable(),
  ended_at: timestampSchema.nullable(),
});
const count = z.number().int().nonnegative();

export const turnContextSchema = z.object({
  tokens: count.meta({
    description:
      "Tokens of the last call the agent itself made in the turn, prompt and answer together: what the next turn sends the model again, before its own input. A subagent's calls are not counted.",
  }),
  window: z.number().int().positive().nullable().meta({
    description:
      "The model's context window as the engine reported it at the end of the turn; null when it did not say.",
  }),
  model: z.string().min(1).nullable().meta({
    description: "The model that made that last call; null when unknown.",
  }),
  compacted_from_tokens: count.nullable().meta({
    description:
      "Set when the engine summarized the conversation's earlier part during the turn to make room: the tokens it held just before the last such summary. Null when it did not.",
  }),
  compaction: z
    .object({
      threshold_tokens: z.number().int().positive().nullable().meta({
        description:
          "The context size at which the engine summarizes on its own; null when it did not name one.",
      }),
      max_tokens: z.number().int().positive().meta({
        description:
          "The window the engine fills: the model's, or a smaller auto-compact window when one applies.",
      }),
    })
    .nullable()
    .meta({
      description:
        "Where the engine summarizes the conversation's earlier part on its own, as it said at the end of the turn. Null when it does not summarize on its own, or did not say.",
    }),
});

export const turnTimingSchema = z.object({
  queued_ms: count.meta({
    description:
      "From the turn's creation until it waited on no one but its worker: until the worker it ran on was launched when it waited for one, else until the worker took it.",
  }),
  startup_ms: count.meta({
    description:
      "From the launch of the worker the turn waited for until that worker took it: the container, its claim and the checkpoint restore. 0 when a worker already running took it.",
  }),
  model_ms: count.nullable().meta({
    description:
      "Time in the worker with no tool call open and no answer awaited: the model's calls and the engine's own work.",
  }),
  tool_ms: count.nullable().meta({
    description:
      "Time in the worker with a tool call open, a subagent's included, and no person's answer awaited.",
  }),
  approval_wait_ms: count.nullable().meta({
    description:
      "Time in the worker awaiting a person's answer to a permission request or question.",
  }),
  finishing_ms: count.nullable().meta({
    description:
      "From the engine's result until the turn was recorded ended: the checkpoint and the control plane's finalize.",
  }),
  total_ms: count.nullable().meta({
    description:
      "From the turn's creation until it ended; null while it has not. The parts above add up to it when all are known.",
  }),
});

export const turnUnreadFileSchema = z.object({
  name: z.string().min(1).nullable().meta({
    description: "As its poster named it; null when Slack does not say.",
  }),
  reason: z.enum(TURN_FILE_UNREAD_VALUES).meta({
    description:
      "`no_permission`: the agent's Slack app may read no files. `too_large`: over 64 MB. `too_many`: past the first 20 files of its message. `outsider`: posted by a person of another organization. `unknown_poster`: Slack did not say who posted it. `unsupported`: of a kind read before v0.6.21 refused. `external`: kept outside Slack. `failed`: it did not arrive, and is asked for again.",
  }),
});
export type TurnUnreadFile = z.infer<typeof turnUnreadFileSchema>;

export const turnUnsentFileSchema = z.object({
  path: z.string().min(1).meta({
    description: "Where the agent made it, from the session's workspace.",
  }),
  reason: z.enum(SENT_FILE_KEPT_VALUES).meta({
    description:
      "`secret`: its name or contents have a value given to the session as a secret. `unchecked`: it could not be checked to the end, as `unchecked_why` says. `too_large`: over what the session keeps. `missing`: not there once the turn ended. `shared`: the channel is shared with another organization, or Slack did not say. `no_answer`: the answer it goes under is not in Slack, or its thread takes no more. `withheld`: someone in the channel may not read what the session read. `no_permission`: the agent's Slack app may post no files. `refused`: Slack did not take it. `unsure`: Slack did not confirm it. `stopped`: an emergency stop came first.",
  }),
  unchecked_why: z.enum(UNCHECKED_WHY_VALUES).optional().meta({
    description:
      "Of `unchecked`, what kept it from being checked. `locked`: a password on it. `too_large`: its size. `form`: it is broken, or of a form that cannot be opened. Left out where that is not known.",
  }),
});
export type TurnUnsentFile = z.infer<typeof turnUnsentFileSchema>;

export const turnSentFileSchema = z.object({
  id: turnFileIdSchema,
  path: z.string().min(1).meta({
    description: "Where the agent made it, from the session's workspace.",
  }),
  bytes: z.number().int().nonnegative().nullable(),
  state: z.enum(HANDED_FILE_STATE_VALUES).meta({
    description:
      "`ready`: `GET /v1/sessions/{id}/files/{file_id}` gives it as it was when the turn ended. `preparing`: not yet. `too_large`: over what the session keeps. `missing`: gone when the turn ended, or it could not be kept.",
  }),
});
export type TurnSentFile = z.infer<typeof turnSentFileSchema>;

const mcpRefusalSchema = z.union([
  z.object({
    server: z.string(),
    reason: z.enum(["reconnect", "forbidden"]),
    account: z.enum(["own", "agent", "workspace"]).meta({
      description: "Whose account the call was to go out on.",
    }),
  }),
  z.object({
    server: z.string(),
    reason: z.enum([
      "not_connected",
      "no_account",
      "new_session",
      "new_key",
      "blocked",
      "unavailable",
    ]),
  }),
]);

const turnNoticeSchema = z.object({
  name: z.enum(["cut_off", "reconnect_account", "connect_account"]).meta({
    description:
      "`cut_off`: the turn was cut off before its result, `terminal_reason` says by what. `reconnect_account`: the connection of the person's own account to `server` has ended. `connect_account`: the person has connected no account to `server`. More may be added.",
  }),
  standing: z.enum(["up", "went_on", "over"]).meta({
    description:
      "`up`: it still asks for something. `went_on`: the work went on after it. `over`: nothing of it can go on.",
  }),
  came_to: z.enum(["finished", "broke_off"]).optional().meta({
    description:
      "Present on a `cut_off` notice that is `went_on`, once no later turn runs or waits. `finished`: a later turn completed. `broke_off`: none did, as the work failed or was stopped again. Absent while the work is under way, and from a server before the field.",
  }),
  server: z.string().optional(),
  only_you: z.literal(true).optional().meta({
    description:
      "Present on a notice for the person who asked for the turn alone: nobody else's read has it.",
  }),
});

export const turnSummarySchema = z.object({
  turn_id: turnIdSchema,
  session_id: sessionIdSchema,
  status: turnStatusSchema.meta({
    description:
      "needs_input is derived when read, as for the session: a running turn with a pending request a client can still answer.",
  }),
  message: z.string(),
  message_withheld: z.literal(true).optional().meta({
    description:
      "Present when `message` is empty because it holds what agents wrote in sessions the caller cannot see: what came back of work this session handed on (`GET /v1/sessions/{id}/handoffs` gives such a handoff with `readable` false). The session's events then leave out what its handoff tools were given and returned. Absent otherwise, and from a server before the field.",
  }),
  person_message: z.string().nullable().optional().meta({
    description:
      "What a person wrote of `message`, when the platform wrote the rest: the request a conversation handed over, or the reply that started a task proposal. Null when no person wrote any of it, as for a proposal started by its button. Absent when `message` is the person's as it stands, when the parts cannot be told apart for certain, for a deleted source, in an audit read where `audit_slack_text_hidden` leaves `message` empty, and from a server before the field.",
  }),
  brief: z
    .object({ goal: z.string(), done_when: z.string().nullable() })
    .optional()
    .meta({
      description:
        "What the agent made of the request, which `message` gives it beside the person's own words: the goal, and when it is done, null where `message` does not say. Present exactly when `person_message` is, so absent too in an audit read where `audit_slack_text_hidden` leaves `message` empty.",
    }),
  channel: surfaceKindSchema.nullable().default(null).meta({
    description:
      "Where the instruction came from: `slack` (a mention, DM or thread reply), `web` (the console) or `api` (an API key). Null for a turn from before it was recorded, or one the platform queued itself, such as an approval answered after its worker was gone, or the follow-up to a turn whose push request came before the session had a checkpoint.",
  }),
  created_by: personSchema.nullable().default(null).meta({
    description:
      "Who sent the instruction: the signed-in person, the Slack user's linked account, or for an API key the person who created the key. Null when no person is recorded: an API key no person created, or a turn the platform queued itself.",
  }),
  requester: z
    .object({
      kind: z.string().min(1),
      id: z.string().min(1),
      auth_method: z.string().min(1).nullable(),
      carried: z.boolean(),
      by_agent: z.literal(true).optional().meta({
        description:
          "Present when another agent wrote the instruction in the requester's name: work it hands this session, its answer, or what came back of work this session handed on (`GET /v1/sessions/{id}/handoffs`). Absent for every other instruction, and from a server before the field.",
      }),
      via_assistant: z.literal(true).optional().meta({
        description:
          "Present when the requester's assistant sent the instruction for them, who saw it first wherever anyone else can read the session. Absent for every other instruction, and from a server before the field.",
      }),
      name: z.string().min(1).optional().meta({
        description:
          "The name a `slack_bot` has in Slack now. Absent for every other kind, when Slack did not give it in time, and from a server before the field.",
      }),
    })
    .nullable()
    .default(null)
    .meta({
      description:
        "Who the instruction is recorded as coming from, as stored. `kind` is `user` (a person: console, linked Slack account or personal key), `api_key` (a key no person holds, `id` the key), `slack_bot` (an allowed Slack bot, `id` its Slack user id) or `agent` (work the platform queued as the agent's own, such as the follow-up to a push decision, `id` the agent); a client takes any other kind as unknown. `auth_method` is the credential it came in on: `web_session`, `personal_key`, `agent_key`, `service_key`, `slack_link`, `slack_bot`, `unauthenticated`, `wait` or `push_decision` (not a credential: what an `agent` turn follows), any other value read as unknown; null when none was recorded. `carried` is true for a turn that took its requester from an earlier one, such as the continuation after an approval. Null for a turn with no requester recorded: one from before it was, or one the platform queued itself.",
    }),
  routine: z
    .union([
      z.strictObject({ id: z.uuid(), name: z.string().min(1) }),
      z.strictObject({ deleted: z.literal(true) }),
      z.strictObject({ withheld: z.literal(true) }),
    ])
    .nullable()
    .default(null)
    .meta({
      description:
        "The routine that opened this turn, by its name now. `{ deleted: true }` for a deleted routine, and `{ withheld: true }` if the caller cannot read the routine's agent, deleted or not. Null for a turn no routine opened, and from a server before the field.",
    }),
  slack_permalink: slackPermalinkSchema.nullable().default(null).meta({
    description:
      "The Slack message the instruction came from, as the link Slack gave for it (`chat.getPermalink`); it opens only for someone who can read that message in Slack. Null for an instruction not from Slack, one from before links were kept, or when Slack did not give a link, and in a session of a private channel the caller cannot see.",
  }),
  slack_channel: slackStartChannelSchema.nullable().default(null).meta({
    description:
      "The Slack channel the instruction came from. `name` is the channel's name for a public channel, and for a private one only when the caller is a member of it; otherwise null with `is_private` true. `is_private` is also true when Slack could not say what the channel is. Null for an instruction not from Slack, when the channel is not known, or in a session of a private channel the caller cannot see. Absent from a server older than the field.",
  }),
  source_deleted_at: timestampSchema.nullable().default(null).meta({
    description:
      "When Slack deleted the message the instruction came from. Set, the turn's `message` is empty, its `result` and `terminal_reason` null, and its events carry `source_deleted_at` with their text left out: the instruction, the agent's replies and what its tools read and returned. Only the turn the message was the instruction of is withheld; a later turn of the session shows as it is. What is stored is kept until an owner deletes it. Null otherwise, and from a server before the field.",
  }),
  unread_files: z.array(turnUnreadFileSchema).min(1).optional().meta({
    description:
      "The files attached to the turn's message, or to an answer it asked for, that the agent could not read. Absent when there are none, for a deleted source, in an audit read where `audit_slack_text_hidden` leaves `message` empty, and from a server before the field.",
  }),
  unsent_files: z.array(turnUnsentFileSchema).min(1).optional().meta({
    description:
      "The files the agent picked to go under its answer in Slack that are not there. Absent when there are none, for a deleted source, and from a server before the field.",
  }),
  files: z.array(messageFileSchema).min(1).optional().meta({
    description:
      "The files sent with the turn's message from the console, whose names `message` lists on its last line; `GET /v1/sessions/{id}/files/{file_id}` gives each. Absent when there are none, and from a server before the field.",
  }),
  sent_files: z.array(turnSentFileSchema).min(1).optional().meta({
    description:
      "The files the agent handed over with its answer, once the turn completed. Absent when there are none, for a deleted source, and from a server before the field.",
  }),
  files_withheld: z.enum(FILES_WITHHELD_VALUES).optional().meta({
    description:
      "Present when `files`, `unread_files`, `sent_files` or `unsent_files` leaves out a file that is given to nobody, as `withheld` of `GET /v1/sessions/{id}/outputs` says why. Absent otherwise, and from a server before the field.",
  }),
  slack_late_answers: z.array(z.string().min(1)).min(1).optional().meta({
    description:
      "The answers of the turn that were not posted to Slack, as a day had passed since each was given: those the agent gave on its own after the turn ended (`after_turn`), and in a direct message the turn's own answer too. These are the ids of their `result` events in the session's event stream. Absent when there are none, and from a server before the field.",
  }),
  thread_post_held: z
    .enum(["checking", "not_in_channel", "not_checked"])
    .optional()
    .meta({
      description:
        "Present when a post this turn made to a private Slack channel is not there. `checking`: Slack is being asked whether the person who approved it is in the channel, and it goes up once they are found there. `not_in_channel`: they are not in the channel, so it was not posted. `not_checked`: Slack did not say, so it was not posted. Absent otherwise, for a deleted source, and from a server before the field.",
    }),
  thread_posts_stopped: z.literal(true).optional().meta({
    description:
      "Present when a post this turn made to the Slack thread its session is attached to did not go up, as an emergency stop met it. It is not posted later by itself; the mark goes once the session posts the same text anew. Absent otherwise, for a deleted source, and from a server before the field.",
  }),
  terminal_reason: z.string().nullable().meta({
    description:
      "Why the turn ended, as it is stored; a later version may store others. Null when nothing was recorded.",
  }),
  error_code: z.string().min(1).nullable().default(null).meta({
    description:
      "The code of the error that ended a `failed` turn; the logs, the metrics and the turn's trace carry the same one. When the model gave no answer: `PROVIDER_BUSY` (its provider turned the call away for its load), `PROVIDER_REFUSED` (it did not take the connection's key, permission or payment), `PROVIDER_UNREACHED` (it could not be reached), `PROVIDER_INTERRUPTED` (its answer was cut off partway) or `PROVIDER_FAILED` (any other error of its). Otherwise one of `BACKEND_UNAVAILABLE`, `BUDGET_EXCEEDED`, `CATALOG_MISMATCH`, `FORBIDDEN`, `LAUNCH_FAILED`, `SESSION_STOPPED`, `SOURCE_DELETED`, `TOOL_CALL_LIMIT`, `WORKER_OWNERSHIP_LOST` and `WORKSPACE_QUOTA_EXCEEDED`. More may be added. Null for a turn that did not fail, for a failure no code names, when Slack deleted the message the turn's instruction came from, and from a server before the field.",
  }),
  prepended_turn_id: turnIdSchema.nullable().default(null).meta({
    description:
      "The turn right before this one whose input the worker was given first, after a line saying what became of that request. Either it was cut off midway, `failed` with `terminal_reason` `worker_ownership_lost`, `worker_gone`, `storage_unavailable` or `emergency_stopped`, and its input came after the checkpoint this turn starts from; or it was a person's or an API key's own request that ended before any worker was given it, because it was stopped, timed out or could not be started, and the agent is told not to take it up unless this turn's message asks for it. Recorded when the turn is first handed to a worker, and a retried delivery gives it once, never twice. Null when no such turn came right before, when the turn was started by continuing it (`POST /v1/sessions/{id}/turns/{turn_id}/continue`, or the platform running it again by itself), when that turn left a trace of reaching outside (a call let out to an allowed address, an accepted MCP tool call), when its message was deleted, when the turn has not yet been handed over, and from a server before the field.",
  }),
  runs_again_turn_id: turnIdSchema.optional().meta({
    description:
      "The turn this one runs again: its worker was gone before the turn gave its last answer, and the platform started it over by itself. `message` is that turn's, sent once. Absent on any other turn, and from a server before the field.",
  }),
  may_have_reached_outside: z.boolean().optional().meta({
    description:
      "True on a turn that was cut off after its request may have done something outside (a call let out to an allowed address, a push, an accepted MCP tool call), in this turn or in one it went on from. A turn that continues it is told to look first whether that is already done. Absent on any other turn, and from a server before the field.",
  }),
  answer_not_saved: z.literal(true).optional().meta({
    description:
      "Present on a `failed` turn with `terminal_reason` `worker_ownership_lost`, `worker_gone` or `storage_unavailable` whose agent had given its last answer and ended the turn before the work could be saved. Its answer stands, and the platform does not run it again by itself; files it made or changed may be gone. Continuing it runs the request again from the start. Absent on any other turn, and from a server before the field.",
  }),
  checkpoint_revision: revisionSchema.nullable().meta({
    description:
      "The newest checkpoint this turn committed that a restore can still reach. A revision garbage collection removed, or one a start_fresh recovery decision retired, is not reported; null when none is left.",
  }),
  created_at: timestampSchema,
  started_at: timestampSchema.nullable(),
  ended_at: timestampSchema.nullable(),
  context: turnContextSchema.nullable().default(null).meta({
    description:
      "How much of the model's context the session held when the turn ended. Null while it runs, for a turn whose worker did not report it (one from before it was recorded, or from an older worker), and from a server before the field.",
  }),
  timing: turnTimingSchema.nullable().default(null).meta({
    description:
      "Where the turn's time went, in parts that do not overlap. Null until a worker took the turn. `model_ms`, `tool_ms`, `approval_wait_ms` and `finishing_ms` are null while it runs and for a turn whose worker did not report them; `queued_ms` and `startup_ms` come from the control plane's own clock and are always there.",
  }),
  workspace_tools_skipped: z
    .enum([
      "shared_channel",
      "requester",
      "unconfirmed",
      "earlier_requester",
      "agent_turn",
    ])
    .optional()
    .meta({
      description:
        "Why the turn did not use the workspace's MCP servers: `shared_channel`, its Slack channel is shared with another organization or one is invited to it; `requester`, a Slack guest or a person of another organization took part in the request; `unconfirmed`, Slack could not tell either; `earlier_requester`, such a person took part in another turn of the same work; `agent_turn`, the same, in a turn the agent carried on by itself. Absent when none was held back so, and from a server before the field.",
    }),
  own_accounts_unused: z
    .array(
      z.object({
        server: z.string(),
        reason: z.enum(["sign_in_again", "not_connected"]).optional(),
        used: z.enum(["agent", "workspace", "none"]),
      }),
    )
    .optional()
    .meta({
      description:
        "MCP servers the turn called on the `used` account, not the person's own: theirs needs `sign_in_again`, or is `not_connected` and the call could write. With `none` there was no other account and the server had no tools: said of the session's first turn so, until they sign in. Only in what the person who asked for the turn reads, signed in. `reason` is absent from a server before it was kept.",
    }),
  mcp_refusals: z.array(mcpRefusalSchema).optional().meta({
    description:
      "MCP servers that did not take a tool call of the turn, each once per reason: `reconnect`, the account's connection has ended; `forbidden`, the server refuses that account the call; `not_connected`, the person has connected no account; `no_account`, nobody has, and the server takes none of a person's own; `new_session`, only the agent's own account is connected and this session may not use it, so whoever asks has to start a new session themselves; `new_key`, the same for a turn an API key asked for: someone inside the agent (its teams, its managers, a workspace owner) has to make a new key and start a new session with it; `blocked`, the tool is set not to be used; `unavailable`, the server cannot be used. `new_session` and `new_key` are there also when the turn started without the server's tools. Of a turn asked with an API key somebody from outside made, `server` is empty: no connected service is named. Only in what the person who asked for the turn reads, signed in; an API key reads `new_session` and `new_key` too, and everyone who reads the turn reads `new_key`.",
  }),
  notices: z.array(turnNoticeSchema).optional().meta({
    description:
      "What the platform has to say of the turn that stands only for a while, and how each stands now. The notices in its Slack thread come down by the same rule. A person's own notice is there while it is `up` only. Absent when there is none, and from a server before the field.",
  }),
  // A string where it is read: a client older than a new value still reads the turn.
  continue_refused: z.string().min(1).nullable().optional().meta({
    description:
      "Whether `POST /v1/sessions/{id}/turns/{turn_id}/continue` from the console takes this turn, present while its `cut_off` notice is `up`. Null when it does, for whoever may send the session a message. Otherwise why it refuses: `writer_unnamed`, no person is recorded as its writer and no member's routine opened it; `source_edited` or `source_deleted`, its Slack message was edited or deleted since; `context_restarted`, the session was started over; `agent_budget_zero`; `agent_deleted`; `emergency_stopped`; `requester_inactive`, whoever the session ran for was deactivated; `checkpoint_unavailable`, the session cannot be saved; `handed_work`, another agent gave the session its work. More may be added. Absent from a server before the field.",
  }),
});
export const turnDetailSchema = turnSummarySchema.extend({
  result: z.unknown().nullable(),
  usage: z.unknown().nullable(),
  attempts: z.array(attemptSummarySchema),
});
export const listTurnsQuerySchema = paginationQuerySchema;
export const listTurnsResponseSchema = pageSchema(turnSummarySchema);
export const getTurnResponseSchema = turnDetailSchema;

export type PostSessionMessageResponse = z.infer<
  typeof postSessionMessageResponseSchema
>;
export type TurnSummary = z.infer<typeof turnSummarySchema>;
export type McpRefusal = z.infer<typeof mcpRefusalSchema>;
export type TurnNotice = z.infer<typeof turnNoticeSchema>;
/** Why the console cannot go on from a cut-off turn, whoever asks. */
export type ContinueRefusal =
  | "writer_unnamed"
  | "source_edited"
  | "source_deleted"
  | "context_restarted"
  | "agent_budget_zero"
  | "agent_deleted"
  | "emergency_stopped"
  | "requester_inactive"
  | "checkpoint_unavailable"
  | "handed_work";
/**
 * One server a turn used another account than the person's own on, or none,
 * as that person is told of it.
 */
export type OwnAccountUnused = Required<
  NonNullable<TurnSummary["own_accounts_unused"]>[number]
>;
export type TurnContext = z.infer<typeof turnContextSchema>;
export type TurnTiming = z.infer<typeof turnTimingSchema>;
export type TurnDetail = z.infer<typeof turnDetailSchema>;
export type ListTurnsQuery = z.infer<typeof listTurnsQuerySchema>;
export type ListTurnsResponse = z.infer<typeof listTurnsResponseSchema>;
export type GetTurnResponse = z.infer<typeof getTurnResponseSchema>;
