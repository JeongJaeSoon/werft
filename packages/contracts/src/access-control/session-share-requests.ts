import { z } from "zod";

import { storesAsSent } from "../api/direct-message-writes.ts";
import { conversationTopicIdSchema } from "../domain/conversation.ts";
import {
  opaqueCursorSchema,
  PAGE_LIMIT_DEFAULT,
  PAGE_LIMIT_MAX,
  revisionSchema,
  userIdSchema,
} from "../shared/index.ts";
import { AUDIT_READ_CATEGORY_VALUES } from "./authorization.ts";
import type { SESSION_SHARE_SCOPE_VALUES } from "./session-shares.ts";
import { teamIdSchema } from "./teams.ts";

// What sharing, audit reads and an owner's hold on a session are asked with.
// Apart from the answers, which the core package's `./schemas` entry carries.

/**
 * What a person may set. `private_channel` follows the channel the session
 * came from and is never chosen.
 */
export const SETTABLE_SESSION_SHARE_SCOPE_VALUES = [
  "private",
  "people",
  "team",
  "workspace",
] as const satisfies readonly (typeof SESSION_SHARE_SCOPE_VALUES)[number][];

export const SESSION_SHARE_TARGET_LIMIT = 100;

export const setSessionShareRequestSchema = z
  .object({
    scope: z.enum(SETTABLE_SESSION_SHARE_SCOPE_VALUES),
    user_ids: z.array(userIdSchema).max(SESSION_SHARE_TARGET_LIMIT).optional(),
    team_ids: z.array(teamIdSchema).max(SESSION_SHARE_TARGET_LIMIT).optional(),
    view_only_user_ids: z
      .array(userIdSchema)
      .max(SESSION_SHARE_TARGET_LIMIT)
      .optional()
      .describe(
        "Those of `user_ids` who only view the session; the others may go on with it. Left out, whoever is named already keeps what they had and the rest may go on.",
      ),
    view_only_team_ids: z
      .array(teamIdSchema)
      .max(SESSION_SHARE_TARGET_LIMIT)
      .optional()
      .describe(
        "Those of `team_ids` whose people only view the session, as `view_only_user_ids`. Someone in several of the teams may go on when one of them may.",
      ),
    expected_revision: revisionSchema.optional(),
  })
  .strict()
  .superRefine((body, ctx) => {
    // Targets belong to the scope that names them, and that scope names one.
    for (const [key, scope] of [
      ["user_ids", "people"],
      ["team_ids", "team"],
    ] as const) {
      const count = body[key]?.length ?? 0;
      if (body.scope === scope ? count === 0 : count > 0) {
        ctx.addIssue({
          code: "custom",
          path: [key],
          message:
            body.scope === scope
              ? `scope ${scope} names at least one target`
              : `only scope ${scope} takes ${key}`,
        });
      }
      const named = new Set(body[key]?.map((id) => id.toLowerCase()));
      if (
        body[`view_only_${key}`]?.some((id) => !named.has(id.toLowerCase()))
      ) {
        ctx.addIssue({
          code: "custom",
          path: [`view_only_${key}`],
          message: `every one of view_only_${key} is in ${key}`,
        });
      }
    }
  });

const targetIds = (id: typeof userIdSchema | typeof teamIdSchema) =>
  z
    .string()
    .min(1)
    .max(SESSION_SHARE_TARGET_LIMIT * 37)
    .transform((value) => value.split(","))
    .pipe(z.array(id).max(SESSION_SHARE_TARGET_LIMIT))
    .optional();

/** GET /v1/sessions/{id}/share/access: comma-separated ids. */
export const sessionShareAccessQuerySchema = z.strictObject({
  user_ids: targetIds(userIdSchema),
  team_ids: targetIds(teamIdSchema),
});
export type SessionShareAccessQuery = z.infer<
  typeof sessionShareAccessQuerySchema
>;

// Kept in a text column and an event: Postgres refuses a NUL and changes a
// lone surrogate, so either is a bad request, not a failed write.
export const justificationSchema = z
  .string()
  .trim()
  .min(1)
  .max(1000)
  .refine(storesAsSent);

// Optional here and required by the policy, so a read that leaves one out or
// sends only whitespace is refused as `justification_required` and recorded
// as refused. A category is an enum, so an empty one is a 400.
const auditReasonText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .refine(storesAsSent)
    .transform((text) => text || undefined)
    .optional();

/**
 * An owner reading a session outside its share. It needs all three parts of
 * the reason, which are kept with the decision; the read changes nothing.
 */
export const auditReadRequestSchema = z
  .object({
    justification_category: z
      .enum(AUDIT_READ_CATEGORY_VALUES)
      .optional()
      .describe("The kind of reason for the read."),
    justification: auditReasonText(1000).describe("Why the session is read."),
    justification_reference: auditReasonText(200).describe(
      "The record kept outside Werft that the read answers to, such as a ticket number, an incident number or a link.",
    ),
    cursor: opaqueCursorSchema.optional(),
    limit: z
      .number()
      .int()
      .min(1)
      .max(PAGE_LIMIT_MAX)
      .default(PAGE_LIMIT_DEFAULT),
  })
  .strict();

/** One row of `auditTargetSchema`'s conversations, and no other of its own. */
export const conversationAuditReadRequestSchema = auditReadRequestSchema.extend(
  {
    topic_id: conversationTopicIdSchema.nullable().meta({
      description:
        "The `topic_id` of the row to read, as the audit target list gave it. Null reads what was written in no thread or topic.",
    }),
  },
);

/** The reason alone: one turn's tool calls come in one answer. */
export const auditToolCallsRequestSchema = auditReadRequestSchema.omit({
  cursor: true,
  limit: true,
});

export const auditTargetsQuerySchema = z
  .object({
    user_id: userIdSchema.describe("Whose conversations and sessions to list."),
    cursor: opaqueCursorSchema.optional(),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(PAGE_LIMIT_MAX)
      .default(PAGE_LIMIT_DEFAULT),
  })
  .strict();

export const adminTerminateSessionRequestSchema = z
  .object({
    expected_revision: revisionSchema,
    justification: justificationSchema,
  })
  .strict();

export const adminClosePullRequestsRequestSchema = z
  .object({
    justification: justificationSchema,
    urls: z.array(z.url()).min(1).optional().meta({
      description:
        "Closes only these: the `url` of pull requests an earlier answer left open. When one is not an address on record for the session, nothing is closed. Every open one when omitted.",
    }),
  })
  .strict();

/**
 * Why an owner emergency-stops one session, and why the stop is lifted, as
 * chosen: each is kept as its value and read in the reader's language. No
 * value is in both lists, so an audit row says which of the two it was.
 */
export const SESSION_STOP_REASON_VALUES = [
  "secret_exposed",
  "unwanted_work",
  "stop_other",
] as const;
export type SessionStopReason = (typeof SESSION_STOP_REASON_VALUES)[number];
export const SESSION_STOP_LIFT_REASON_VALUES = [
  "resolved",
  "not_a_problem",
  "lift_other",
] as const;
export type SessionStopLiftReason =
  (typeof SESSION_STOP_LIFT_REASON_VALUES)[number];

export const adminRevokeSessionExecutionRequestSchema = z
  .object({
    reason: z.enum(SESSION_STOP_REASON_VALUES).meta({
      description:
        "Why the session is stopped: `secret_exposed` (secrets or personal data came out), `unwanted_work` (it is doing something it should not) or `stop_other`.",
    }),
  })
  .strict();

export const adminRestoreSessionExecutionRequestSchema = z
  .object({
    reason: z.enum(SESSION_STOP_LIFT_REASON_VALUES).meta({
      description:
        "Why the stop is lifted: `resolved` (the cause was found and fixed), `not_a_problem` or `lift_other`.",
    }),
  })
  .strict();

export type SetSessionShareRequest = z.infer<
  typeof setSessionShareRequestSchema
>;
export type AuditReadRequest = z.infer<typeof auditReadRequestSchema>;
export type ConversationAuditReadRequest = z.infer<
  typeof conversationAuditReadRequestSchema
>;
export type AuditToolCallsRequest = z.infer<typeof auditToolCallsRequestSchema>;
export type AuditTargetsQuery = z.infer<typeof auditTargetsQuerySchema>;
