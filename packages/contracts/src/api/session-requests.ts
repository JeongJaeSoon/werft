import { z } from "zod";
import {
  FILE_IDS_DESCRIPTION,
  MESSAGE_BLANK,
  messageFileIdsSchema,
  messageWithFilesInputSchema,
  saysSomething,
} from "../domain/message-files-input.ts";
import { SESSION_STATE_VALUES } from "../domain/session-state.ts";
import {
  agentIdSchema,
  agentReleaseIdSchema,
  paginationQuerySchema,
} from "../shared/index.ts";
import { messageInputSchema } from "../shared/message-text.ts";
import { newSessionShareScopeSchema } from "../shared/session-share-scope.ts";
import {
  ADDITIONAL_REPOSITORY_ID_PATTERN,
  additionalRepositoryIdUsable,
} from "./push-request.ts";
import {
  ADMISSION_STATE_VALUES,
  SESSION_STATUS_VALUES,
  SESSION_TITLE_MAX_GRAPHEMES,
  sessionRelationSchema,
  sessionTitleSchema,
} from "./session.ts";
import { LONG_WAIT_MINUTES, windowEdgeSchema } from "./timeline.ts";
import { sessionMessageSchema } from "./turn.ts";

// What a client sends about sessions. Apart from session.ts so a browser that
// only reads answers does not download these.

// Seconds, both optional: the installation's value stands for one left out.
export const MAX_PERMISSION_WAIT_SECONDS = 604_800;
export const permissionWaitRequestSchema = z
  .object({
    park_after_seconds: z
      .number()
      .int()
      .nonnegative()
      .max(MAX_PERMISSION_WAIT_SECONDS)
      .optional(),
    expire_after_seconds: z
      .number()
      .int()
      .positive()
      .max(MAX_PERMISSION_WAIT_SECONDS)
      .optional(),
  })
  .strict();

/** The fields of a session's start, before which of them go together. */
const createSessionFieldsSchema = z.strictObject({
  title: sessionTitleSchema.optional().meta({
    description: `The session's name. Omitted, it is derived from \`message\`: whitespace and line breaks collapsed to one space, the ends trimmed, and text longer than ${SESSION_TITLE_MAX_GRAPHEMES} characters cut to ${SESSION_TITLE_MAX_GRAPHEMES - 1} and an ellipsis (…). Rename it later with \`PATCH /v1/sessions/{id}\`.`,
  }),
  repository_id: z.string().min(1).optional().meta({
    description:
      "The catalog repository the session works on, judged by the workspace ceiling and the agent's GitHub settings. Omitted, a session of an agent with GitHub settings starts without a repository and attaches what it needs, a session of an agent with none works on the `repository_id` of the agent's settings, else starts in an empty workspace with no repository of its own, pushing only to those in `attached_repository_ids`.",
  }),
  attached_repository_ids: z
    .array(
      z
        .string()
        .regex(ADDITIONAL_REPOSITORY_ID_PATTERN)
        .refine(additionalRepositoryIdUsable, {
          message: "Not a repository id a git remote can be named",
        }),
    )
    .refine((ids) => new Set(ids).size === ids.length, {
      message: "attached_repository_ids lists a repository twice",
    })
    .optional()
    .meta({
      description: `Catalog repositories besides the session's own that it may fetch, push to and open pull requests on. Each one has to be listed in the agent settings' GitHub settings (\`github.repositories\`), inside the workspace ceiling, and other than the session's repository; otherwise 403 \`GITHUB_REFUSED\` with \`repository_not_allowed\`, as is any list sent for an agent with no GitHub settings. A session started without a repository works on these alone, and names one in each push request. Omitted, the same as \`[]\`: the session starts with none besides its own, and its agent attaches others those settings list with the built-in MCP tool \`attach_repository\` when it needs them.`,
    }),
  extensions: z
    .object({
      enable: z.array(z.uuid()).max(32).optional(),
      disable: z.array(z.uuid()).max(32).optional(),
    })
    .strict()
    .optional()
    .meta({
      description:
        "Accepted and ignored: a skill is on or off for the agent, and every session of the agent, from the web, Slack or the API, gets the same skills. The session runs with the bundles its workspace and agent require, unless one is forbidden; a required one that cannot be given refuses the create with `UNSUPPORTED_CAPABILITY`, `details.reason_code` naming why (`required_removed`, `required_replaced`, `forbidden_revived`, `bundle_not_approved`, `no_current_version`, `skill_name_collision`, `feature_unsupported`) and `details.bundle` the bundle name. An attachment that follows a skill's current version uses the version current at create. The resolved list is fixed at create and returned as `extensions`.",
    }),
  message: messageWithFilesInputSchema,
  file_ids: messageFileIdsSchema.optional().meta({
    description: FILE_IDS_DESCRIPTION,
  }),
  agent_id: agentIdSchema.optional().meta({
    description:
      "The agent the session runs, as `id` from `GET /v1/agents`. The session starts on the agent's settings as they are now, the last saved; a save made later reaches it from its next turn. Required, but for a preview, which sends `settings_id` instead. An agent in another workspace, one the caller may not use, one not there, or one with no settings in use yet answers 404, as settings that are not there do.",
  }),
  settings_id: agentReleaseIdSchema.optional().meta({
    description:
      "The saved settings a preview (`preview: true`) runs, as `settings_save.settings_id` of the save. Sent without `preview`, 400: any other session runs its agent's settings as they are now.",
  }),
  model: z.string().min(1).optional().meta({
    description:
      "One of the models the settings' connection offers. Omitted, the model of the agent settings' card.",
  }),
  preview: z.boolean().optional().meta({
    description:
      "Starts a preview: the agent's manager tries the settings `settings_id` names before the agent is published; sent with `agent_id` instead, 400. For a published agent, 400 with `details.reason_code` `agent_published`: its sessions run the settings as saved. Only a person signed in to the console may send it (400 for an API key or Slack), and only one who manages the settings' agent (403 `FORBIDDEN` with `reason_code: role`; someone who cannot see the agent gets 404 as for settings that are not there). The session is shared with its creator alone and cannot be widened (409), every later message and answer needs the sender to still manage the agent, and it counts toward no achievement. Omitted, false.",
  }),
  share_scope: newSessionShareScopeSchema.optional().meta({
    description:
      "Who sees the session: `private`, its creator alone, or `workspace`. Omitted, `workspace`; the server never fills in the sender's remembered choice. Sent by a person signed in to the console, it also becomes their choice for this workspace, `session_defaults.share_scope` of `GET /v1/auth/me`, in the same write as the session, unless `remember_share_scope` is false; an API key's choice is not remembered. `private` needs a person who starts the session: sent with an agent key, 400 with `details.reason_code` `session_without_starter`. A preview is always `private`.",
  }),
  remember_share_scope: z.boolean().optional().meta({
    description:
      "False: `share_scope` opens this session alone and the sender's remembered choice stays as it was, as when the console continues a private session in a team one. Omitted, true.",
  }),
  permission_wait: permissionWaitRequestSchema.optional().meta({
    description:
      "How long the session's permission and question requests wait for an answer, in seconds: `park_after_seconds` before the platform parks the turn and frees its worker (0 parks at once), `expire_after_seconds` from the request until it stops taking answers and is denied. Each can only shorten the installation's value; a longer one is taken as the installation's. Omitted, the installation's values apply. A request takes the values in force when it is raised.",
  }),
});

export const createSessionRequestSchema = createSessionFieldsSchema
  .refine(saysSomething, MESSAGE_BLANK)
  .refine((body) => body.preview === true || body.agent_id !== undefined, {
    message: "Send agent_id",
    path: ["agent_id"],
  })
  .refine((body) => body.preview === true || body.settings_id === undefined, {
    message: "settings_id is for a preview: send agent_id",
    path: ["settings_id"],
  })
  .refine(
    (body) =>
      body.preview !== true ||
      (body.settings_id !== undefined && body.agent_id === undefined),
    {
      message: "A preview takes settings_id alone",
      path: ["settings_id"],
    },
  );
export const carrySessionRequestSchema = z.strictObject({
  message: messageInputSchema,
  share_scope: newSessionShareScopeSchema.optional().meta({
    description:
      "Who sees the new session: `private`, the caller alone, or `workspace`, the team that manages the agent. `workspace` is taken only of a session that is itself private, from someone in that team. Omitted, `private`. It is not remembered as the caller's choice for new sessions.",
  }),
});
export type CarrySessionRequest = z.infer<typeof carrySessionRequestSchema>;
export const updateSessionRequestSchema = z
  .object({ title: sessionTitleSchema })
  .strict();
export const postSessionMessageRequestSchema = sessionMessageSchema
  .extend({
    message: messageWithFilesInputSchema,
    file_ids: messageFileIdsSchema
      .optional()
      .meta({ description: FILE_IDS_DESCRIPTION }),
    mode: z.literal("enqueue").default("enqueue"),
  })
  .refine(saysSomething, MESSAGE_BLANK);
export const SESSION_SEARCH_MAX_CHARS = 200;
function commaSeparatedValues(values: readonly string[]) {
  const value = `(?:${values.join("|")})`;
  return z.string().regex(new RegExp(`^${value}(?:,${value})*$`));
}
const sessionFilterQuerySchema = z.object({
  status: commaSeparatedValues(SESSION_STATUS_VALUES).optional().meta({
    description:
      "Keeps sessions reporting any of these comma-separated statuses, including derived `needs_input`. For example, `idle,stopped,failed`.",
  }),
  admission_state: commaSeparatedValues(ADMISSION_STATE_VALUES)
    .optional()
    .meta({
      description:
        "Keeps sessions in any of these comma-separated admission states, for example `closed,stopped`. When `status` is also supplied, a session must match both filters.",
    }),
  state: commaSeparatedValues(SESSION_STATE_VALUES).optional().meta({
    description:
      "Keeps sessions whose `state` is any of these comma-separated values, for example `needs_approval,needs_input`. Every session has exactly one `state`. A server older than the parameter ignores it.",
  }),
  relation: sessionRelationSchema.optional().meta({
    description:
      "Narrows the sessions the caller can read, never widens them; omitted, `all`. `started`: the caller started it (for an API key, the key or the person who created it); a session one agent opened to hand another its work is not among them. `shared`: someone else's session shared with the caller by name or through a team the caller is a member of; sessions every workspace member sees appear only under `all`. `assigned`: a session of an agent the caller administers, directly or through a team.",
  }),
  agent_id: agentIdSchema.optional().meta({
    description:
      "Keeps the sessions created for this agent, whichever of its settings they are pinned to. An agent with no session the caller can read, or no such agent, gives an empty page and zero counts.",
  }),
  q: z.string().trim().min(1).max(SESSION_SEARCH_MAX_CHARS).optional().meta({
    description:
      "Matches a session whose title contains it, ignoring case, or whose id starts with it.",
  }),
  requester_departed: z.literal("true").optional().meta({
    description:
      "Keeps open sessions whose requester is no longer a live member of the workspace. With `agent_id`, it lists what `GET /v1/agents/{id}/departed-requester-sessions` counts in `total`.",
  }),
  finished_since: windowEdgeSchema.optional().meta({
    description:
      "Keeps the sessions that finished their work at or after this time and have not gone on since: the last turn that ended is `completed`, and the session is neither running, queued nor waiting for an answer. A session closed afterwards is kept. Each item then says in `asked_person` whether it asked a person since that time.",
  }),
  failed_since: windowEdgeSchema.optional().meta({
    description:
      "As `finished_since`, for a last turn that ended as `failed` or `outcome_unknown`. A turn a person stopped, or that gave up its place, is neither.",
  }),
  long_wait: z
    .literal("true")
    .optional()
    .meta({
      description: `Keeps the sessions in \`needs_input\` whose oldest open request was raised more than ${LONG_WAIT_MINUTES} minutes ago.`,
    }),
});
export const listSessionsQuerySchema = paginationQuerySchema
  .extend({
    last_turn_cut_off: z.enum(["true", "false"]).optional().meta({
      description:
        "Keeps the sessions whose `last_turn_cut_off` is this value. With `status=idle`, `true` lists what `counts.cut_off` counts and `false` the rest of `counts.idle`.",
    }),
  })
  .extend(sessionFilterQuerySchema.shape);
export const countSessionsQuerySchema = sessionFilterQuerySchema.extend({
  by: z.enum(["agent", "state"]).optional().meta({
    description:
      "`agent` also answers `agents`, the same sessions split by agent; `state` answers `states`, split by `state`. A server older than the parameter ignores it, and one older than `state` refuses that value with 400.",
  }),
});

export type PermissionWaitRequest = z.infer<typeof permissionWaitRequestSchema>;
export type CreateSessionRequest = z.infer<typeof createSessionRequestSchema>;
export type UpdateSessionRequest = z.infer<typeof updateSessionRequestSchema>;
export type PostSessionMessageRequest = z.infer<
  typeof postSessionMessageRequestSchema
>;
export type ListSessionsQuery = z.infer<typeof listSessionsQuerySchema>;
export type CountSessionsQuery = z.infer<typeof countSessionsQuerySchema>;
