import { z } from "zod";

/** Why a booked deletion of an unused session was let go; rows keep the first. */
export const SESSION_CLEANUP_DEFERRED_REASON_VALUES = [
  "push_request_undecided",
  "recovery_required",
] as const;

/**
 * What took a session out of sight for good: nobody used it for long, an
 * owner deleted its conversation, the Slack app it came from was removed, or
 * a deletion made before the database was restored is carried out again.
 */
export const SESSION_REMOVAL_CAUSE_VALUES = [
  "unused",
  "person_deleted",
  "slack_removed",
  "recorded",
] as const;
export type SessionRemovalCause = (typeof SESSION_REMOVAL_CAUSE_VALUES)[number];

/** The most unused sessions one answer counts. */
export const UNUSED_SESSIONS_COUNTED_MAX = 1_000;

export const unusedSessionsQuerySchema = z.object({
  after_days: z.coerce.number().int().min(30).max(3650),
});

export const unusedSessionsSchema = z
  .object({
    due: z.number().int().nonnegative().max(UNUSED_SESSIONS_COUNTED_MAX).meta({
      description:
        "The sessions whose deletion would be booked with this period now.",
    }),
    more: z.boolean().meta({
      description: "True when there are more than `due` counts.",
    }),
    booked: z.number().int().nonnegative().meta({
      description:
        "The unused sessions whose deletion is booked already, whatever the period.",
    }),
  })
  .strict();
export type UnusedSessions = z.infer<typeof unusedSessionsSchema>;
