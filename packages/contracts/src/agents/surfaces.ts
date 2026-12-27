import { z } from "zod";

import {
  agentIdSchema,
  installationIdSchema,
  OPAQUE_ID_MAX_LENGTH,
  opaqueIdSchema,
  ownerScopeSchema,
  photoUrlSchema,
  revisionSchema,
  surfaceBindingIdSchema,
  timestampSchema,
  userIdSchema,
  workspaceIdSchema,
} from "../shared/index.ts";

/** Where a conversation happens. `api` is a direct client. */
export const SURFACE_KIND_VALUES = ["web", "slack", "api"] as const;
export const surfaceKindSchema = z.enum(SURFACE_KIND_VALUES);

/** The link Slack gave for a message; a browser opens it, so https only. */
export const slackPermalinkSchema = z.url({
  protocol: /^https$/,
  hostname: z.regexes.domain,
});

/**
 * The Slack channel a session or turn started in, as the viewer may see it.
 * `name` is null when the viewer may not see a private channel's name, and
 * when Slack could not say; `is_private` is then true.
 */
export const slackStartChannelSchema = z
  .object({
    name: z.string().min(1).max(255).nullable(),
    is_private: z.boolean(),
  })
  .strict();
export type SlackStartChannel = z.infer<typeof slackStartChannelSchema>;

/** Beside a channel's `name` kept from when it was read, null when withheld. */
export const channelNameWithheldSchema = z.boolean().optional().meta({
  description:
    "True when `name` is null because it is not told to the caller: the channel is private now and the caller is not in it, or Slack could not say. Absent otherwise.",
});

/**
 * The Slack message an input came from. Only where it is, never its text:
 * the permalink opens it for whoever may read it in Slack.
 */
export const slackMessageRefSchema = z.object({
  team_id: z.string().min(1),
  channel_id: z.string().min(1),
  ts: z.string().min(1),
  /** The thread's root when the message is a reply. */
  thread_ts: z.string().min(1).nullable(),
  /** Null when Slack did not answer `chat.getPermalink`. */
  permalink: slackPermalinkSchema.nullable(),
});
export type SlackMessageRef = z.infer<typeof slackMessageRefSchema>;

/** The kind of place inside a chat surface; drives memory visibility. */
export const SURFACE_CHANNEL_KIND_VALUES = [
  "public_channel",
  "private_channel",
  "dm",
] as const;
export const surfaceChannelKindSchema = z.enum(SURFACE_CHANNEL_KIND_VALUES);

/**
 * Admission, not output: `off` stops accepting input, mute only silences.
 * Whether an `on` channel waits for a mention is the agent's one setting.
 */
export const BINDING_MODE_VALUES = ["off", "on"] as const;
export const bindingModeSchema = z.enum(BINDING_MODE_VALUES);

/**
 * What the conversation layer listens to in an `on` channel: `free` every
 * message, `mention` mentions and threads the agent is part of, `off`
 * nothing. Read only while the agent's `CONVERSATION_ROLLOUT_VALUES` switch
 * is on; until then the agent's `mention_only` decides, as before.
 */
export const BINDING_LISTEN_VALUES = ["free", "mention", "off"] as const;
export const bindingListenSchema = z.enum(BINDING_LISTEN_VALUES);

/**
 * How many M1 judgments one channel may have in an hour: each channel's own
 * cap, set with its listening.
 */
export const M1_JUDGMENTS_PER_HOUR_DEFAULT = 12;
export const M1_JUDGMENTS_PER_HOUR_MAX = 60;
export const m1JudgmentsPerHourSchema = z
  .number()
  .int()
  .min(1)
  .max(M1_JUDGMENTS_PER_HOUR_MAX);

/**
 * The agent's switch for the conversation layer. `off`: input takes the
 * path it always took. `shadow`: the same path, the layer's answer only
 * recorded. `on`: the layer decides, and an agent is raised to it once a
 * response server is there.
 */
export const CONVERSATION_ROLLOUT_VALUES = ["off", "shadow", "on"] as const;
export const conversationRolloutSchema = z.enum(CONVERSATION_ROLLOUT_VALUES);
/**
 * What the console may set. `on` is taken from
 * `shadow` alone (`rollout_on_requires_shadow`).
 */
export const SETTABLE_CONVERSATION_ROLLOUT_VALUES = [
  "off",
  "shadow",
  "on",
] as const;
/** `details.reason_code` of a refused change of the switch (400 BAD_REQUEST). */
export const CONVERSATION_ROLLOUT_REFUSAL_VALUES = [
  // `on` asked of a switch at `off`: it always follows a time at `shadow`.
  "rollout_on_requires_shadow",
  // Deprecated: no longer sent. `on` was refused so while it was not open.
  "rollout_on_unavailable",
] as const;
export type ConversationRolloutRefusal =
  (typeof CONVERSATION_ROLLOUT_REFUSAL_VALUES)[number];

export const MEMORY_WRITE_POLICY_VALUES = ["deny", "allow_explicit"] as const;
export const memoryWritePolicySchema = z.enum(MEMORY_WRITE_POLICY_VALUES);

/**
 * `pending_approval`: a private channel none of the agent's admins
 * (`binding.approve`) has let the agent use yet. Input reads only `ready`, so it takes nothing.
 * `left`: a private channel the bot was removed from or left. Inactive: no
 * input is taken and nothing is sent there. The mode and ceiling are kept,
 * the approval is not; the bot coming back makes it `pending_approval`.
 * `gone`: a channel Slack deleted (`channel_deleted`, `group_deleted`, or a
 * public channel Slack no longer finds). Inactive like `left`, kept, never
 * home and holding no approval. A join of the bot (so the channel was not
 * deleted after all) brings it back as it does a `left` one; a public one
 * goes to `ready`.
 */
export const SURFACE_BINDING_STATUS_VALUES = [
  "ready",
  "pending_approval",
  "left",
  "gone",
  "partial",
  "failed",
  "revoked",
] as const;
export const surfaceBindingStatusSchema = z.enum(SURFACE_BINDING_STATUS_VALUES);

/**
 * Whether the agent's bot is in a bound channel, as last seen from Slack.
 * `awaiting_invite`: a private channel the bot cannot join itself.
 * `config_error`: Slack refused the token or scope, so membership is
 * unknown, not missing. `join_failed`: joining a public channel was
 * refused (archived, policy). `error` is Slack's error code.
 */
export const SURFACE_MEMBERSHIP_STATE_VALUES = [
  "joined",
  "awaiting_invite",
  "config_error",
  "join_failed",
] as const;
export const surfaceMembershipSchema = z
  .object({
    state: z.enum(SURFACE_MEMBERSHIP_STATE_VALUES),
    error: z
      .string()
      .regex(/^[a-z_]{1,64}$/)
      .nullable(),
  })
  .strict();

/**
 * What a Slack installation can ever do: read, ask, steer and approve.
 * Recovery, sharing, audit reads, the admin list and deletion are web
 * actions, so no channel setting can hand them to Slack.
 */
export const SLACK_SURFACE_ACTION_VALUES = [
  "session.read",
  "session.submit",
  "session.control",
  "session.approve",
] as const;
export const slackSurfaceActionSchema = z.enum(SLACK_SURFACE_ACTION_VALUES);

/** `summary`: reads in this channel get a summary and a web link. */
export const SURFACE_DISCLOSURE_VALUES = ["full", "summary"] as const;
export const surfaceDisclosureSchema = z.enum(SURFACE_DISCLOSURE_VALUES);

/**
 * A channel's ceiling: the actions its binding allows — approvals only when
 * `session.approve` is listed — and how much of a session it may show.
 */
export const surfaceCeilingSchema = z
  .object({
    actions: z.array(slackSurfaceActionSchema),
    disclosure: surfaceDisclosureSchema,
  })
  .strict();

/**
 * A binding stored without a ceiling of its own: every Slack action, shown in
 * full. The person's role still bounds what they may do.
 */
export const DEFAULT_SURFACE_CEILING = {
  actions: [...SLACK_SURFACE_ACTION_VALUES],
  disclosure: "full",
} as const satisfies z.infer<typeof surfaceCeilingSchema>;

/**
 * How a thread hears of a session's turns. `none` is what a `summary` link
 * moved to: it stays readable on such links, and no writer may pick it.
 */
export const SESSION_LINK_REPORT_MODE_VALUES = [
  "notify_only",
  "progress",
  "per_step",
  "none",
] as const;
export type SessionLinkReportMode =
  (typeof SESSION_LINK_REPORT_MODE_VALUES)[number];
export const REPORT_MODE_CHOICES = [
  "notify_only",
  "progress",
  "per_step",
] as const satisfies readonly SessionLinkReportMode[];
export type ReportModeChoice = (typeof REPORT_MODE_CHOICES)[number];
export const reportModeChoiceSchema = z.enum(REPORT_MODE_CHOICES);
/**
 * The report mode of a thread whose link and channel pick none: one progress
 * message where the agent's conversation rollout is on, one post per turn
 * while it is off or shadow, as before the modes.
 */
export const defaultReportMode = (
  rollout: ConversationRollout,
): ReportModeChoice => (rollout === "on" ? "progress" : "per_step");

/** A place where one agent works: (installation, external surface) → agent. */
export const surfaceBindingSchema = z
  .object({
    id: surfaceBindingIdSchema,
    workspace_id: workspaceIdSchema,
    /** The server-issued service owner, never the chat team id. */
    owner_id: ownerScopeSchema,
    surface: surfaceKindSchema,
    installation_id: installationIdSchema.nullable(),
    /**
     * Channel id as the surface spells it; opaque here. Null on a DM
     * binding: one row covers every DM with the installation's bot.
     */
    external_surface_id: opaqueIdSchema.nullable(),
    surface_kind: surfaceChannelKindSchema.nullable(),
    agent_id: agentIdSchema,
    mode: bindingModeSchema,
    listen: bindingListenSchema,
    m1_judgments_per_hour: m1JudgmentsPerHourSchema,
    /**
     * How the channel's threads hear of their work, unless a thread says.
     * Null: none picked, so `defaultReportMode` of the agent's rollout.
     */
    report_mode: reportModeChoiceSchema.nullable(),
    ceiling: surfaceCeilingSchema,
    /** The agent's home channel; an agent has one at most, never a DM. */
    home: z.boolean(),
    memory_write_policy: memoryWritePolicySchema,
    /**
     * Whether the channel's MCP calls may use the agent's own account: as an
     * admin of the agent set the channel, or, on a public channel no one set,
     * as the agent's `agent_account_public_channels` says. Always false while
     * another organization shares the channel. Absent from an older server.
     */
    agent_account: z.boolean().optional(),
    /**
     * When a guest in the channel paused the agent's account; null while not.
     * Guests leaving do not end it; turning `agent_account` on again does.
     * Absent from an older server.
     */
    agent_account_guest_paused_at: timestampSchema.nullable().optional(),
    status: surfaceBindingStatusSchema,
    /**
     * When one of the agent's admins last approved the channel; null for a binding
     * never held for approval. Input sent before it is not answered.
     */
    approved_at: timestampSchema.nullable().optional(),
    /** Absent on a DM binding and on a channel not checked yet. */
    membership: surfaceMembershipSchema.optional(),
    muted: z.boolean(),
    /**
     * Set while the channel is off after an emergency stop: who stopped it,
     * when and why. Turning it on again clears it and needs a reason of its
     * own. Null otherwise; absent from a server older than the field.
     */
    emergency_stop: z
      .object({
        stopped_at: timestampSchema,
        /**
         * Null when no person is recorded. A person who leaves the workspace
         * keeps their user row, so it still names them.
         */
        stopped_by: z
          .object({
            user_id: userIdSchema,
            name: z.string(),
            photo_url: photoUrlSchema,
          })
          .strict()
          .nullable(),
        reason: z.string(),
      })
      .strict()
      .nullable()
      .optional(),
    /**
     * When, by whom and where the channel's `listen` last changed (`slack`
     * for a button on a proposal, `web` for a save); null until it did. By
     * name only, null when no person is recorded. Absent from a server older
     * than the field.
     */
    listen_changed: z
      .object({
        at: timestampSchema,
        by_name: z.string().nullable(),
        via: z.enum(["slack", "web"]),
      })
      .strict()
      .nullable()
      .optional(),
    /**
     * Whether Slack last said another organization shares the channel, where
     * `listen` cannot go back to `free`. Absent from a server older than the
     * field.
     */
    external_shared: z.boolean().optional(),
    /**
     * Whether the agent may use connected tools, and post the files it made,
     * in the channel while another organization shares it. Each also needs the
     * workspace's own switch (`shared_channel_tools`, `shared_channel_files`).
     * Back to false whenever an organization joins or is invited. Absent from
     * a server older than the fields.
     */
    shared_tools: z.boolean().optional(),
    shared_files: z.boolean().optional(),
    revision: revisionSchema,
    created_at: timestampSchema,
    revoked_at: timestampSchema.nullable(),
  })
  .strict()
  .superRefine((binding, ctx) => {
    // One consumer reads `status`, another reads `revoked_at`; if they can
    // disagree, one of them keeps routing events into a revoked binding.
    if ((binding.status === "revoked") !== (binding.revoked_at !== null)) {
      ctx.addIssue({
        code: "custom",
        path: ["revoked_at"],
        message: "revoked status and revoked_at must agree",
      });
    }
    // The three columns are nullable because `partial` and `failed` are real
    // states: an install can land before the channel is chosen. `ready` is the
    // claim that routing works, so it cannot be missing what routing needs.
    if (binding.surface_kind === "dm" && binding.external_surface_id !== null) {
      ctx.addIssue({
        code: "custom",
        path: ["external_surface_id"],
        message: "a dm binding covers every dm and names no channel",
      });
    }
    if (binding.home && binding.surface_kind === "dm") {
      ctx.addIssue({
        code: "custom",
        path: ["home"],
        message: "a dm binding is never home",
      });
    }
    if (
      binding.status === "pending_approval" &&
      binding.surface_kind !== "private_channel"
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["surface_kind"],
        message: "only a private channel waits for approval",
      });
    }
    if (binding.status === "left") {
      if (binding.surface_kind !== "private_channel") {
        ctx.addIssue({
          code: "custom",
          path: ["surface_kind"],
          message: "only a private channel is left by the bot",
        });
      }
      if (binding.home) {
        ctx.addIssue({
          code: "custom",
          path: ["home"],
          message: "a channel the bot left is never home",
        });
      }
      if (binding.approved_at != null) {
        ctx.addIssue({
          code: "custom",
          path: ["approved_at"],
          message: "a channel the bot left holds no approval",
        });
      }
    }
    if (
      binding.surface !== "slack" ||
      (binding.status !== "ready" &&
        binding.status !== "pending_approval" &&
        binding.status !== "left")
    ) {
      return;
    }
    for (const field of [
      "installation_id",
      "external_surface_id",
      "surface_kind",
    ] as const) {
      if (field === "external_surface_id" && binding.surface_kind === "dm") {
        continue;
      }
      if (binding[field] === null) {
        ctx.addIssue({
          code: "custom",
          path: [field],
          message: `a ready slack binding needs ${field}`,
        });
      }
    }
  });

export const SESSION_LINK_ROLE_VALUES = ["primary", "mirror"] as const;
export const sessionLinkRoleSchema = z.enum(SESSION_LINK_ROLE_VALUES);

/** How much history a newly linked surface may see; the owner chooses. */
export const SESSION_LINK_VISIBILITY_VALUES = ["full", "summary"] as const;
export const sessionLinkVisibilitySchema = z.enum(
  SESSION_LINK_VISIBILITY_VALUES,
);

/**
 * `(installation_id, surface_ref)` is the natural key and stays reserved after
 * revocation: a new message on a revoked thread needs an explicit rebind, it
 * does not quietly open a new session.
 */
// The cap has to admit every pair the component schemas accept, or a valid
// conversation has no representable ref at all — so it is derived, not picked.
// `encodeURIComponent` turns one UTF-16 code unit into at most 9 characters
// (`%EA%B0%80` for a Hangul syllable); a surrogate pair is 2 units and 12
// characters, so 9 per unit is the ceiling. Two components plus the separator.
const MAX_PERCENT_ENCODED_EXPANSION = 9;
export const SURFACE_REF_MAX_LENGTH =
  OPAQUE_ID_MAX_LENGTH * MAX_PERCENT_ENCODED_EXPANSION * 2 + 1;
export const surfaceRefSchema = z.string().min(1).max(SURFACE_REF_MAX_LENGTH);

/** The spelling itself, with no validation — what a refinement can compare to. */
function canonicalSurfaceRef(channelId: string, threadId: string): string {
  return `${encodeURIComponent(channelId)}:${encodeURIComponent(threadId)}`;
}

/**
 * Both components are opaque strings a surface mints, and a surface is free to
 * put a colon in one: plain concatenation makes `("a:b", "c")` and
 * `("a", "b:c")` the same ref, which is two conversations sharing one reserved
 * link key and messages resolving to the wrong session. Percent-encode each
 * component so the separator only ever appears where this function put it.
 */
export function formatSurfaceRef(channelId: string, threadId: string): string {
  if (channelId.length === 0 || threadId.length === 0) {
    throw new TypeError("surface ref: empty component");
  }
  return surfaceRefSchema.parse(canonicalSurfaceRef(channelId, threadId));
}

export type SurfaceKind = z.infer<typeof surfaceKindSchema>;
export type SurfaceChannelKind = z.infer<typeof surfaceChannelKindSchema>;
export type BindingMode = z.infer<typeof bindingModeSchema>;
export type BindingListen = z.infer<typeof bindingListenSchema>;
export type ConversationRollout = z.infer<typeof conversationRolloutSchema>;
export type MemoryWritePolicy = z.infer<typeof memoryWritePolicySchema>;
export type SurfaceBindingStatus = z.infer<typeof surfaceBindingStatusSchema>;
export type SurfaceMembership = z.infer<typeof surfaceMembershipSchema>;
export type SurfaceMembershipState = SurfaceMembership["state"];
export type SlackSurfaceAction = z.infer<typeof slackSurfaceActionSchema>;
export type SurfaceCeiling = z.infer<typeof surfaceCeilingSchema>;
export type SurfaceBinding = z.infer<typeof surfaceBindingSchema>;
