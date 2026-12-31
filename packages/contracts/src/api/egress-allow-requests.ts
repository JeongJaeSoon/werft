import { z } from "zod";
import {
  opaqueCursorSchema,
  paginationQuerySchema,
  personSchema,
  timestampSchema,
} from "../shared/index.ts";
import { egressDenialMethodSchema } from "./egress-denials.ts";
import { egressEntryMethodsSchema } from "./egress-destinations.ts";
import { isStorableIdentifier } from "./workspace-mcp.ts";

// Requests to allow an address an agent was refused. An agent's managers ask
// from the console; the same host:port asked again, by any agent, joins the
// open request. Owners allow it (for the whole workspace or the
// agents that asked) or return it with a reason.

const portSchema = z.number().int().min(1).max(65535);
/** One line of words, as a note or a reason is shown. */
const lineSchema = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .refine(isStorableIdentifier, {
    message: "must hold no control character or lone surrogate",
  });

/** `cancelled`: the agent that asked went to another managing team. */
export const egressAllowRequestStateSchema = z.enum([
  "open",
  "allowed",
  "returned",
  "cancelled",
]);
export type EgressAllowRequestState = z.infer<
  typeof egressAllowRequestStateSchema
>;

export const egressAllowRequestScopeSchema = z.enum(["workspace", "agent"]);
export type EgressAllowRequestScope = z.infer<
  typeof egressAllowRequestScopeSchema
>;

/** One agent's ask, with the refusals it was asked on. */
export const egressAllowRequestAgentSchema = z
  .object({
    agent_id: z.uuid(),
    /** Null once the account is gone. */
    requested_by: personSchema.nullable(),
    note: z.string().nullable(),
    /**
     * UTC dates, or in the workspace's list those of the zone the reader names
     * (`TIME_ZONE_HEADER`), from the agent's refused destination when it asked. An
     * agent's manager reads, as of the methods below, only those since its
     * present managing team came to it, left out when none is kept.
     */
    first_denied_on: z.iso.date().optional(),
    last_denied_on: z.iso.date().optional(),
    /**
     * The recorded turns the agent was refused this host:port in when it
     * asked: not connection attempts. The same attempt refused it again
     * within 5 seconds of the proxy's earlier answer is not reported again,
     * so it can be below the turns that were refused. Only of the sessions
     * the reader may view, and left out when none of them is still kept or
     * theirs to view.
     */
    recorded_denied_turns: z.number().int().min(1).optional(),
    /**
     * The methods those refusals were refused for, each once, by name. Left
     * out when none was read, and on an ask from before it was kept.
     */
    denied_methods: z.array(egressDenialMethodSchema).optional(),
    requested_at: timestampSchema,
  })
  .strict();
export type EgressAllowRequestAgent = z.infer<
  typeof egressAllowRequestAgentSchema
>;

export const egressAllowRequestSchema = z
  .object({
    id: z.uuid(),
    host: z.string(),
    port: portSchema,
    state: egressAllowRequestStateSchema,
    /** The agents that asked, the first first. */
    agents: z.array(egressAllowRequestAgentSchema),
    created_at: timestampSchema,
    /** Who allowed, returned or cancelled it, and when; null while open. */
    decided_by: personSchema.nullable(),
    decided_at: timestampSchema.nullable(),
    /** Where an allowed request's addresses went; null otherwise. */
    scope: egressAllowRequestScopeSchema.nullable(),
    /** Why it was returned; null otherwise. */
    reason: z.string().nullable(),
    /** The latest earlier request for this host:port that was returned. */
    last_returned: z
      .object({
        id: z.uuid(),
        reason: z.string().nullable(),
        decided_at: timestampSchema,
      })
      .strict()
      .nullable(),
  })
  .strict();
export type EgressAllowRequest = z.infer<typeof egressAllowRequestSchema>;

export const egressAllowRequestParamsSchema = z
  .object({ id: z.uuid() })
  .strict();

export const createEgressAllowRequestSchema = z
  .object({
    host: z.string().min(1).max(255).refine(isStorableIdentifier, {
      message: "must hold no control character or lone surrogate",
    }),
    port: portSchema,
    note: lineSchema.optional(),
  })
  .strict();
export type CreateEgressAllowRequest = z.infer<
  typeof createEgressAllowRequestSchema
>;

export const createEgressAllowRequestResponseSchema = z
  .object({
    /**
     * `created`: a new request. `joined`: the agent was added to the open
     * request for that host:port. `already_requested`: the agent had asked
     * already; the caller is told the answer too.
     */
    outcome: z.enum(["created", "joined", "already_requested"]),
    request: egressAllowRequestSchema,
  })
  .strict();
export type CreateEgressAllowRequestResponse = z.infer<
  typeof createEgressAllowRequestResponseSchema
>;

export const decideEgressAllowRequestSchema = z.discriminatedUnion("decision", [
  z
    .object({
      decision: z.literal("allow"),
      /** `agent`: one allowed address for each agent that asked. */
      scope: egressAllowRequestScopeSchema,
      acknowledge_private: z.boolean().optional(),
      /** Left out or null: read only (GET, HEAD, OPTIONS). All seven: every method. */
      methods: egressEntryMethodsSchema.optional(),
    })
    .strict(),
  z.object({ decision: z.literal("return"), reason: lineSchema }).strict(),
]);
export type DecideEgressAllowRequest = z.infer<
  typeof decideEgressAllowRequestSchema
>;

export const returnOpenEgressAllowRequestsSchema = z
  .object({ reason: lineSchema })
  .strict();
export type ReturnOpenEgressAllowRequests = z.infer<
  typeof returnOpenEgressAllowRequestsSchema
>;

export const returnOpenEgressAllowRequestsResponseSchema = z
  .object({ returned: z.number().int().min(0) })
  .strict();
export type ReturnOpenEgressAllowRequestsResponse = z.infer<
  typeof returnOpenEgressAllowRequestsResponseSchema
>;

export const listEgressAllowRequestsQuerySchema = paginationQuerySchema.extend({
  state: z.enum(["open", "closed"]).default("open"),
});
export type ListEgressAllowRequestsQuery = z.infer<
  typeof listEgressAllowRequestsQuerySchema
>;

export const listEgressAllowRequestsResponseSchema = z
  .object({
    items: z.array(egressAllowRequestSchema),
    next_cursor: opaqueCursorSchema.nullable(),
    /** The workspace's open requests, whatever the page or `state`. */
    open_count: z.number().int().min(0),
  })
  .strict();
export type ListEgressAllowRequestsResponse = z.infer<
  typeof listEgressAllowRequestsResponseSchema
>;

export const listAgentEgressAllowRequestsQuerySchema = paginationQuerySchema;
export type ListAgentEgressAllowRequestsQuery = z.infer<
  typeof listAgentEgressAllowRequestsQuerySchema
>;

export const listAgentEgressAllowRequestsResponseSchema = z
  .object({
    items: z.array(egressAllowRequestSchema),
    next_cursor: opaqueCursorSchema.nullable(),
  })
  .strict();
export type ListAgentEgressAllowRequestsResponse = z.infer<
  typeof listAgentEgressAllowRequestsResponseSchema
>;
