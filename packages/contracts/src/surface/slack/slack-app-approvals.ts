import { z } from "zod";
import { displayNameSchema } from "../../access-control/workspaces.ts";
import {
  agentIdSchema,
  timestampSchema,
  userIdSchema,
} from "../../shared/index.ts";
import {
  CONFIG_TOKEN_STATE_VALUES,
  slackAppIdSchema,
  slackMissingFeatureSchema,
} from "./slack-apps.ts";
import { slackFeatureIdSchema } from "./slack-features.ts";

/**
 * `needs_approval`: a feature waits for a scope and no one has gone to Slack
 * for it since the last approval. `unfinished`: someone went and has not come
 * back approved. `approved`: every feature has its scopes, or the app's grant
 * is not known.
 */
export const SLACK_APP_APPROVAL_STATE_VALUES = [
  "needs_approval",
  "unfinished",
  "approved",
] as const;
export const slackAppApprovalStateSchema = z.enum(
  SLACK_APP_APPROVAL_STATE_VALUES,
);

/** When someone went to Slack or came back approved; null `by` once their account is gone. */
export const slackAppApprovalStepSchema = z
  .object({
    at: timestampSchema,
    by: z
      .object({ user_id: userIdSchema, display_name: displayNameSchema })
      .strict()
      .nullable(),
  })
  .strict();

export const SLACK_APP_APPROVALS_PAGE_SIZE = 12;

export const listSlackAppApprovalsQuerySchema = z
  .object({
    /** Part of an agent's or its managing team's name. */
    q: z.string().trim().max(200).optional(),
    /** `left` is `needs_approval` and `unfinished` together. */
    state: z.enum(["left", ...SLACK_APP_APPROVAL_STATE_VALUES]).optional(),
    /** Only apps that lack a scope of this feature. */
    feature: slackFeatureIdSchema.optional(),
    page: z.coerce.number().int().min(1).max(10_000).default(1),
  })
  .strict();

export const slackAppApprovalSchema = z
  .object({
    slack_app_id: slackAppIdSchema,
    agent: z.object({ id: agentIdSchema, name: z.string().min(1) }).strict(),
    /** The agent's managing team. */
    team_name: z.string().min(1).nullable(),
    state: slackAppApprovalStateSchema,
    missing_features: z.array(slackMissingFeatureSchema),
    last_started: slackAppApprovalStepSchema.nullable(),
    last_approved: slackAppApprovalStepSchema.nullable(),
  })
  .strict();

export const listSlackAppApprovalsResponseSchema = z
  .object({
    items: z.array(slackAppApprovalSchema).max(SLACK_APP_APPROVALS_PAGE_SIZE),
    /** How many apps the filters match, over all pages. */
    total: z.number().int().min(0),
    /** Every app the caller can approve, whatever the filters. */
    counts: z
      .object({
        needs_approval: z.number().int().min(0),
        unfinished: z.number().int().min(0),
        approved: z.number().int().min(0),
      })
      .strict(),
    /** The features some app lacks a scope for, and how many apps do. */
    missing_features: z.array(
      slackMissingFeatureSchema
        .extend({ apps: z.number().int().min(1) })
        .strict(),
    ),
    /** The app to approve next; null when none is left. */
    next: slackAppApprovalSchema.nullable(),
    /** The newest approval of any of these apps. */
    last_approved: slackAppApprovalStepSchema.nullable(),
    /** Anything but `active`, and no approval can start. */
    config_token: z.enum(CONFIG_TOKEN_STATE_VALUES),
  })
  .strict();

/** Where the console goes once Slack sends the person back. */
export const SLACK_APP_APPROVAL_RETURN_VALUES = ["approvals", "agent"] as const;
export const slackAppApprovalReturnSchema = z.enum(
  SLACK_APP_APPROVAL_RETURN_VALUES,
);

export const startSlackAppApprovalRequestSchema = z
  .object({ return_to: slackAppApprovalReturnSchema })
  .strict();

export type SlackAppApprovalState = z.infer<typeof slackAppApprovalStateSchema>;
export type SlackAppApprovalStep = z.infer<typeof slackAppApprovalStepSchema>;
export type SlackAppApproval = z.infer<typeof slackAppApprovalSchema>;
export type ListSlackAppApprovalsQuery = z.infer<
  typeof listSlackAppApprovalsQuerySchema
>;
export type ListSlackAppApprovalsResponse = z.infer<
  typeof listSlackAppApprovalsResponseSchema
>;
export type SlackAppApprovalReturn = z.infer<
  typeof slackAppApprovalReturnSchema
>;
export type StartSlackAppApprovalRequest = z.infer<
  typeof startSlackAppApprovalRequestSchema
>;
