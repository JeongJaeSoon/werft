import { z } from "zod";

import {
  agentIdSchema,
  revisionSchema,
  sessionIdSchema,
  timestampSchema,
  userIdSchema,
} from "../shared/index.ts";
import { admissionStateSchema, sessionStatusSchema } from "./session.ts";

/** A pull request by number and link only: no title, which may quote the session. */
export const frozenPullRequestSchema = z
  .object({ number: z.number().int().positive(), url: z.url() })
  .strict();

/**
 * A session frozen because its requester was disabled. It takes no further
 * input. A workspace admin may end it and close its pull requests without
 * reading it.
 */
export const frozenSessionSchema = z
  .object({
    session_id: sessionIdSchema,
    agent_id: agentIdSchema.nullable().meta({
      description:
        "The agent the session was created for. Null for a session created without `agent_release_id`.",
    }),
    /** The disabled person who asked for the session. */
    departed_user_id: userIdSchema,
    status: sessionStatusSchema,
    admission_state: admissionStateSchema.meta({
      description:
        "Where the session is in its life. One already `stopping`, `stopped`, `closing` or `closed` needs no ending.",
    }),
    revision: revisionSchema.meta({
      description:
        "Send as `expected_revision` to `POST /v1/admin/sessions/{id}/terminate`.",
    }),
    created_at: timestampSchema,
    frozen_at: timestampSchema,
    open_pull_requests: z.array(frozenPullRequestSchema),
  })
  .strict();

export const FROZEN_SESSION_LIST_LIMIT = 200;

export const listFrozenSessionsResponseSchema = z
  .object({
    items: z.array(frozenSessionSchema).max(FROZEN_SESSION_LIST_LIMIT),
    total: z
      .number()
      .int()
      .nonnegative()
      .meta({
        description: `Every frozen session that has not ended. \`items\` holds the ${FROZEN_SESSION_LIST_LIMIT} frozen longest, an ended one among them while a pull request of it is open.`,
      }),
  })
  .strict();

export type FrozenSession = z.infer<typeof frozenSessionSchema>;
export type ListFrozenSessionsResponse = z.infer<
  typeof listFrozenSessionsResponseSchema
>;
