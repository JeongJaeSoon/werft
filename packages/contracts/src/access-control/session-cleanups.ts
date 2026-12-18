import { z } from "zod";

import {
  agentIdSchema,
  opaqueCursorSchema,
  PAGE_LIMIT_DEFAULT,
  PAGE_LIMIT_MAX,
  sessionIdSchema,
  timestampSchema,
  userIdSchema,
} from "../shared/index.ts";

/**
 * The cleanup of sessions long unused, as an admin lists it: told and
 * about to go, hidden and still restorable (or being purged), and put off
 * because something was still to be decided.
 */
export const SESSION_CLEANUP_LIST_VALUES = [
  "notified",
  "deleted",
  "deferred",
] as const;

export const SESSION_CLEANUP_ROW_STATE_VALUES = [
  "notified",
  "deleted",
  "purging",
  "restored",
] as const;

export const SESSION_CLEANUP_NOTICE_VALUES = [
  "pending",
  "sent",
  "no_thread",
  "failed",
] as const;

export const SESSION_CLEANUP_DEFERRED_REASON_VALUES = [
  "push_request_undecided",
  "recovery_required",
] as const;

export const listSessionCleanupsQuerySchema = z.object({
  state: z.enum(SESSION_CLEANUP_LIST_VALUES),
  cursor: opaqueCursorSchema.optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(PAGE_LIMIT_MAX)
    .default(PAGE_LIMIT_DEFAULT),
});

export const sessionCleanupSchema = z
  .object({
    session_id: sessionIdSchema,
    state: z.enum(SESSION_CLEANUP_ROW_STATE_VALUES),
    title: z.string().nullable(),
    agent_id: agentIdSchema.nullable(),
    requested_by_user_id: userIdSchema.nullable(),
    slack_permalink: z.string().nullable(),
    last_used_at: timestampSchema,
    notified_at: timestampSchema,
    delete_after: timestampSchema.nullable(),
    slack_notice: z.enum(SESSION_CLEANUP_NOTICE_VALUES),
    deleted_at: timestampSchema.nullable(),
    purge_after: timestampSchema.nullable(),
    restorable: z.boolean(),
    deferred_at: timestampSchema.nullable(),
    deferred_reason: z.enum(SESSION_CLEANUP_DEFERRED_REASON_VALUES).nullable(),
  })
  .strict();

const countSchema = z.number().int().nonnegative();

export const listSessionCleanupsResponseSchema = z
  .object({
    counts: z
      .object({
        notified: countSchema,
        deleted: countSchema,
        purging: countSchema,
        purged: countSchema,
        deferred: countSchema,
      })
      .strict(),
    items: z.array(sessionCleanupSchema).max(PAGE_LIMIT_MAX),
    next_cursor: opaqueCursorSchema.nullable(),
  })
  .strict();

export const restoreSessionCleanupParamsSchema = z.object({
  session_id: sessionIdSchema,
});

export const restoreSessionCleanupResponseSchema = z
  .object({
    session_id: sessionIdSchema,
    state: z.literal("restored"),
    restored_at: timestampSchema,
  })
  .strict();

export type ListSessionCleanupsQuery = z.infer<
  typeof listSessionCleanupsQuerySchema
>;
export type SessionCleanupView = z.infer<typeof sessionCleanupSchema>;
export type ListSessionCleanupsResponse = z.infer<
  typeof listSessionCleanupsResponseSchema
>;
export type RestoreSessionCleanupResponse = z.infer<
  typeof restoreSessionCleanupResponseSchema
>;
