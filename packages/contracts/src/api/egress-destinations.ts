import { z } from "zod";
import { displayNameSchema } from "../access-control/workspaces.ts";
import { timestampSchema, userIdSchema } from "../shared/index.ts";
import { isStorableIdentifier } from "./workspace-mcp.ts";

// Allowed addresses: the host:port a workspace's agents may reach without a
// credential, for the whole workspace or one agent. Owners and admins add and
// remove them; every change leaves a receipt.

/** A type brand, not a zod one: a schema brand stays in every bundle. */
export type EgressDestinationId = string & {
  readonly __brand: "EgressDestinationId";
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseEgressDestinationId(
  value: string,
): EgressDestinationId | null {
  return UUID.test(value) ? (value.toLowerCase() as EgressDestinationId) : null;
}

export const EGRESS_DESTINATION_DEFAULT_PORT = 443;
/** The longest DNS name; an address is shorter. */
const HOST_TEXT_MAX = 255;
const portSchema = z.number().int().min(1).max(65535);

export const egressDestinationNetworkSchema = z.enum(["public", "private"]);
export type EgressDestinationNetwork = z.infer<
  typeof egressDestinationNetworkSchema
>;

export const egressDestinationSourceSchema = z.enum(["console", "env_import"]);
export type EgressDestinationSource = z.infer<
  typeof egressDestinationSourceSchema
>;

export const egressDestinationSchema = z
  .object({
    id: z.uuid(),
    /** Null: the whole workspace. Otherwise only this agent. */
    agent_id: z.uuid().nullable(),
    /** Lower case ASCII, an international name as punycode; an IPv6 address without brackets. */
    host: z.string(),
    port: portSchema,
    /** `private` only once an owner or admin acknowledged it. */
    network: egressDestinationNetworkSchema,
    /**
     * `env_import`: carried once from the installation's EGRESS_ALLOWLIST
     * (public) or EGRESS_PRIVATE_ALLOWLIST (private), which nothing reads
     * now. An api from before this field leaves it out.
     */
    source: egressDestinationSourceSchema.optional(),
    created_by: z
      .object({ user_id: userIdSchema, display_name: displayNameSchema })
      .strict()
      .nullable(),
    created_at: timestampSchema,
  })
  .strict();
export type EgressDestination = z.infer<typeof egressDestinationSchema>;

export const egressDestinationListSchema = z
  .object({ items: z.array(egressDestinationSchema) })
  .strict();
export type EgressDestinationList = z.infer<typeof egressDestinationListSchema>;

export const egressDestinationParamsSchema = z
  .object({ id: z.uuid() })
  .strict();

export const createEgressDestinationRequestSchema = z
  .object({
    /** A name or an address, exactly; no wildcard, scheme, path or port. */
    host: z.string().min(1).max(HOST_TEXT_MAX).refine(isStorableIdentifier, {
      message: "must hold no control character or lone surrogate",
    }),
    port: portSchema.optional(),
    /** Left out or null: the whole workspace. */
    agent_id: z.uuid().nullable().optional(),
    /**
     * True once the owner or admin checked that an IP address on the
     * internal network is one the agents should reach. Such an address is
     * not added without it (`private_address_unacknowledged`). It applies to
     * IP addresses alone: a name that resolves to a private address is
     * refused whatever it says (`resolves_to_private`).
     */
    acknowledge_private: z.boolean().optional(),
  })
  .strict();
export type CreateEgressDestinationRequest = z.infer<
  typeof createEgressDestinationRequestSchema
>;

export const deleteEgressDestinationResponseSchema = z
  .object({ id: z.uuid(), deleted: z.literal(true) })
  .strict();
export type DeleteEgressDestinationResponse = z.infer<
  typeof deleteEgressDestinationResponseSchema
>;
