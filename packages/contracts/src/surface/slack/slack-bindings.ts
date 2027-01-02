import { z } from "zod";

import {
  bindingListenSchema,
  m1JudgmentsPerHourSchema,
  reportModeChoiceSchema,
  surfaceBindingSchema,
  surfaceCeilingSchema,
  surfaceChannelKindSchema,
} from "../../agents/surfaces.ts";
import { slackChannelIdSchema } from "../../domain/conversation.ts";
import {
  agentIdSchema,
  receiptIdSchema,
  revisionSchema,
  surfaceBindingIdSchema,
  timestampSchema,
} from "../../shared/index.ts";

// How an agent answers in each Slack channel of its app's install, and in
// its DMs. One write sets one channel; the DM binding is the
// install's single row with no channel id.

/**
 * `off`: the channel is not used. `on`: in use; the agent's `mention_only`
 * setting says whether it waits for a mention.
 */
export const SLACK_BINDING_MODE_VALUES = ["off", "on"] as const;
export const slackBindingModeSchema = z.enum(SLACK_BINDING_MODE_VALUES);

/**
 * Makes the binding of one channel, or replaces the one of
 * `expected_revision`, or the install's DM binding, whole: a missing
 * `ceiling` is the default one. A missing `listen`,
 * `m1_judgments_per_hour` or `report_mode` keeps the channel's, or is
 * `free`, 12 or none picked for a new one; a null `report_mode` picks none
 * (`defaultReportMode`). `home: true` moves the agent's
 * home here. The server asks Slack what kind of channel it is;
 * `channel_kind`, when sent, only has to agree on whether it is the DM row.
 */
export const putSlackBindingRequestSchema = z
  .object({
    channel_id: slackChannelIdSchema.nullable(),
    channel_kind: surfaceChannelKindSchema.optional(),
    /**
     * The `revision` of the binding this was decided on. Left out, no binding
     * was seen, and a save that would change one is refused.
     */
    expected_revision: z.number().int().positive().optional(),
    mode: slackBindingModeSchema,
    listen: bindingListenSchema.optional(),
    m1_judgments_per_hour: m1JudgmentsPerHourSchema.optional(),
    report_mode: reportModeChoiceSchema.nullable().optional(),
    /**
     * Whether the channel's MCP calls may use the agent's own account, set for
     * this channel alone. Missing keeps the channel's; one never set follows
     * the agent's `agent_account_public_channels`. On is refused for the DM
     * binding, for a channel another organization shares, for one with a guest
     * in it, and where Slack cannot say either.
     */
    agent_account: z.boolean().optional(),
    home: z.boolean().default(false),
    ceiling: surfaceCeilingSchema.optional(),
    /**
     * Why the channel is turned on again after an emergency stop; required
     * then (400 otherwise) and kept in the receipt. Ignored on any other save.
     */
    reason: z.string().trim().min(1).max(500).optional(),
  })
  .strict()
  .superRefine((request, ctx) => {
    if (
      request.channel_kind !== undefined &&
      (request.channel_kind === "dm") !== (request.channel_id === null)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["channel_id"],
        message: "a dm binding names no channel, and only a dm binding",
      });
    }
    if (request.home && request.channel_id === null) {
      ctx.addIssue({
        code: "custom",
        path: ["home"],
        message: "a dm binding is never home",
      });
    }
    if (request.agent_account === true && request.channel_id === null) {
      ctx.addIssue({
        code: "custom",
        path: ["agent_account"],
        message: "the agent's account is turned on per channel, never for dms",
      });
    }
  });

/**
 * Changes only what it names on one bound channel. Everything left out keeps
 * what the server has when it saves, so a screen read a while ago never puts
 * back what someone else changed since.
 */
export const patchSlackBindingRequestSchema = z
  .object({
    channel_id: slackChannelIdSchema,
    mode: slackBindingModeSchema.optional(),
    listen: bindingListenSchema.optional(),
    report_mode: reportModeChoiceSchema.nullable().optional(),
    agent_account: z.boolean().optional(),
    /**
     * What the agent may do while another organization shares the channel.
     * Turning one on is refused for a channel not shared, while Slack does
     * not say who shares it, and while the workspace has it off.
     */
    shared_tools: z.boolean().optional(),
    shared_files: z.boolean().optional(),
    home: z.boolean().optional(),
    /** As in the PUT: required to turn on an emergency-stopped channel. */
    reason: z.string().trim().min(1).max(500).optional(),
    /**
     * The `emergency_stop.stopped_at` whoever turns the channel on has read:
     * one stopped again since is not turned on.
     */
    emergency_stopped_at: timestampSchema.optional(),
  })
  .strict()
  .refine(
    ({
      channel_id: _channel,
      reason: _reason,
      emergency_stopped_at: _stopped,
      ...changes
    }) => Object.values(changes).some((value) => value !== undefined),
    { message: "name at least one setting to change" },
  );

export const putSlackBindingResponseSchema = z
  .object({
    slack_binding: surfaceBindingSchema,
    receipt_id: receiptIdSchema,
    /**
     * How many messages the channel held for judgment this save dropped:
     * it now listens to less, is off, or waits for approval. A server
     * older than this field leaves it out.
     */
    dropped_buffered: z.number().int().nonnegative().optional(),
  })
  .strict();

/**
 * The decision of one of the agent's managers on a private channel waiting for
 * approval.
 * `revision` is the binding's revision as the caller read it: a decision on
 * a binding that changed since answers 409, and the same decision again
 * after it landed answers the binding it left.
 */
export const resolveSlackBindingRequestSchema = z
  .object({ revision: revisionSchema })
  .strict();

export const resolveSlackBindingResponseSchema = z
  .object({
    slack_binding: surfaceBindingSchema,
    /** Null when the decision was already made and this call only replays it. */
    receipt_id: receiptIdSchema.nullable(),
  })
  .strict();

/** Why the agent is stopped in the channel: required, kept in the receipt. */
export const emergencyStopSlackBindingRequestSchema = z
  .object({ reason: z.string().trim().min(1).max(500) })
  .strict();

/**
 * What an emergency stop stopped, as counts only: nothing anyone wrote in
 * the channel or its sessions is returned.
 */
export const emergencyStopSlackBindingResponseSchema = z
  .object({
    slack_binding: surfaceBindingSchema,
    stopped: z
      .object({
        sessions: z.number().int().nonnegative(),
        turns: z.number().int().nonnegative(),
        posts: z.number().int().nonnegative(),
      })
      .strict(),
    receipt_id: receiptIdSchema,
  })
  .strict();

/**
 * Why a member of the emergency-stopped private channel turns it on again:
 * required, kept in the receipt.
 */
export const reenableSlackBindingRequestSchema = z
  .object({ reason: z.string().trim().min(1).max(500) })
  .strict();

/**
 * The channel is on again, or was already: then `receipt_id` is null and
 * nothing was written. Ids only: a member may not read the binding's
 * settings.
 */
export const reenableSlackBindingResponseSchema = z
  .object({
    surface_binding_id: surfaceBindingIdSchema,
    receipt_id: receiptIdSchema.nullable(),
  })
  .strict();

/**
 * The deleted channel is off the agent's list, or was already: then
 * `receipt_id` is null and nothing was written.
 */
export const removeSlackBindingResponseSchema = z
  .object({
    surface_binding_id: surfaceBindingIdSchema,
    receipt_id: receiptIdSchema.nullable(),
  })
  .strict();

export const slackBindingParamsSchema = z
  .object({
    id: agentIdSchema,
    binding_id: surfaceBindingIdSchema,
  })
  .strict();

export const SLACK_BINDING_LIST_LIMIT = 500;

/**
 * The agent's live bindings: home first, then oldest first. Whoever only
 * reads the agent's settings gets the private channels they are not in as a
 * count alone.
 */
export const listSlackBindingsResponseSchema = z
  .object({
    items: z.array(surfaceBindingSchema).max(SLACK_BINDING_LIST_LIMIT),
    /** Always sent; an older server leaves it out. */
    hidden_private_channels: z.number().int().nonnegative().optional(),
  })
  .strict();

// Shown as the API's error message, so the web screen says the same.
export const SLACK_BINDING_MESSAGES = {
  notInstalled:
    "이 에이전트는 Slack 앱에 연결돼 있지 않아요. 앱을 연결한 뒤 채널을 설정하세요",
  conflict:
    "같은 채널 설정이 동시에 바뀌었어요. 목록을 새로 읽고 다시 시도하세요",
  dmChannel: "DM은 채널 id 없이 DM 설정으로 정하세요",
  channelUnknown:
    "Slack이 이 채널을 알려주지 않아요. 에이전트를 채널에 초대한 뒤 다시 시도하세요",
  slackUnavailable:
    "지금 Slack에서 채널 정보를 읽지 못했어요. 잠시 뒤 다시 시도하세요",
  pendingHome:
    "승인을 기다리는 비공개 채널은 홈으로 정할 수 없어요. 먼저 승인하세요",
  notPending:
    "이 채널은 승인을 기다리고 있지 않거나, 그 사이에 바뀌었어요. 목록을 새로 읽고 다시 시도하세요",
  notGone:
    "Slack에서 삭제하거나 보관한 채널만 목록에서 뺄 수 있어요. 목록을 새로 읽고 다시 시도하세요",
  externalShared:
    "다른 조직에 공유했거나 초대 중인 채널은 멘션으로만 들을 수 있어요. 듣기를 mention이나 off로 정하세요",
  notChannel:
    "긴급 정지는 채널에서만 할 수 있어요. DM은 DM 설정을 off로 정하세요",
  alreadyStopped:
    "이 채널의 에이전트는 이미 긴급 정지돼 있어요. 풀려면 이유를 적으세요",
  reasonRequired: "채널의 긴급 정지를 풀려면 이유를 적어야 해요",
  agentAccountExternal:
    "외부 조직과 공유한 채널에서는 에이전트 계정을 켤 수 없어요",
  agentAccountSharingUnknown:
    "Slack이 이 채널의 외부 공유 여부를 알려주지 않아 에이전트 계정을 켜지 않았어요. 잠시 뒤 다시 시도하세요",
  agentAccountGuest:
    "게스트나 다른 조직 사람이 있는 채널에서는 에이전트 계정을 켤 수 없어요",
  agentAccountGuestUnknown:
    "Slack에서 이 채널에 게스트나 다른 조직 사람이 있는지 확인하지 못해 에이전트 계정을 켜지 않았어요. 잠시 뒤 다시 시도하세요",
  notShared:
    "지금은 다른 조직과 함께 쓰는 채널이 아니라서 켤 수 없어요. 목록을 새로 읽어 확인하세요",
  sharedUseUnknown:
    "Slack이 이 채널의 외부 공유 여부를 알려주지 않아 켜지 않았어요. 잠시 뒤 다시 시도하세요",
  sharedUseOff:
    "워크스페이스 설정에서 꺼져 있어요. 오너가 먼저 허용해야 채널에서 켤 수 있어요",
} as const;
/** The `details.reason_code` sent with each of those messages. */
export const SLACK_BINDING_REASON_CODES = {
  notInstalled: "not_installed",
  conflict: "conflict",
  dmChannel: "dm_channel",
  channelUnknown: "channel_unknown",
  slackUnavailable: "slack_unavailable",
  pendingHome: "pending_home",
  notPending: "not_pending",
  notGone: "not_gone",
  externalShared: "external_shared_channel",
  notChannel: "not_channel",
  alreadyStopped: "already_emergency_stopped",
  reasonRequired: "reason_required",
  agentAccountExternal: "agent_account_external_shared",
  agentAccountSharingUnknown: "sharing_unknown",
  agentAccountGuest: "guest_in_channel",
  agentAccountGuestUnknown: "guest_unknown",
  notShared: "channel_not_shared",
  sharedUseUnknown: "sharing_unknown",
  sharedUseOff: "workspace_off",
} as const satisfies Record<keyof typeof SLACK_BINDING_MESSAGES, string>;

export type PutSlackBindingRequest = z.infer<
  typeof putSlackBindingRequestSchema
>;
export type PatchSlackBindingRequest = z.infer<
  typeof patchSlackBindingRequestSchema
>;
export type PutSlackBindingResponse = z.infer<
  typeof putSlackBindingResponseSchema
>;
export type ResolveSlackBindingRequest = z.infer<
  typeof resolveSlackBindingRequestSchema
>;
export type ResolveSlackBindingResponse = z.infer<
  typeof resolveSlackBindingResponseSchema
>;
export type RemoveSlackBindingResponse = z.infer<
  typeof removeSlackBindingResponseSchema
>;
export type EmergencyStopSlackBindingRequest = z.infer<
  typeof emergencyStopSlackBindingRequestSchema
>;
export type EmergencyStopSlackBindingResponse = z.infer<
  typeof emergencyStopSlackBindingResponseSchema
>;
export type ReenableSlackBindingRequest = z.infer<
  typeof reenableSlackBindingRequestSchema
>;
export type ReenableSlackBindingResponse = z.infer<
  typeof reenableSlackBindingResponseSchema
>;
export type ListSlackBindingsResponse = z.infer<
  typeof listSlackBindingsResponseSchema
>;
