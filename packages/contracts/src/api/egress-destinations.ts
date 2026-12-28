import { z } from "zod";
import { personSchema, timestampSchema } from "../shared/index.ts";
import { EGRESS_PRESET_IDS } from "./egress-presets.ts";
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

/** The methods an allowed address may be narrowed to, in the order kept. */
export const egressEntryMethodSchema = z.enum([
  "GET",
  "HEAD",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "OPTIONS",
]);
export type EgressEntryMethod = z.infer<typeof egressEntryMethodSchema>;

/** Left out or null: read only (GET, HEAD, OPTIONS). Never empty. */
export const egressEntryMethodsSchema = z
  .array(egressEntryMethodSchema)
  .min(1)
  .nullable();

export const egressDestinationSchema = z
  .object({
    id: z.uuid(),
    /** Null: the whole workspace. Otherwise only this agent. */
    agent_id: z.uuid().nullable(),
    /**
     * Lower case ASCII, an international name as punycode; an IPv6 address
     * without brackets. `*.` first: every name under the rest, not the rest.
     */
    host: z.string(),
    port: portSchema,
    /**
     * `block`: an admin shuts the address to sessions' own connections, over
     * every allow and public web read. Credential routes are not read
     * against it. Absent for an allow.
     */
    kind: z.literal("block").optional(),
    /** `private` only once an owner or admin acknowledged it; null for a block. */
    network: egressDestinationNetworkSchema.nullable(),
    /**
     * `env_import`: carried once by an earlier release from the
     * installation's old forward allow lists, which nothing reads now. An api
     * from before this field leaves it out.
     */
    source: egressDestinationSourceSchema.optional(),
    /**
     * The methods the address is allowed for, null for every one. An address
     * narrowed to methods or paths has its HTTPS read by the egress proxy,
     * request by request. An api from before these two fields leaves them
     * out, and lists no narrowed address.
     */
    methods: egressEntryMethodsSchema.optional(),
    /** Regular expressions a request's path must match one of; none: every path. */
    path_patterns: z.array(z.string()).optional(),
    /**
     * `credential_route`: a credential is carried to this address for the
     * workspace, and requests Werft carries it on keep going through that
     * route. `packages_route`: a public package registry, which this address
     * neither opens nor shuts; an agent fetches packages while its public
     * registries setting is on. Absent otherwise.
     */
    notice: z.enum(["credential_route", "packages_route"]).optional(),
    /**
     * A model connection's endpoint no other route holds: the session's code
     * may also call it itself, without the installation's key, and those
     * calls are not counted in its usage or cost. Absent otherwise.
     */
    direct_calls: z.literal(true).optional(),
    created_by: personSchema.nullable(),
    created_at: timestampSchema,
    /**
     * The UTC date the agent last reached this row's address, null when no
     * use is recorded. The address's, not the row's: a use counts for every
     * row the name falls under, exact or wildcard, as which of them let a
     * request out is not recorded. On an agent's list only; absent on a
     * block, on the workspace's list and from an api from before this field.
     */
    last_used_on: z.iso.date().nullable().optional(),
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
    /**
     * A name or an address, exactly, or `*.` and a name of two labels or more
     * (`*.example.com`): every name under it, at any depth, and not the name
     * itself. No other wildcard, no scheme, path or port.
     */
    host: z.string().min(1).max(HOST_TEXT_MAX).refine(isStorableIdentifier, {
      message: "must hold no control character or lone surrogate",
    }),
    port: portSchema.optional(),
    /**
     * Left out: an allow. A block names a whole host:port: `methods`,
     * `path_patterns` and `preset` with it are 400 `block_narrowed`.
     */
    kind: z.enum(["allow", "block"]).optional(),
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
    /**
     * Left out or null: read only (GET, HEAD, OPTIONS); all seven: every
     * method, kept as null. A method named twice is kept once.
     * With `path_patterns` or these, the address is its own row beside any
     * other row of the same host:port, and a request passes when one row
     * allows it.
     */
    methods: egressEntryMethodsSchema.optional(),
    /**
     * Regular expressions of the narrow kind the proxy runs in one pass
     * (no lookaround, backreference or lazy quantifier), matched anywhere in
     * the path, so anchor with `^`. One that cannot be kept is 400
     * `path_pattern_invalid`; more than 2,000 bytes together, each pattern
     * counted as its UTF-8 bytes and 4 more, is 400 `path_patterns_too_long`.
     */
    path_patterns: z.array(z.string().min(1)).optional(),
    /**
     * The address set the row was brought in from, written on the receipt
     * only: the saved row is a console row like any other.
     */
    preset: z.enum(EGRESS_PRESET_IDS).optional(),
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
