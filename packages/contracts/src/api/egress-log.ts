import { z } from "zod";
import {
  pageSchema,
  paginationQuerySchema,
  sessionIdSchema,
  timestampSchema,
  turnIdSchema,
} from "../shared/ids.ts";
import { EGRESS_ACCESS_ROUTES } from "./egress-accesses.ts";
import {
  egressDenialHintSchema,
  egressDenialMethodSchema,
  egressDenialReasonSchema,
} from "./egress-denials.ts";

// The addresses agents' sessions reached and were refused, in one list: a line
// per agent, address and way out, with UTC dates. The counts are of every
// session but turns, which with sessions and their times are only of those the
// reader may view.

export const EGRESS_LOG_RESULTS = ["reached", "denied"] as const;

/**
 * How a reached address went out: as a session's reached addresses have it,
 * and `public_web_read` for what no allowed address listed and public web
 * read opened.
 */
export const EGRESS_LOG_ROUTES = [
  ...EGRESS_ACCESS_ROUTES,
  "public_web_read",
] as const;
export const egressLogRouteSchema = z.enum(EGRESS_LOG_ROUTES);
export type EgressLogRoute = z.infer<typeof egressLogRouteSchema>;

/** The most sessions a line names. */
export const EGRESS_LOG_SESSIONS_MAX = 3;

const egressLogSessionSchema = z.object({
  id: sessionIdSchema,
  title: z.string().nullable(),
  /** When this session last reached the address, or was last refused it. */
  last_at: timestampSchema,
});

const lineSchema = z.object({
  /** Null for sessions that ran without an agent. */
  agent_id: z.uuid().nullable(),
  /** Null without an agent, and once it is deleted. */
  agent_name: z.string().nullable(),
  host: z.string().min(1).max(253),
  port: z.number().int().min(1).max(65535),
  /** UTC dates, of the refusals and accesses the query covers. */
  first_on: z.iso.date(),
  last_on: z.iso.date(),
  /**
   * The turns it was reached or refused in, of the sessions the reader may
   * view. Left out, with `sessions`, when they may view none.
   */
  turns: z.number().int().nonnegative().optional(),
  /** The latest sessions the reader may view, the latest first. */
  sessions: z
    .array(egressLogSessionSchema)
    .min(1)
    .max(EGRESS_LOG_SESSIONS_MAX)
    .optional(),
});

export const egressLogReachedSchema = lineSchema.extend({
  result: z.literal("reached"),
  route: egressLogRouteSchema,
  /** The repository's catalog id, or the registry's name; null otherwise. */
  route_ref: z.string().min(1).nullable(),
  network: z.enum(["public", "private"]),
  /** The allowed wildcards (`*.example.com`) that opened it, by name. */
  allowed_by: z.array(z.string().min(1)),
  /** Null, with the bytes, when some or all of it was not counted. */
  requests: z.number().int().min(1).nullable(),
  bytes_sent: z.number().int().nonnegative().nullable(),
  bytes_received: z.number().int().nonnegative().nullable(),
  /**
   * What was counted, where some of it was not: the three above are null then.
   * Left out when all of it was counted, and when none was.
   */
  at_least: z
    .object({
      requests: z.number().int().min(1),
      bytes_sent: z.number().int().nonnegative(),
      bytes_received: z.number().int().nonnegative(),
    })
    .optional(),
});

export const egressLogDeniedSchema = lineSchema.extend({
  result: z.literal("denied"),
  reasons: z.array(egressDenialReasonSchema),
  /** Why the latest was refused; null for one this API does not know. */
  last_reason: egressDenialReasonSchema.nullable(),
  methods: z.array(egressDenialMethodSchema),
  hints: z.array(egressDenialHintSchema),
  /** A block holds the address off now, over every allow. */
  blocked: z.boolean(),
  /** The address has been allowed since it was last refused. */
  allowed: z.boolean(),
  /**
   * For `key_rules`: where the secrets are kept whose own limits hold the
   * address off. Empty for any other reason, and once none does.
   */
  secret_levels: z.array(z.enum(["workspace", "agent"])),
  /**
   * The agent's latest request to allow the address; null for none, and for
   * one that was allowed before the address was refused again.
   */
  request: z
    .object({
      id: z.uuid(),
      state: z.enum(["open", "allowed", "returned", "cancelled"]),
      /** Why it was returned; null otherwise. */
      reason: z.string().nullable(),
    })
    .nullable(),
  /**
   * Why allowing the address opens nothing: `packages_route` for a public
   * package registry's, which only the agent's public registry switch opens;
   * `credential_route` for one Werft calls with a key of its own. Null when
   * allowing opens it, or something else holds it off.
   */
  notice: z.enum(["packages_route", "credential_route"]).nullable(),
  /**
   * What the reader may do now that would open the address: `allow` it, or
   * `request` that an owner does. Null when neither would, neither is theirs
   * to do, or the line's agent is archived or deleted.
   */
  action: z.enum(["allow", "request"]).nullable(),
});

/**
 * An address an ended turn of a session was refused, as it stands now. Its
 * `action` is `request` beside an open request too, for a reader who is not
 * among those who asked: asking adds them to it.
 */
export const sessionRefusedAddressSchema = egressLogDeniedSchema
  .omit({
    result: true,
    agent_name: true,
    first_on: true,
    last_on: true,
    turns: true,
    sessions: true,
  })
  .extend({ turn_id: turnIdSchema });
export type SessionRefusedAddress = z.infer<typeof sessionRefusedAddressSchema>;

export const listSessionRefusedAddressesResponseSchema = z.object({
  items: z.array(sessionRefusedAddressSchema),
  /**
   * The reader may ask for any address the session's agent was refused, not
   * only for one an item says so of: they manage the agent or the workspace.
   */
  may_request_any: z.boolean(),
});
export type ListSessionRefusedAddressesResponse = z.infer<
  typeof listSessionRefusedAddressesResponseSchema
>;

export const egressLogLineSchema = z.discriminatedUnion("result", [
  egressLogReachedSchema,
  egressLogDeniedSchema,
]);

export const listAgentEgressLogQuerySchema = paginationQuerySchema.extend({
  result: z.enum(EGRESS_LOG_RESULTS).optional(),
  from: z.iso.date().optional().meta({
    description:
      "Only what was reached or refused on this UTC date or later. A turn that went on past midnight counts whole, so its line can begin on the day before.",
  }),
  q: z.string().trim().min(1).max(260).optional().meta({
    description:
      "Only addresses, written `host:port`, that contain this text, in any case.",
  }),
});
export const listWorkspaceEgressLogQuerySchema =
  listAgentEgressLogQuerySchema.extend({ agent_id: z.uuid().optional() });

export const listEgressLogResponseSchema = pageSchema(egressLogLineSchema);

export type EgressLogReached = z.infer<typeof egressLogReachedSchema>;
export type EgressLogDenied = z.infer<typeof egressLogDeniedSchema>;
export type EgressLogLine = z.infer<typeof egressLogLineSchema>;
export type ListAgentEgressLogQuery = z.infer<
  typeof listAgentEgressLogQuerySchema
>;
export type ListWorkspaceEgressLogQuery = z.infer<
  typeof listWorkspaceEgressLogQuerySchema
>;
export type ListEgressLogResponse = z.infer<typeof listEgressLogResponseSchema>;
