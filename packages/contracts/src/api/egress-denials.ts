import { z } from "zod";
import {
  pageSchema,
  paginationQuerySchema,
  timestampSchema,
  turnIdSchema,
} from "../shared/ids.ts";

// A destination the egress proxy refused a session's engine: host and port,
// once per turn and destination, with why and by which method where the
// proxy read the request. Never a path.

/**
 * Why a request was refused. `not_listed`: no allowed address covers it.
 * The rest are of an address that is allowed, with entries naming methods or
 * paths: `method` and `path` (no allow covers it), `blocked` (a block
 * does), `traversal` (its path could be read another way), `rule_error` (an
 * entry's rule could not be read), `websocket` (it asked to leave HTTP,
 * which is not carried where requests are read), `tls_handshake_failed` (the
 * tool did not finish TLS with the installation's certificate, as one that
 * does not trust it would not). `web_search_off`: a model call carried the
 * web search tool while WebSearch is off for the session's agent; its host
 * is the model connection's.
 *
 * The last of them are of a request to an API connection's address. A row
 * keeps those in a column of their own, so an api from before them reads the
 * row as one with no reason and does not refuse its own answer.
 */
export const EGRESS_CONNECTION_DENIAL_REASONS = [
  /** No connection of the session's agent is on for the address. */
  "not_connected",
  /** A key header held a value other than the one the session was given. */
  "foreign_key",
  /** The address opens only to a request carrying the session's key. */
  "keyless",
  /**
   * The connection's key is not to go with this method or path. Allowing the
   * address changes nothing.
   */
  "key_rules",
  /**
   * No key is used in a look-around run; or, of a request to any allowed
   * address, the run only reads and the request's method may write.
   */
  "look_around",
  "two_connections",
  /** No key is used where guests or other organizations take part. */
  "place",
  "no_key",
  "key_unusable",
  /** A request that writes carried the session's GitHub token, which reads. */
  "github_read_only",
  /**
   * A GitHub Enterprise Server takes API requests with the session's GitHub
   * token alone. Allowing the address changes nothing.
   */
  "github_api_only",
  /** No GitHub App token could be issued for the session's repositories. */
  "github_unavailable",
  /** Whoever asked for the work can no longer use the session. */
  "access_lost",
  /** The agent's monthly budget is 0 or spent. */
  "budget_spent",
] as const;
export type EgressConnectionDenialReason =
  (typeof EGRESS_CONNECTION_DENIAL_REASONS)[number];
export const EGRESS_DENIAL_REASONS = [
  "not_listed",
  "blocked",
  "method",
  "path",
  "traversal",
  "rule_error",
  "websocket",
  "tls_handshake_failed",
  "web_search_off",
  ...EGRESS_CONNECTION_DENIAL_REASONS,
] as const;
export const egressDenialReasonSchema = z.enum(EGRESS_DENIAL_REASONS);
export type EgressDenialReason = z.infer<typeof egressDenialReasonSchema>;

/**
 * What a refused request's path said that an owner can act on, kept in the
 * path's place. `git_fetch`: a POST to a path ending in `/git-upload-pack`,
 * which a git clone or fetch sends.
 */
export const EGRESS_DENIAL_HINTS = ["git_fetch"] as const;
export const egressDenialHintSchema = z.enum(EGRESS_DENIAL_HINTS);
export type EgressDenialHint = z.infer<typeof egressDenialHintSchema>;

/** A refused request's method as it is kept: letters, as the proxy read it. */
export const egressDenialMethodSchema = z.string().regex(/^[A-Za-z]{1,32}$/);

export const sessionEgressDenialSchema = z.object({
  /** Null for a refusal outside a turn. */
  turn_id: turnIdSchema.nullable(),
  host: z.string().min(1).max(253),
  port: z.number().int().min(1).max(65535),
  created_at: timestampSchema,
  /** The first refusal of the turn and destination. An api from before it leaves all three out. */
  reason: egressDenialReasonSchema.optional(),
  /** The method refused, where the proxy read the request. */
  method: egressDenialMethodSchema.optional(),
  hint: egressDenialHintSchema.optional(),
});

export const listSessionEgressDenialsQuerySchema = paginationQuerySchema;

export const listSessionEgressDenialsResponseSchema = pageSchema(
  sessionEgressDenialSchema,
);

/**
 * One destination refused an agent's sessions, every refusal still kept
 * folded into one line: the same host and port for the same agent.
 */
export const egressDenialSummarySchema = z.object({
  /** Null for sessions that ran without an agent. */
  agent_id: z.uuid().nullable(),
  host: z.string().min(1).max(253),
  port: z.number().int().min(1).max(65535),
  /** The UTC dates it was first and last refused. */
  first_denied_on: z.iso.date(),
  last_denied_on: z.iso.date(),
  /**
   * One per recorded turn the destination was refused in, however often within
   * it. The same attempt refused the same destination again within 5 seconds
   * of the proxy's earlier answer is recorded once: the proxy remembers a
   * refusal for that long and does not ask the API. Only of the sessions the
   * reader may view, and left out when they may view none.
   */
  denied_turns: z.number().int().min(1).optional(),
  /**
   * Each reason, method and hint among the line's refusals, once, in the
   * order of their lists (methods by name). An api from before them leaves
   * all three out.
   */
  reasons: z.array(egressDenialReasonSchema).optional(),
  /** Why the latest of them was refused. An older API leaves it out. */
  last_reason: egressDenialReasonSchema.optional(),
  methods: z.array(egressDenialMethodSchema).optional(),
  hints: z.array(egressDenialHintSchema).optional(),
});

export const listEgressDenialSummariesQuerySchema = paginationQuerySchema;

export const listEgressDenialSummariesResponseSchema = pageSchema(
  egressDenialSummarySchema,
);

export type SessionEgressDenial = z.infer<typeof sessionEgressDenialSchema>;
export type EgressDenialSummary = z.infer<typeof egressDenialSummarySchema>;
export type ListEgressDenialSummariesQuery = z.infer<
  typeof listEgressDenialSummariesQuerySchema
>;
export type ListEgressDenialSummariesResponse = z.infer<
  typeof listEgressDenialSummariesResponseSchema
>;
export type ListSessionEgressDenialsQuery = z.infer<
  typeof listSessionEgressDenialsQuerySchema
>;
export type ListSessionEgressDenialsResponse = z.infer<
  typeof listSessionEgressDenialsResponseSchema
>;
