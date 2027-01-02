import { z } from "zod";
import {
  pageSchema,
  paginationQuerySchema,
  timestampSchema,
  turnIdSchema,
} from "../shared/ids.ts";

// An address a session's engine reached outside, allowed: host and port, once
// per turn, route and address, with the proxy's totals. Never a path, a
// query, a header or a body.

/**
 * How it went out. `forward`: an address an owner allowed. `repository`: a git
 * clone or fetch of a catalog repository. `packages`: a public package
 * registry.
 */
export const EGRESS_ACCESS_ROUTES = [
  "forward",
  "repository",
  "packages",
] as const;
export const egressAccessRouteSchema = z.enum(EGRESS_ACCESS_ROUTES);
export type EgressAccessRoute = z.infer<typeof egressAccessRouteSchema>;

const egressAccessLineSchema = z.object({
  route: egressAccessRouteSchema,
  /** The repository's catalog id, or the registry's name; null for `forward`. */
  route_ref: z.string().min(1).nullable(),
  host: z.string().min(1).max(253),
  port: z.number().int().min(1).max(65535),
  network: z.enum(["public", "private"]),
  /** Tunnels that stood, or requests for plain HTTP, git and packages. 0 until the proxy reports. */
  connections: z.number().int().nonnegative(),
  bytes_sent: z.number().int().nonnegative(),
  bytes_received: z.number().int().nonnegative(),
});

/**
 * `allowed_by` of an address no allowed address listed, opened read-only
 * because public web read is on. The colon keeps it apart from every host an
 * allowed address can name.
 */
export const ALLOWED_BY_PUBLIC_WEB_READ = "public:web_read";

export const sessionEgressAccessSchema = egressAccessLineSchema.extend({
  /** Null for a way out outside a turn, such as the clone a session starts with. */
  turn_id: turnIdSchema.nullable(),
  first_allowed_at: timestampSchema,
  /** When a connection or bytes were last reported. */
  last_at: timestampSchema,
  /**
   * What opened a `forward` address other than a row for its exact host: the
   * wildcard row's host (`*.example.com`), `public:web_read` when no row
   * listed it and public web read opened it, or the registry's host when a
   * secret for it opened the address its downloads come from. Absent
   * otherwise, and from an api before the field.
   */
  allowed_by: z.string().min(1).optional(),
});

export const listEgressAccessesQuerySchema = paginationQuerySchema.extend({
  route: egressAccessRouteSchema.optional(),
});

export const listSessionEgressAccessesResponseSchema = pageSchema(
  sessionEgressAccessSchema,
);

/** One agent's turns folded into one line per route, route ref, host, port and network. */
export const egressAccessSummarySchema = egressAccessLineSchema.extend({
  /** Null for sessions that ran without an agent. */
  agent_id: z.uuid().nullable(),
  /** The UTC date a session first went out to it. */
  first_on: z.iso.date(),
  /** The UTC date a connection or bytes were last reported. */
  last_on: z.iso.date(),
  /**
   * The turns that reached it, of the sessions the reader may view; a way out
   * outside a turn counts none. Left out when they may view none.
   */
  turns: z.number().int().nonnegative().optional(),
});

export const listEgressAccessSummariesResponseSchema = pageSchema(
  egressAccessSummarySchema,
);

export type SessionEgressAccess = z.infer<typeof sessionEgressAccessSchema>;
export type EgressAccessSummary = z.infer<typeof egressAccessSummarySchema>;
export type ListEgressAccessesQuery = z.infer<
  typeof listEgressAccessesQuerySchema
>;
export type ListSessionEgressAccessesResponse = z.infer<
  typeof listSessionEgressAccessesResponseSchema
>;
export type ListEgressAccessSummariesResponse = z.infer<
  typeof listEgressAccessSummariesResponseSchema
>;
