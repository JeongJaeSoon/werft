import { z } from "zod";

import { sessionIdSchema, timestampSchema } from "../shared/index.ts";

/**
 * How a push a session sent ended. `sent` is on record ahead of the send and
 * stays when nobody learned the result: the branch on GitHub says it then.
 */
export const SESSION_PUSH_STATE_VALUES = ["sent", "pushed", "refused"] as const;
export const sessionPushStateSchema = z.enum(SESSION_PUSH_STATE_VALUES);
export type SessionPushState = z.infer<typeof sessionPushStateSchema>;

/**
 * The `reason` of a push an earlier version was asked for and an update
 * ended: it was not sent; it was, and its pull request was not opened; or it
 * was, and nobody learned whether its pull request is open.
 */
export const SESSION_PUSH_UPDATE_REASON_VALUES = [
  "server_updated",
  "pull_request_not_opened",
  "pull_request_unknown",
] as const;
export type SessionPushUpdateReason =
  (typeof SESSION_PUSH_UPDATE_REASON_VALUES)[number];

/** One branch or tag a session's `git push` sent to GitHub. */
export const sessionPushSchema = z.object({
  id: z.uuid(),
  session_id: sessionIdSchema,
  // The turn that ran the push; null for one an earlier version made.
  turn_id: z.string().nullable(),
  repository_id: z.string().min(1),
  // `refs/heads/<branch>` or `refs/tags/<tag>`.
  ref: z.string().min(1),
  // What the ref held before; null when the push made it.
  previous_commit: z.string().nullable(),
  // Null when the push deleted the ref, or an update ended it before it had one.
  commit: z.string().nullable(),
  state: sessionPushStateSchema,
  // Why GitHub did not take it, as the session's client was told, or one of
  // SESSION_PUSH_UPDATE_REASON_VALUES.
  reason: z.string().nullable(),
  sent_at: timestampSchema,
});
export type SessionPush = z.infer<typeof sessionPushSchema>;

/** The session's pushes, newest first. */
export const listSessionPushesResponseSchema = z.object({
  items: z.array(sessionPushSchema),
});
export type ListSessionPushesResponse = z.infer<
  typeof listSessionPushesResponseSchema
>;
