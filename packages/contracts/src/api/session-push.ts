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

/**
 * The `reason` of a push whose answer never came, by how its end was learned
 * later: GitHub does not have it, or a person looked and said. One GitHub
 * has reads `pushed` with no reason.
 */
export const SESSION_PUSH_FOUND_REASON_VALUES = [
  "not_on_github",
  "said_by_person",
] as const;
export type SessionPushFoundReason =
  (typeof SESSION_PUSH_FOUND_REASON_VALUES)[number];

/** One branch or tag a session's `git push` sent to GitHub. */
export const sessionPushSchema = z.object({
  id: z.uuid(),
  session_id: sessionIdSchema,
  turn_id: z.string().nullable().meta({
    description:
      "The turn that ran the push. Null for one an earlier version made.",
  }),
  repository_id: z.string().min(1),
  ref: z.string().min(1).meta({
    description: "`refs/heads/<branch>` or `refs/tags/<tag>`.",
  }),
  previous_commit: z.string().nullable().meta({
    description: "What the ref held before. Null when the push made it.",
  }),
  commit: z.string().nullable().meta({
    description:
      "What the push put there. Null when it deleted the ref, or an update ended it before it had one.",
  }),
  state: sessionPushStateSchema,
  reason: z.string().nullable().meta({
    description:
      "Why GitHub did not take it, as `git push` printed it, or how an update ended it. `not_on_github` or `said_by_person` for one whose answer never came: how its end was learned later.",
  }),
  sent_at: timestampSchema,
  later_answer: sessionPushStateSchema.exclude(["sent"]).optional().meta({
    description:
      "What GitHub answered after `state` had been written, by GitHub asked meanwhile or by a person, where the answer says otherwise. `pushed` only once GitHub, asked again, has the push's commit on that ref, or no longer has a ref it deleted. `state`, `reason` and the push's receipt stay as they were written; whether a pull request can be opened of the push goes by this. Absent on any other push, and from a server before the field.",
  }),
  unconfirmed: z.boolean().optional().meta({
    description:
      "True on a `sent` push whose answer never came and that GitHub, asked since, has not settled. `POST /v1/sessions/{id}/pushes/{push_id}/end` lets a person who looked say how it ended. Absent on any other push, and from a server before the field.",
  }),
  endable: z.boolean().optional().meta({
    description:
      "On an `unconfirmed` push only: whether the caller may say how it ended, a signed-in person who may send the session a message.",
  }),
  url: z.url().nullable().optional().meta({
    description:
      "On an `unconfirmed` push only: its branch or tag on GitHub. Null when the workspace no longer lists the repository.",
  }),
});
export type SessionPush = z.infer<typeof sessionPushSchema>;

export const sessionPushParamsSchema = z.object({
  id: z.uuid(),
  push_id: z.uuid(),
});

/** What a person who looked at GitHub says of an `unconfirmed` push. */
export const endSessionPushRequestSchema = z.strictObject({
  pushed: z.boolean().meta({
    description: "Whether GitHub has what the push sent.",
  }),
});
export type EndSessionPushRequest = z.infer<typeof endSessionPushRequestSchema>;

/** The session's pushes, newest first. */
export const listSessionPushesResponseSchema = z.object({
  items: z.array(sessionPushSchema),
});
export type ListSessionPushesResponse = z.infer<
  typeof listSessionPushesResponseSchema
>;
