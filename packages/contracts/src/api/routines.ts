import { z } from "zod";
import { channelNameWithheldSchema } from "../agents/surfaces.ts";
import { answerChannelsReadSchema } from "../domain/channel-reads.ts";
import { slackChannelIdSchema } from "../domain/conversation.ts";
import { costUsdSchema } from "../domain/cost.ts";
import { routineScheduleSchema } from "../domain/routine-schedule.ts";
import {
  agentIdSchema,
  namedPeopleSchema,
  opaqueCursorSchema,
  paginationQuerySchema,
  receiptIdSchema,
  sessionIdSchema,
  timestampSchema,
  userIdSchema,
} from "../shared/index.ts";
import { messageInputSchema } from "../shared/message-text.ts";
import { LIST_OR_CHANGE, listOrChange } from "../shared/setting-change.ts";
import { SESSION_TITLE_MAX_CHARS, sessionTitleSchema } from "./session.ts";

// Routines from the console: an agent's task on a schedule, in a Slack
// channel of its install. Calendar dates, time zones and schedules that can
// never run are judged by the service.

export const routineIdParamsSchema = z.object({ id: z.uuid() });

export const ROUTINE_KIND_VALUES = ["task", "look_around"] as const;

/** A repository by its catalog id, as the agent's GitHub settings name it. */
const repositoryIdSchema = z.string().min(1).max(128);

const repositorySource = <K extends "code" | "issues" | "ci">(kind: K) =>
  z
    .object({
      kind: z.literal(kind),
      repository_id: repositoryIdSchema,
    })
    .strict();

const connectorSource = z
  .object({ kind: z.literal("connector"), server_id: z.uuid() })
  .strict();
const pastTasksSource = z
  .object({ kind: z.literal("past_tasks") })
  .strict()
  .meta({
    description:
      "The agent's own past tasks. Each run may read those everyone in the routine's channel may see.",
  });

/**
 * A place a look-around routine watches, as a request to make one names it.
 * Channels are picked on a routine made already (`setRoutineChannels`).
 */
export const lookAroundSourceInputSchema = z.discriminatedUnion("kind", [
  repositorySource("code"),
  repositorySource("issues"),
  repositorySource("ci"),
  connectorSource,
  pastTasksSource,
]);
export type LookAroundSourceInput = z.infer<typeof lookAroundSourceInputSchema>;

const CHANNEL_ID_WITHHELD =
  "Null when it is not told to the caller: the channel is private now and the caller is not in it, or Slack could not say.";

const sourceId = { id: z.uuid() };

/** A watched place under the id its routine gave it. */
export const lookAroundSourceSchema = z.discriminatedUnion("kind", [
  repositorySource("code").extend(sourceId),
  repositorySource("issues").extend(sourceId),
  repositorySource("ci").extend(sourceId),
  connectorSource.extend(sourceId),
  pastTasksSource.extend(sourceId),
  z
    .object({
      kind: z.literal("channel"),
      channel_id: slackChannelIdSchema.nullable().meta({
        description: CHANNEL_ID_WITHHELD,
      }),
    })
    .strict()
    .extend(sourceId),
]);

export const setRoutineChannelsRequestSchema = z
  .object({
    add_channel_ids: z.array(slackChannelIdSchema).optional(),
    remove_channel_ids: z.array(slackChannelIdSchema).optional(),
    channel_ids: z.array(slackChannelIdSchema).optional().meta({
      deprecated: true,
      description:
        "The whole list. Answers 409 when it is not the saved list: send what to add and what to remove instead.",
    }),
  })
  .strict()
  .refine(
    listOrChange("channel_ids", "add_channel_ids", "remove_channel_ids"),
    LIST_OR_CHANGE,
  );
export type SetRoutineChannelsRequest = z.infer<
  typeof setRoutineChannelsRequestSchema
>;

/** Why a look-around run did not read a channel it watches. */
export const LOOK_AROUND_CHANNEL_SKIP_VALUES = [
  // A private channel, or one the agent's app cannot see.
  "private_channel",
  "external_shared",
  // Slack did not say whether another organization shares it.
  "sharing_unconfirmed",
  // The agent is turned off in it, or does not listen to it.
  "channel_off",
  // The agent is not in it, or, when it is picked, could not join.
  "not_in_channel",
  // A guest or another organization reads the routine's own channel, or
  // whether one does could not be told: no other channel is read for it.
  "outsiders_here",
  // Slack or the agent's model did not answer in the run's time.
  "unavailable",
] as const;
export type LookAroundChannelSkip =
  (typeof LOOK_AROUND_CHANNEL_SKIP_VALUES)[number];
/** Why a channel picked for a look-around routine was not taken. */
export type RoutineChannelRefusal = Exclude<
  LookAroundChannelSkip,
  "outsiders_here" | "unavailable"
>;

const placeFields = {
  schedule: routineScheduleSchema,
  time_zone: z.string().min(1),
  /** The agent's Slack channel binding the routine posts in. */
  binding_id: z.uuid(),
};

export const previewRoutineRequestSchema = z.object(placeFields).strict();
export type PreviewRoutineRequest = z.infer<typeof previewRoutineRequestSchema>;

const includesDependabotAlertsSchema = z.boolean().meta({
  description:
    "Whether a routine with `updates_repository_id` also updates what the repository's Dependabot alerts name. Everyone in its channel then sees those alerts. Only for a workspace owner. Left out, a new routine does not, and an edited one stays as it is.",
});

export const createRoutineRequestSchema = z
  .object({
    ...placeFields,
    name: sessionTitleSchema,
    instructions: messageInputSchema,
    thread_ts: z
      .string()
      .regex(/^[0-9]{1,20}\.[0-9]{1,20}$/)
      .nullable()
      .default(null),
    run_token_max: z.int().positive().nullable().default(null),
    kind: z.enum(ROUTINE_KIND_VALUES).default("task"),
    /** The places a `look_around` routine watches; null for a `task` one. */
    sources: z
      .array(lookAroundSourceInputSchema)
      .min(1)
      .nullable()
      .default(null),
    updates_repository_id: repositoryIdSchema.optional().meta({
      description:
        "The repository whose packages a `task` routine keeps updated. Only for a workspace owner.",
    }),
    includes_dependabot_alerts: includesDependabotAlertsSchema.optional(),
  })
  .strict();
export type CreateRoutineRequest = z.infer<typeof createRoutineRequestSchema>;

const routineRevisionSchema = z.int().min(0);

/** What a save says of the parts hidden in the words it was made from. */
export const hiddenPartsSentFields = {
  hidden_digest: z.string().optional().meta({
    description:
      "The `hidden_digest` read with the routine. The mark of each hidden part is sent back where it stands in the name or the instructions, and the part is kept there.",
  }),
  drop_hidden: z.boolean().optional().meta({
    description:
      "Saves though the mark of a hidden part is not in what was sent, which takes the part out. Without it such a save is refused as `hidden_part_missing`.",
  }),
};
export const hiddenDigestField = {
  hidden_digest: z.string().optional().meta({
    description:
      "Present when the workspace's masking rules hide a part of `name` or `instructions` from the caller: each such part is a mark, no two in one text the same. Sent back with a save.",
  }),
};

/** A name with marks in it is measured without them, once they are known. */
export const editedNameSchema = z.string().min(1).max(SESSION_TITLE_MAX_CHARS);
export const nameFits = (edit: {
  name: string;
  hidden_digest?: string | undefined;
}) =>
  edit.hidden_digest !== undefined ||
  sessionTitleSchema.safeParse(edit.name).success;
export const NAME_UNFIT = { path: ["name"], message: "Empty or too long" };

/** The instructions as the caller read them, changed or not. */
export const saveRoutineInstructionsRequestSchema = z
  .object({
    instructions: messageInputSchema,
    /** The `revision` the caller read; left out, whatever is there now. */
    revision: routineRevisionSchema.optional(),
    ...hiddenPartsSentFields,
  })
  .strict();
export type SaveRoutineInstructionsRequest = z.infer<
  typeof saveRoutineInstructionsRequestSchema
>;

/** Everything of a routine that can be edited, whole. */
export const editRoutineRequestSchema = z
  .object({
    name: editedNameSchema,
    instructions: messageInputSchema,
    schedule: placeFields.schedule,
    time_zone: placeFields.time_zone,
    includes_dependabot_alerts: includesDependabotAlertsSchema.optional(),
    /** The `revision` the caller read. */
    revision: routineRevisionSchema,
    ...hiddenPartsSentFields,
  })
  .strict()
  .refine(nameFits, NAME_UNFIT);
export type EditRoutineRequest = z.infer<typeof editRoutineRequestSchema>;

/** The agent's routines on, and their runs due within the next 24 hours. */
export const routineCountsSchema = z
  .object({
    on_count: z.int().min(0),
    runs_within_day: z.int().min(0),
  })
  .strict();
export type RoutineCounts = z.infer<typeof routineCountsSchema>;

/** What the caller may do to one routine, as the server would judge each. */
export const routineAllowedSchema = z
  .object({
    pause: z.boolean(),
    resume: z.boolean(),
    delete: z.boolean(),
    /** Of a `look_around` routine alone. Absent from an older server. */
    set_channels: z.boolean().optional(),
    /** Saves its instructions. Absent from a server older than the field. */
    save_instructions: z.boolean().optional(),
    /** Edits it, and runs it now. Absent from a server older than the field. */
    edit: z.boolean().optional(),
    outside_channel: z
      .array(z.enum(["resume", "edit", "set_channels"]))
      .optional()
      .meta({
        description:
          "What the caller could do too, were they known to be in the routine's private channel: each named here is false for that alone. Absent when nothing is.",
      }),
  })
  .strict();
export type RoutineAllowed = z.infer<typeof routineAllowedSchema>;

const toldChannel = {
  id: z.string().nullable().meta({ description: CHANNEL_ID_WITHHELD }),
};
const { history, search } = answerChannelsReadSchema.shape;
const toldChannelsReadSchema = answerChannelsReadSchema.extend({
  history: z.array(history.element.extend(toldChannel)),
  search: z.array(search.element.extend(toldChannel)),
});

export const routineSchema = z
  .object({
    id: z.uuid(),
    agent_id: agentIdSchema,
    name: z.string(),
    /** Null for a caller who may start work in its channel but not read the agent. */
    instructions: z.string().nullable(),
    ...hiddenDigestField,
    found_by_search: toldChannelsReadSchema.nullable().optional().meta({
      description:
        "The Slack channels a search found the posts in that the instructions were written from (`search`; `history` is empty), and when the first was found. `in_conversation` when the search was an earlier turn's of the conversation the routine was made in. Null for a routine made without a search, once a person changes its instructions, for a caller `instructions` is null for and for a guest; absent from a server older than the field.",
    }),
    schedule: routineScheduleSchema,
    time_zone: z.string(),
    channel_id: z.string().nullable().meta({
      description: CHANNEL_ID_WITHHELD,
    }),
    thread_ts: z.string().nullable(),
    run_token_max: z.int().nullable(),
    /** Absent from a server that predates look-around routines: read as `task`. */
    kind: z.enum(ROUTINE_KIND_VALUES).default("task"),
    /** Null for a `task` routine, and for a caller `instructions` is null for. */
    sources: z.array(lookAroundSourceSchema).nullable().default(null),
    updates_repository_id: z.string().nullable().optional().meta({
      description:
        "The repository whose packages it keeps updated; null for none, or where `instructions` is null. Absent from a server older than the field.",
    }),
    state: z.enum(["on", "paused", "ended"]).meta({
      description:
        "`ended`: a one-time routine whose one run is over, whether it ran, failed or was skipped. It is not counted as on and cannot be turned on again (`no_run_left`); it stays listed until deleted.",
    }),
    paused_reason: z
      .enum([
        "person",
        "misses",
        "ignored",
        "managing_team_changed",
        "channel_shared",
      ])
      .nullable(),
    held_reason: z
      .enum([
        "guest_instructions",
        "writer_unconfirmed",
        "budget_refused",
        "budget_zero",
      ])
      .nullable()
      .optional()
      .meta({
        description:
          "Why no run goes through while the routine is on. Until a member saves the instructions: `guest_instructions`, a guest wrote them last; `writer_unconfirmed`, whoever did could not be told to be a member. Until the agent's budget has room or is raised: `budget_refused`, it takes none of the agent's own work now; `budget_zero`, it is 0. Null when nothing holds it. Present in the list and the detail, and in the reply to saving; absent from a server older than the field.",
      }),
    next_run_at: timestampSchema.nullable(),
    consecutive_misses: z.int().min(0),
    created_by_user_id: userIdSchema.nullable(),
    created_at: timestampSchema,
    revision: routineRevisionSchema.optional().meta({
      description:
        "Counts the saves of its name, instructions and schedule: send it back with an edit, which is refused when another was saved since. Absent from a server older than the field.",
    }),
    allowed: routineAllowedSchema.optional().meta({
      description:
        "What the caller may do to this routine, judged as pausing, turning on again, deleting and editing it are. Present in the list and the detail; absent from the replies to making, pausing and turning on one, and from a server older than the field.",
    }),
  })
  .strict();
export type Routine = z.infer<typeof routineSchema>;

const routineRunProposalsSchema = z
  .object({
    open: z.int().min(0),
    started: z.int().min(0),
    expired: z.int().min(0),
    withdrawn: z.int().min(0),
    unposted: z.int().min(0).meta({
      description:
        "Those of the counted that never went up in Slack and will not: it had no channel to go up in, the send of the proposal's card, or of the post its run's cards go under, is over without Slack confirming it, or the proposal expired before a card was sent. One still being sent, or to be tried again, is not counted.",
    }),
    unposted_channel_shared: z.int().min(0).meta({
      description:
        "Those of `unposted` held back because another organization shares the channel, as judged before each try to send.",
    }),
    unposted_sharing_unconfirmed: z.int().min(0).meta({
      description:
        "Those of `unposted` held back because Slack did not say, try after try, whether another organization shares the channel.",
    }),
    unposted_refused: z.int().min(0).optional().meta({
      description:
        "Those of `unposted` Slack did not take: withdrawn, so a later run may propose the same thing again. Absent from a server older than the field.",
    }),
    unread: z.int().min(0).optional().meta({
      description:
        "Not a proposal: the issues and pull requests the run did not propose again because Werft could not read from GitHub whether they changed since their last proposal. The next run looks at them again. Absent from a server older than the field.",
    }),
  })
  .strict();

export const routineRunSchema = z
  .object({
    id: z.uuid(),
    scheduled_at: timestampSchema,
    state: z.enum(["open", "ended", "skipped", "failed"]),
    reason: z
      .enum([
        "previous_run_open",
        "server_down",
        "failed",
        "agent_stopped",
        "no_agent_manager",
        "place_unreachable",
        "thread_work_stopped",
        "budget_refused",
        "budget_zero",
        "provider_refused",
        "membership_unconfirmed",
        "guest_instructions",
        "writer_unconfirmed",
        "channel_shared",
        "sharing_unconfirmed",
        "channel_guests",
        "unchanged",
        "source_unreadable",
        "awaited_input",
        "source_deleted",
        "no_sources",
      ])
      .nullable()
      .meta({
        description:
          "Why the time did not run through; null while the run is open and once it ended. `channel_guests`: a routine that updates packages rests while its channel has, or may have, a guest or someone of another organization. `source_deleted`: the run was closed because a message it rests on was deleted. `no_sources`: a look-around with no place to look at chosen yet, so no run opened and nothing was spent. A later release may add a value.",
      }),
    missed_count: z.int().min(0),
    manual: z.boolean().optional().meta({
      description:
        "True on a run a person started with `POST /v1/routines/{id}/run`, whose `scheduled_at` is when they did. Absent from a server older than the field.",
    }),
    session_id: sessionIdSchema.nullable(),
    tokens_used: z.int().min(0).nullable(),
    cost_usd: costUsdSchema.nullable().optional().meta({
      description:
        "What the run's own session cost so far, as `this_month.cost_usd` counts it. Null for a session the caller may not see or whose own `cost_usd` they are not told, for a run with no session, and for one that shares its session with other work (a routine that answers in a thread). Absent from a server older than the field.",
    }),
    paused_for_tokens: z.boolean().optional().meta({
      description:
        "True while the run is open and its session is `pausing` or `paused` with `pause_reason` `heavy_token_use`: the run used the tokens its routine allows one run (`run_token_max`), or its session reached the heavy token use pause. A person's line in its thread carries it on. Absent from a server older than the field.",
    }),
    paused_for_input: z.boolean().optional().meta({
      description:
        "On an open run: true while its session is `pausing` or `paused` with `pause_reason` `awaiting_input`, because a request of the run (an approval or a question) went unanswered. Someone who may answer it, or a person's line in the session, carries the run on. On a skipped run (`previous_run_open` or `thread_work_stopped`): true when the work it would have joined was paused that way when its time came. Absent from a server older than the field.",
    }),
    refused_unanswered: z.int().min(0).optional().meta({
      description:
        "How many calls and questions of the run needed an answer and were refused at once, as no one is there to give it. The run goes on without them and ends as any other. The session's events say which they were. Absent from a server older than the field.",
    }),
    ended_at: timestampSchema.nullable(),
    proposals: routineRunProposalsSchema.nullable().optional().meta({
      description:
        "How the proposals the run made stand now, counted; one open past its time counts as `expired`. Null on a `task` routine's run. Absent from a server older than the field.",
    }),
    /**
     * The Slack channels the run watched: how many posts of the day before it
     * each read, or why it was skipped, and never what a post said. Absent for
     * a guest, and from an older server.
     */
    channels: z
      .array(
        z
          .object({
            channel_id: slackChannelIdSchema.nullable().meta({
              description: CHANNEL_ID_WITHHELD,
            }),
            name: z.string().nullable(),
            is_private: channelNameWithheldSchema,
            state: z.enum(["waiting", "read", "skipped"]),
            // LookAroundChannelSkip, or one a later release added.
            reason: z.string().nullable(),
            posts: z.int().min(0),
          })
          .strict(),
      )
      .optional(),
    unread_places: z
      .array(
        z
          .object({
            source_id: z.uuid(),
            // LookAroundUnread, or one a later release added; none for a guest.
            reason: z.string().optional(),
          })
          .strict(),
      )
      .optional()
      .meta({
        description:
          "The places the run did not read, as the server judged from what the run asked for once it was over: `refused` (GitHub refused the reads), `failed`, `not_read` (it asked for nothing there, said once every record of the run is in), `turned_off` (the agent's settings no longer let it), `not_yet` (`past_tasks`, on a run of an earlier release, which could not read them yet) or a channel's own reason. A guest, or someone who cannot be confirmed as a member, gets no `reason`, and no channel or workspace MCP server. A place it cannot tell of is left out. Absent until the run was judged, on a `task` routine's run, on one that failed for another reason, and from an older server. A later release may add a reason.",
      }),
    github_write_blocked_at: timestampSchema.nullable().default(null).meta({
      deprecated: true,
      description:
        "Always null. A routine's GitHub writes follow its agent's GitHub settings like any session's, so none is refused for being a routine's. Kept so a client written for the earlier field still reads the run.",
    }),
  })
  .strict();
export type RoutineRun = z.infer<typeof routineRunSchema>;

export const listRoutinesResponseSchema = routineCountsSchema
  .extend({ items: z.array(routineSchema) })
  .strict();
export type ListRoutinesResponse = z.infer<typeof listRoutinesResponseSchema>;

export const routineReceiptResponseSchema = z
  .object({ routine: routineSchema, receipt_id: receiptIdSchema.nullable() })
  .strict();
export type RoutineReceiptResponse = z.infer<
  typeof routineReceiptResponseSchema
>;

export const runRoutineResponseSchema = z
  .object({ run_id: z.uuid(), receipt_id: receiptIdSchema })
  .strict();
export type RunRoutineResponse = z.infer<typeof runRoutineResponseSchema>;

export const resumeRoutineResponseSchema = routineReceiptResponseSchema
  .extend({
    unposted: z
      .literal(true)
      .optional()
      .describe(
        "Its runs post nothing in its channel as of now: they are read in the console alone. Left out otherwise.",
      ),
  })
  .strict();
export type ResumeRoutineResponse = z.infer<typeof resumeRoutineResponseSchema>;

/** Its maker may pause it without being told of its agent any more. */
export const pauseRoutineResponseSchema = routineReceiptResponseSchema.extend({
  routine: routineSchema.extend({ agent_id: agentIdSchema.nullable() }),
});

/** `refused`: the channels asked for that the routine does not watch, and why. */
export const setRoutineChannelsResponseSchema = routineReceiptResponseSchema
  .extend({
    refused: z.array(
      z
        .object({
          channel_id: slackChannelIdSchema,
          // RoutineChannelRefusal, or one a later release added.
          reason: z.string(),
        })
        .strict(),
    ),
  })
  .strict();
export type SetRoutineChannelsResponse = z.infer<
  typeof setRoutineChannelsResponseSchema
>;

export const deleteRoutineResponseSchema = z
  .object({ receipt_id: receiptIdSchema })
  .strict();
export type DeleteRoutineResponse = z.infer<typeof deleteRoutineResponseSchema>;

export const getRoutineQuerySchema = paginationQuerySchema;
export type GetRoutineQuery = z.infer<typeof getRoutineQuerySchema>;

export const routineDetailSchema = z
  .object({
    routine: routineSchema,
    people: namedPeopleSchema,
    runs: z.array(routineRunSchema),
    runs_total: z.int().min(0).optional().meta({
      description:
        "How many runs the pages of `runs` hold together. Absent from a server older than the field.",
    }),
    next_cursor: opaqueCursorSchema.nullable(),
    this_month: z
      .object({
        /** Every scheduled time of the month so far, skipped ones included. */
        runs: z.int().min(0),
        proposals: z.int().min(0),
        started: z.int().min(0),
        /** Null for a caller who may not read the agent's usage. */
        cost_usd: costUsdSchema.nullable(),
        /** Absent from a server older than the field. */
        team_since: timestampSchema.nullable().optional(),
      })
      .strict()
      .nullable()
      .optional()
      .meta({
        description:
          "A `look_around` routine's calendar month so far, in its own time zone: the runs scheduled in it, the proposals they made and how many of those were started, and what the runs' own sessions cost. All from `team_since` on, if the agent's managing team changed within the month. The sessions a started proposal opened are not in that cost. Null for a `task` routine. Absent from a server older than the field.",
      }),
  })
  .strict();
export type RoutineDetail = z.infer<typeof routineDetailSchema>;
