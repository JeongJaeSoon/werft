import { z } from "zod";
import {
  DEFAULT_USER_LOCALE,
  userLocaleSchema,
} from "../access-control/auth.ts";
import {
  pageSchema,
  paginationQuerySchema,
  timestampSchema,
  turnIdSchema,
} from "../shared/ids.ts";
import { photoUrlSchema } from "../shared/named-person.ts";

// One request to an API connection's address: who asked, whose key went out,
// where to and how it ended. Never a key, a stand-in, a query value, a header
// or a body.

export const EGRESS_REQUEST_END_REASONS = [
  "done",
  "echo_cut",
  "upstream_failed",
  "client_closed",
] as const;

/** Whose name a request went out in, when not a connection's. */
export const EGRESS_REQUEST_IDENTITIES = ["github_app"] as const;

/** Which connection key went out; `none` when the request left without one. */
export const EGRESS_REQUEST_KEY_LEVELS = [
  "workspace",
  "agent",
  "none",
] as const;

export const egressRequestSchema = z.object({
  id: z.uuid(),
  agent_id: z.uuid(),
  /** Null once the agent is deleted. */
  agent_name: z.string().nullable(),
  session_id: z.uuid(),
  /** Null for a request made between turns. */
  turn_id: turnIdSchema.nullable(),
  requester_kind: z.string().nullable(),
  requester_id: z.string().nullable(),
  /** Null when the requester is no person of this installation. */
  requester_name: z.string().nullable(),
  requester_photo_url: photoUrlSchema,
  /** Null for a request that names no connection. */
  connection_id: z.uuid().nullable(),
  /** Null once the connection is deleted. */
  connection_name: z.string().nullable(),
  /**
   * `github_app` when a session's own request to GitHub's API went out with
   * the GitHub App's token; its `key_level` is `none`. Null otherwise.
   */
  identity: z.enum(EGRESS_REQUEST_IDENTITIES).nullable(),
  key_level: z.enum(EGRESS_REQUEST_KEY_LEVELS),
  key_version: z.number().int().nullable(),
  method: z.string(),
  host: z.string(),
  port: z.number().int().min(1).max(65535),
  /** As sent, with every query value masked. */
  path: z.string(),
  path_truncated: z.boolean(),
  allowed_at: timestampSchema,
  /** Null, as are the four below, until the proxy tells how it ended. */
  ended_at: timestampSchema.nullable(),
  status: z.number().int().nullable(),
  bytes_sent: z.number().int().nonnegative().nullable(),
  bytes_received: z.number().int().nonnegative().nullable(),
  end_reason: z.enum(EGRESS_REQUEST_END_REASONS).nullable(),
  recheck_of: z
    .uuid()
    .optional()
    .describe(
      "The first line of the same request, on a line written because its permission was asked for again after the answer was lost. Left out otherwise, and on lines from before it was kept.",
    ),
});

export const listEgressRequestsQuerySchema = paginationQuerySchema.extend({
  connection_id: z.uuid().optional(),
  key_level: z.enum(EGRESS_REQUEST_KEY_LEVELS).optional(),
  requester_id: z.string().min(1).max(256).optional(),
});

/** GET …/egress-requests/file: every line the list would show, as CSV. */
export const egressRequestFileQuerySchema = listEgressRequestsQuerySchema
  .omit({ cursor: true, limit: true })
  .extend({
    language: userLocaleSchema
      .default(DEFAULT_USER_LOCALE)
      .describe("The language of its headings, levels and results."),
  })
  .strict();

/** A person whose requests the reader may view, to narrow the list by. */
export const egressRequesterSchema = z.object({
  requester_id: z.string(),
  requester_name: z.string(),
  requester_photo_url: photoUrlSchema,
});

/**
 * Requests of sessions the reader may not view, told only as a total for each
 * connection and address: no session, person, path or time.
 */
export const egressRequestUnseenSchema = z.object({
  /** Null for requests that name no connection. */
  connection_id: z.uuid().nullable(),
  /** Null once the connection is deleted. */
  connection_name: z.string().nullable(),
  host: z.string(),
  port: z.number().int().min(1).max(65535),
  /** One whose permission was asked for again counts once, as below. */
  requests: z.number().int().min(1),
  /**
   * Answered 400 or higher, cut for an echoed key, or cut off or not reached
   * on the upstream's side.
   */
  failed: z.number().int().nonnegative(),
  /** How it ended has not been told, so neither failed nor done. */
  unknown_end: z.number().int().nonnegative(),
  /** The UTC date of the latest one. */
  last_used_on: z.iso.date(),
});

export const listEgressRequestsResponseSchema = pageSchema(
  egressRequestSchema,
).extend({
  /**
   * On the first page only, and left out of a list narrowed by
   * `requester_id`, which would tell whose they are.
   */
  unseen: z.array(egressRequestUnseenSchema).optional(),
  /** On the first page only: the people behind every line the reader may view. */
  requesters: z.array(egressRequesterSchema).optional(),
});

export type EgressRequestLine = z.infer<typeof egressRequestSchema>;
export type EgressRequestUnseen = z.infer<typeof egressRequestUnseenSchema>;
export type EgressRequester = z.infer<typeof egressRequesterSchema>;
export type EgressRequestFileQuery = z.infer<
  typeof egressRequestFileQuerySchema
>;
export type ListEgressRequestsQuery = z.infer<
  typeof listEgressRequestsQuerySchema
>;
export type ListEgressRequestsResponse = z.infer<
  typeof listEgressRequestsResponseSchema
>;
