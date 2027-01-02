import { z } from "zod";
import { apiName } from "../domain/api-name.ts";
import { lateWorkSchema } from "../domain/late-work.ts";
import {
  ENDING_ASKED_AS_VALUES,
  ENDING_CAUSE_VALUES,
  UNCONFIRMED_WORK_KIND_VALUES,
} from "../domain/unconfirmed-work.ts";
import {
  agentIdSchema,
  attemptIdSchema,
  namedPersonSchema,
  rememberRuleSchema,
  requestIdSchema,
  requiredUnknownSchema,
  sessionIdSchema,
  timestampSchema,
  turnIdSchema,
} from "../shared/index.ts";
import {
  TOOL_DETAIL_NAMES,
  TOOL_VERB_VALUES,
} from "../shared/present-action.ts";
import { mcpConfirmViewSchema } from "./mcp-confirm.ts";

export const pendingQuestionOptionSchema = z.object({
  option_id: z.string().min(1),
  label: z.string().min(1),
});
export const pendingQuestionSchema = z.object({
  question_id: z.string().min(1),
  prompt: z.string().min(1),
  options: z.array(pendingQuestionOptionSchema),
  multi_select: z.boolean(),
  allow_free_text: z.boolean(),
});

const pendingRequestBase = {
  request_id: requestIdSchema,
  turn_id: turnIdSchema,
  attempt_id: attemptIdSchema,
  created_at: timestampSchema,
  expires_at: timestampSchema,
  // The three below are absent from a server older than them: read that as
  // a live wait that never parks.
  state: z.enum(["waiting", "parked"]).optional().meta({
    description:
      "`waiting`: the turn that asked is still open on it. `parked`: that turn stopped with its checkpoint and the session is paused; an answer before `expires_at` still counts, whichever worker asked, and resumes the turn once its group is closed.",
  }),
  park_at: timestampSchema.nullable().optional().meta({
    description:
      "When the platform parks the turn if this is still unanswered; sooner when every execution slot is taken and a session waits for one. Null when it does not park: it waits for its worker until it expires.",
  }),
  group: turnIdSchema.optional().meta({
    description:
      "The turn the request was asked in, as `turn_id`: a parked turn resumes once every request of its group is answered or expired, and they expire together.",
  }),
  // Absent from a server older than it: read it as `hold`, what such a
  // server did with a park nobody answered.
  on_expiry: z.enum(["carry_on", "hold"]).optional().meta({
    description:
      "On a parked request: what happens if its group expires with nothing answered, as things stand now. `carry_on`: the requests count as declined and the turn goes on with that. `hold`: the session stays paused (see `expired`). It can change before then, as a person takes over the pause.",
  }),
  // Absent from a server older than it, and on every request still open.
  expired: z.literal(true).optional().meta({
    description:
      "On a parked request that expired unanswered while its session stays paused on it: it still takes an answer. Not counted in `pending_request_count`.",
  }),
  // Absent from a server older than it: read the list's `answerable`.
  answerable: z.boolean().optional().meta({
    description:
      "Whether this caller may answer this request, by where its turn was asked: the person who asked it, and by the place its agent's managers, the people in that agent's managing team and additional teams, and the workspace's owners (in a private channel only those in it; in a DM no one else). A key never may, and nobody while a pause other than `awaiting_input` holds the session: the request takes an answer again once it is resumed. A hint; the answer is judged again.",
  }),
  closed_reason: z
    .enum([
      "agent_emergency_stopped",
      "workspace_emergency_stopped",
      "agent_deleted",
      "conversation_hidden",
      "managing_team_changed",
      "place_shared",
      "place_gone",
    ])
    .optional()
    .meta({
      description:
        "Only on an item of `cancelled`: what cancelled the request, an emergency stop of the session's agent or of its whole workspace, the agent's deletion, the hiding of its conversation or a change of its managing team; or, of a post it asked about, that people outside the company now read the place it was to go (`place_shared`) or that it can go there no more (`place_gone`). It takes no answer again, turned on again or not.",
    }),
};
export const CLASSIFIER_REASON_MAX_LENGTH = 1000;

// Why auto mode refused a call, as the engine gave it.
export const permissionClassifierSchema = z
  .object({
    verdict: z.enum(["blocked", "unavailable"]),
    reason: z.string().min(1).max(CLASSIFIER_REASON_MAX_LENGTH),
  })
  .strict();

// The engine asks a person once this many of its refusals came. Beside the
// classifier, not in it: a server or a page older than this reads that one
// whole.
export const classifierLimitSchema = z.object({
  kind: z.enum(["in_a_row", "in_all"]),
  count: z.number().int().positive(),
  reason: z.string().min(1).max(CLASSIFIER_REASON_MAX_LENGTH),
});
export type ClassifierLimit = z.infer<typeof classifierLimitSchema>;

/**
 * The folder a tool call was made in, as a worker sends it: a path within the
 * session's workspace, `WORKSPACE_ROOT` for the workspace itself, null for any
 * place outside it. Never a whole path of the worker's.
 */
export const workingFolderSchema = z
  .string()
  .min(1)
  .regex(/^(?!\/|\.\.(?:\/|$))/)
  .nullable();

// presentPendingRequest's result: message keys, not text; each surface words them.
export const toolRequestPresentationSchema = z.object({
  verb: z.object({
    key: z.enum(TOOL_VERB_VALUES.map((name) => `action.tool.${name}` as const)),
    params: z.record(z.string(), z.string()).optional(),
  }),
  target: z.string().nullable(),
  excerpt: z.string().nullable(),
  folder: z.string().min(1).nullable().optional().meta({
    description:
      "The folder a command or a search was called in, or a file tool given a path that is not whole: a path within the session's workspace ending in `/`, `.` for the workspace itself, and null for a place outside it. Absent for any other tool, and when the worker did not say.",
  }),
  // Absent from a server older than it too: show what else there is.
  details: z
    .array(
      z.object({ name: z.enum(TOOL_DETAIL_NAMES), value: z.string().min(1) }),
    )
    .optional()
    .meta({
      description:
        "Named values of the request, in the order to list them: `change` is the file the tool writes, `branch` the branch a push goes to and `reason` the first line of what the agent wrote about a command. A value the request does not carry has no entry. Absent when there is none.",
    }),
});
export const connectedToolCallSchema = z.object({
  does: z.string().min(1).nullable().meta({
    description:
      "The first line of what the MCP server says the tool does, untrusted text; null when it says nothing.",
  }),
  account: z.object({
    owner: z.enum(["workspace", "agent", "user"]),
    name: z.string().min(1).nullable().meta({
      description:
        "Who connected the account, by the name they have now; null when that is not known.",
    }),
  }),
});
export type ConnectedToolCall = z.infer<typeof connectedToolCallSchema>;

export const pendingRequestSchema = z.discriminatedUnion("kind", [
  z.object({
    ...pendingRequestBase,
    kind: z.literal("permission"),
    tool: z.string().min(1),
    input: requiredUnknownSchema,
    // Absent from a server older than it: show the raw input alone.
    summary: toolRequestPresentationSchema.optional().meta({
      description:
        "What the tool does and to what, as message keys (`presentPendingRequest`): the same line a Slack card shows over the raw `input`.",
    }),
    classifier: permissionClassifierSchema.optional().meta({
      description:
        "Present when auto mode refused the call: `verdict` is `blocked` when its check judged the call unsafe and `unavailable` when the check gave no verdict, and `reason` is the engine's own words, untrusted text. An allow lets the agent run the same call once more, with the same input, if it calls it again in this turn, or in the turn that continues it when the session parked first; it is never remembered for the session. The third call in a row that auto mode refuses waits for the answer itself: unless the session parked first, an allow runs that call.",
    }),
    read_whole: z.literal(true).optional().meta({
      description:
        "Present on a call the assistant makes to a connected tool: an allow is for this one call with exactly this input, so show all of `input` where it is allowed. It is never remembered for the session.",
    }),
    classifier_limit: classifierLimitSchema.optional().meta({
      description:
        "Beside `classifier`, when its `reason` opens with the engine's own notice of how many calls it refused: `kind` is `in_a_row` or `in_all`, `count` is how many, and `reason` is what follows the notice, why this call was refused. Absent when the engine gave no such notice or its words were not recognised: show `classifier.reason` whole then.",
    }),
    confirm: mcpConfirmViewSchema.optional().meta({
      description:
        "Present when the MCP server itself asks about the call: an `allow` names one of its options as `choice`. Unanswered, the call is given up and the turn goes on without it.",
    }),
    connected_tool: connectedToolCallSchema.optional().meta({
      description:
        "Present on a call to a connected MCP server's tool: what the tool does, and whose connection the server would know the call by as it was asked about. Judged again when the call goes out. Absent when no connection was there and from a server older than the field.",
    }),
    session_allow: z.array(rememberRuleSchema).min(1).optional().meta({
      description:
        'What an allow with `remember: "session"` would stop asking about for the rest of the session: each rule is a tool and, with `rule_content`, the part of its input the rule covers. Absent when the request takes no such allow, when the caller may not give one, and from a server older than the field.',
    }),
  }),
  z.object({
    ...pendingRequestBase,
    kind: z.literal("question"),
    questions: z.array(pendingQuestionSchema).min(1),
  }),
]);
/** How many decided requests of a session one read lists, the latest. */
export const SETTLED_REQUESTS_MAX = 200;

export const settledRequestSchema = z.object({
  request: pendingRequestSchema,
  outcome: z
    .enum([
      "allowed",
      "allowed_session",
      "denied",
      "answered",
      "cancelled_beside_denied",
    ])
    .meta({
      description:
        "`allowed_session`: allowed for the rest of the session. `cancelled_beside_denied`: nobody decided it; another request its turn waited on beside it was denied, which stopped that turn.",
    }),
  decided_at: timestampSchema,
  decided_by: namedPersonSchema.nullable().meta({
    description:
      "Who decided it; null for a request nobody decided, and where the server does not know the person.",
  }),
  answers: z
    .array(
      z.object({
        question_id: z.string().min(1),
        selected_option_ids: z.array(z.string()),
        typed: z.boolean().meta({
          description:
            "Whether an answer was typed; its text is not listed here.",
        }),
      }),
    )
    .optional()
    .meta({ description: "Only for `answered`: what was picked." }),
  choice: z.string().optional().meta({
    description:
      "Only for `allowed`, of a request with `confirm`: the `value` of the option chosen.",
  }),
});
export const listPendingRequestsResponseSchema = z.object({
  items: z.array(pendingRequestSchema),
  answerable: z.boolean().meta({
    description:
      "Whether this caller answers for the session as a whole: its creator, its agent's managers, the people in that agent's managing team and additional teams, and the workspace's owners do; someone who only sees it through its share does not. Each item's `answerable` decides a request and can differ either way. A hint for what to offer; the answer is judged again.",
  }),
  cancelled: z.array(pendingRequestSchema).optional().meta({
    description:
      "The session's requests cancelled for a `closed_reason`, oldest first, kept once the agent is on again: each with it and `answerable: false`. Not in `items` and not counted in `pending_request_count`. Absent when there is none, and from a server older than the field.",
  }),
  settled: z
    .array(settledRequestSchema)
    .optional()
    .meta({
      description: `The session's requests a person decided, and those a denial beside them closed, oldest first: the latest ${SETTLED_REQUESTS_MAX} of them. Each request is \`answerable: false\`. Absent when there is none, and from a server older than the field.`,
    }),
});

/** How many open requests one read of GET /v1/pending-requests looks through. */
export const ANSWERABLE_PENDING_REQUESTS_MAX = 100;

export const answerablePendingRequestSchema = z.object({
  session_id: sessionIdSchema,
  session_title: z.string().nullable().meta({
    description:
      "The session's title. With `agent_name`, all the list shows of the session: answering a request does not need the session shared with you.",
  }),
  agent_name: z.string().nullable().meta({
    description:
      "The name of the agent the session runs; null when the session has none, or with `agent_hidden`.",
  }),
  agent_hidden: z.literal(true).optional().meta({
    description:
      "Present when the session has an agent the caller may not use.",
  }),
  request: pendingRequestSchema,
});
// Explained in the operation's description: this ships in the client bundle.
// `reason` is any string, so a reason added later does not fail the inbox of
// a console that predates it.
export const stoppedWaitItemSchema = z.object({
  wait_id: z.guid(),
  session_id: sessionIdSchema,
  session_title: z.string().nullable(),
  // Both null for an agent GET /v1/sessions does not name to the caller.
  agent_id: agentIdSchema.nullable(),
  agent_name: z.string().nullable(),
  reason: z.string(),
  held_cause: z.string().optional(),
  // Empty for one that waited for a time.
  repository: z.string(),
  // Null where the commit has none, or it was never opened.
  pull_request_number: z.number().int().positive().nullable(),
  // The commit whose checks it waited for; absent from an older server.
  commit_sha: z.string().nullable().optional(),
  // The time it waited for; absent for any other.
  due_at: timestampSchema.optional(),
  stopped_at: timestampSchema,
});
export const endingNoticeItemSchema = z.object({
  id: z.guid(),
  // Null for an owner who cannot see the session now.
  session_id: sessionIdSchema.nullable(),
  // Null when the caller cannot see the session now.
  session: z.object({ title: z.string().nullable() }).nullable(),
  // Null for an agent GET /v1/sessions does not name to the caller.
  agent_name: z.string().nullable(),
  asked_as: z.enum(ENDING_ASKED_AS_VALUES.map((stored) => apiName(stored))),
  // Only `closed` ended the session (ENDING_CAUSE_VALUES).
  cause: z.enum(ENDING_CAUSE_VALUES),
  ended_at: timestampSchema,
  // For an owner who cannot see the session; else empty.
  work_kinds: z.array(z.enum(UNCONFIRMED_WORK_KIND_VALUES)),
  // What was confirmed since; absent before any was, and for an owner who
  // cannot see the session.
  late_work: lateWorkSchema.optional(),
  // Of `saves_failing` in a session the caller sees: whether a push to GitHub
  // can keep the work. Absent from an older server.
  pushable: z.boolean().optional(),
  told_at: timestampSchema,
});
export const endingNoticeParamsSchema = z.object({ id: z.guid() });
/** `use`: the person's own account, each answer shown to them first. */
export const ACCOUNT_ASK_ANSWERS = ["use", "decline"] as const;
export const accountNoticeItemSchema = z.object({
  id: z.guid(),
  need: z.enum(["choose", "connect", "reconnect"]),
  // Null when someone else has to connect it.
  account: z.enum(["own", "agent", "workspace"]).nullable(),
  // Empty for one that takes no answer: it goes once the account is there.
  answers: z.array(z.enum(ACCOUNT_ASK_ANSWERS)),
  server_name: z.string(),
  session_id: sessionIdSchema,
  session_title: z.string().nullable(),
  // Both null for an agent GET /v1/sessions does not name to the caller.
  agent_id: agentIdSchema.nullable(),
  agent_name: z.string().nullable(),
  asked_at: timestampSchema,
  // Null for a question open until it is answered.
  expires_at: timestampSchema.nullable(),
});
export const accountAskParamsSchema = z.object({ id: z.guid() });
export const answerAccountAskRequestSchema = z
  .object({ choice: z.enum(ACCOUNT_ASK_ANSWERS) })
  .strict();
const workRequesterSchema = z.object({
  user_id: z.guid(),
  name: z.string().nullable(),
});
/** Where such work stands, as everyone who reads the session is told. */
const OWN_ACCOUNT_WORK_STATUSES = [
  "asked",
  "working",
  "posted",
  "kept_private",
  "post_failed",
  "unposted",
  "failed",
  "stopped",
  "no_reply",
  "not_started",
] as const;
/** And as its requester is told besides. */
const OWN_ACCOUNT_WORK_STEPS = [
  "asking",
  "ask",
  "connect",
  "asked",
  "review",
  "working",
  "posted",
  "unconfirmed",
  "kept_private",
  "post_failed",
  "unshown",
  "outsiders",
  "not_in_channel",
  "not_checked",
  "place_gone",
  "disconnected",
  "failed",
  "halted",
  "stopped",
  "silent",
  "not_started",
  "declined",
  "connect_lapsed",
  "start_refused",
  "start_failed",
] as const;
/**
 * Work asked for in a session others read too that needs its requester's own
 * account of an MCP server.
 */
export const sessionOwnAccountWorkSchema = z.object({
  items: z.array(
    z.object({
      turn_id: z.string(),
      status: z.enum(OWN_ACCOUNT_WORK_STATUSES),
      rest: z.boolean().meta({
        description:
          "Whether the turn's answer covers part of what was asked, and this is the work left over.",
      }),
      requester: workRequesterSchema,
      // Null for everyone but the requester.
      yours: z
        .object({
          ask_id: z.guid(),
          step: z.enum(OWN_ACCOUNT_WORK_STEPS),
          server_name: z.string(),
          session_id: sessionIdSchema.nullable(),
          work_turn_id: z.string().nullable().meta({
            description:
              "The last turn of `session_id` that did this work: its record says why it failed or was stopped. Null before it began.",
          }),
          answer: z.string().nullable().meta({
            description:
              "The answer that was not posted, once it is settled that it will not be. Null at any other step, and when there is none to read.",
          }),
          posts_to_slack: z.boolean().optional().meta({
            description:
              "With step `review`: whether the answer, once posted, goes to this session's Slack thread as well as to the session. Absent at any other step.",
          }),
        })
        .nullable(),
    }),
  ),
  posts: z.array(
    z.object({
      id: z.guid(),
      turn_id: z.string(),
      requester: workRequesterSchema,
      text: z.string(),
      server_names: z.array(z.string()),
      posted_at: timestampSchema,
    }),
  ),
});
export type SessionOwnAccountWork = z.infer<typeof sessionOwnAccountWorkSchema>;
export const listAnswerablePendingRequestsResponseSchema = z.object({
  items: z.array(answerablePendingRequestSchema),
  stopped_waits: z.array(stoppedWaitItemSchema).optional(),
  session_endings: z.array(endingNoticeItemSchema).optional(),
  account_notices: z.array(accountNoticeItemSchema).optional(),
  more: z.boolean().meta({
    description: `True when not every request is listed: with \`session_count\`, more than ${ANSWERABLE_PENDING_REQUESTS_MAX} are the caller's to answer and the oldest are listed; without it, the workspace holds more than ${ANSWERABLE_PENDING_REQUESTS_MAX} open requests and only the oldest of them were looked through.`,
  }),
  session_count: z.number().int().nonnegative().optional().meta({
    description:
      "How many sessions hold an open request the caller may answer, counted over every open request of the workspace, not only those listed. Absent from a server older than the field, or when the caller's requests are judged a list at a time.",
  }),
});

export type PendingQuestion = z.infer<typeof pendingQuestionSchema>;
export type AnswerablePendingRequest = z.infer<
  typeof answerablePendingRequestSchema
>;
export type StoppedWaitItem = z.infer<typeof stoppedWaitItemSchema>;
export type EndingNoticeItem = z.infer<typeof endingNoticeItemSchema>;
export type AccountNoticeItem = z.infer<typeof accountNoticeItemSchema>;
export type AnswerAccountAskRequest = z.infer<
  typeof answerAccountAskRequestSchema
>;
export type ListAnswerablePendingRequestsResponse = z.infer<
  typeof listAnswerablePendingRequestsResponseSchema
>;
export type PendingRequest = z.infer<typeof pendingRequestSchema>;
export type SettledRequest = z.infer<typeof settledRequestSchema>;
export type ListPendingRequestsResponse = z.infer<
  typeof listPendingRequestsResponseSchema
>;
