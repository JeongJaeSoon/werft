import { z } from "zod";
import { secretValueSchema } from "../access-control/slack-secrets.ts";
import { ENV_VARIABLE_NAME_PATTERN } from "../agents/env-variables.ts";
import {
  keptAddress,
  photoUrlSchema,
  readAddress,
  timestampSchema,
} from "../shared/index.ts";
import { EXPECTED, NAMES_ONE, namesOne } from "../shared/setting-change.ts";
import { egressEntryMethodsSchema } from "./egress-destinations.ts";
import { isStorableIdentifier } from "./workspace-mcp.ts";

const UNUSABLE_HEADERS =
  /^(?:accept-encoding|connection|content-length|host|keep-alive|te|trailer|transfer-encoding|upgrade|proxy-.*)$/;
const fieldNo = z.number().int().min(1).max(2_147_483_647);
// A field is one credential value the connection sends. The agent only sees a
// stand-in, named by env_name and shaped by fake_prefix and fake_length.
const fieldShape = {
  field_no: fieldNo,
  env_name: z.string().regex(new RegExp(ENV_VARIABLE_NAME_PATTERN)),
  fake_prefix: z
    .string()
    .regex(/^[!-~]*$/)
    .max(4082)
    .optional(),
  fake_length: z.number().int().min(14).max(4096).nullable().optional(),
  /** Every field's or none's: the key, saved with the connection or not at all. */
  value: secretValueSchema.optional(),
};

export const apiConnectionHeaderSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]*$/)
  // The proxy writes or strips these itself: no key travels in one.
  .refine((name) => !UNUSABLE_HEADERS.test(name));

const fieldSchema = z.discriminatedUnion("placement", [
  z.strictObject({ ...fieldShape, placement: z.literal("bearer") }),
  /**
   * The password of Basic credentials, whose user name the session picks. A
   * `fake_prefix` with a colon makes the variable a whole `user:password`.
   */
  z.strictObject({ ...fieldShape, placement: z.literal("basic_password") }),
  z.strictObject({
    ...fieldShape,
    placement: z.literal("header"),
    param_name: apiConnectionHeaderSchema,
  }),
]);

export const createApiConnectionRequestSchema = z.strictObject({
  name: z.string().trim().min(1).max(64).refine(isStorableIdentifier),
  hosts: z
    .array(
      z
        .strictObject({
          host: z.string().min(1).max(8192).meta({
            description:
              "A full host name. Of an address given whole, only its host and port are kept.",
          }),
          port: z.number().int().min(1).max(65535).optional(),
        })
        .transform(({ host, port }, context) => {
          const kept = readAddress(keptAddress(host));
          if (
            kept === null ||
            (kept.port !== undefined &&
              port !== undefined &&
              kept.port !== port)
          ) {
            // What was given may hold a secret, so the refusal never repeats it.
            context.addIssue({
              code: "custom",
              path: ["host"],
              message: "Give a full host name, such as api.example.com",
            });
            return z.NEVER;
          }
          const at = port ?? kept.port;
          return at === undefined
            ? { host: kept.host }
            : { host: kept.host, port: at };
        }),
    )
    .min(1),
  fields: z.array(fieldSchema).min(1),
  /**
   * The requests the key goes with. Left out or null: those that read (GET,
   * HEAD, OPTIONS) and, unless `path_patterns` are given, every request opened
   * at the same `host:port` by an allowed address or, for an agent's
   * connection, by the workspace's it replaces. Named: these and no others;
   * all seven are kept as null.
   */
  methods: egressEntryMethodsSchema.optional(),
  /**
   * Regular expressions a request's path must match one of; none: every
   * path. Given, the key goes with no other path, whatever is allowed.
   */
  path_patterns: z.array(z.string().min(1)).optional(),
});
export type CreateApiConnectionRequest = z.infer<
  typeof createApiConnectionRequestSchema
>;

/** Each as for a new connection; one left out stays as it is saved. */
export const updateApiConnectionRequestSchema = z
  .strictObject({
    methods: egressEntryMethodsSchema.optional(),
    path_patterns: createApiConnectionRequestSchema.shape.path_patterns,
    expected_rules: z
      .strictObject({
        methods: egressEntryMethodsSchema,
        path_patterns: z.array(z.string()),
        follows_allowed: z.boolean(),
      })
      .optional()
      .meta({
        description: `Which requests the key goes with, all three as the list gives them. ${EXPECTED}`,
      }),
  })
  .refine(namesOne, NAMES_ONE);
export type UpdateApiConnectionRequest = z.infer<
  typeof updateApiConnectionRequestSchema
>;

export const apiConnectionParamsSchema = z.strictObject({ id: z.uuid() });
export const agentApiConnectionParamsSchema = z.strictObject({
  id: z.uuid(),
  connection_id: z.uuid(),
});

export const createApiConnectionResponseSchema = z.strictObject({
  id: z.uuid(),
});

export const updateApiConnectionResponseSchema =
  createApiConnectionResponseSchema;

export const deleteApiConnectionResponseSchema =
  createApiConnectionResponseSchema;

export const putApiConnectionKeyRequestSchema = z.strictObject({
  fields: z
    .array(z.strictObject({ field_no: fieldNo, value: secretValueSchema }))
    .min(1),
});
export type PutApiConnectionKeyRequest = z.infer<
  typeof putApiConnectionKeyRequestSchema
>;

export const putApiConnectionKeyResponseSchema = z.strictObject({
  version: z.number().int().positive(),
});
export type PutApiConnectionKeyResponse = z.infer<
  typeof putApiConnectionKeyResponseSchema
>;

const addressShape = { host: z.string(), port: z.number().int().positive() };
const listedAddressShape = {
  ...addressShape,
  /**
   * Whether requests go to the address now and none will once this connection
   * is deleted: those of the agent the list is for, or of every agent there
   * is. With no agent yet, those of one made later.
   */
  closes_on_delete: z.boolean(),
  /**
   * Set when no key of this connection is ever attached at the address, since
   * Werft attaches credentials of its own there. Allowing the address changes
   * nothing.
   */
  unused: z.boolean().optional(),
};

const namedAgentShape = { agent_id: z.uuid(), name: z.string() };

// What a list shows of a connection: never a key or any part of one.
const connectionSummaryShape = {
  id: z.uuid(),
  name: z.string(),
  hosts: z.array(z.strictObject(listedAddressShape)),
  fields: z.array(
    z.strictObject({
      /** What a key is saved under. */
      field_no: fieldNo,
      env_name: z.string(),
      /**
       * False: the name is one a tool reads its own settings from, blocked
       * since it was registered, so no session is given a value under it.
       */
      env_name_usable: z.boolean(),
      placement: z.enum(["bearer", "header", "basic_password", "query"]),
      param_name: z.string().nullable(),
    }),
  ),
  /** False: the addresses must be allowed apart before the key goes there. */
  opens_hosts: z.boolean(),
  /** The methods the key goes with, null for every one. */
  methods: egressEntryMethodsSchema,
  /** Regular expressions a request's path must match one of; none: every path. */
  path_patterns: z.array(z.string()),
  /**
   * True: no methods were named, so the key also goes with the other requests
   * opened at its `host:port`.
   */
  follows_allowed: z.boolean(),
  /** False: no key is saved yet, so nothing is sent with it. */
  has_key: z.boolean(),
  /**
   * When the key was last saved or the requests it goes with last changed, or
   * else when it was registered, and who.
   */
  updated_at: timestampSchema,
  updated_by: z.uuid().nullable(),
  /** Null once that account is gone. */
  updated_by_name: z.string().nullable(),
  updated_by_photo_url: photoUrlSchema,
  /** The UTC date a key of it last went out; for one agent, that agent's. */
  last_used_on: z.iso.date().nullable(),
};

export const listApiConnectionsResponseSchema = z.strictObject({
  connections: z.array(
    z.strictObject({
      ...connectionSummaryShape,
      hosts: z.array(
        z.strictObject({
          ...listedAddressShape,
          /**
           * Set when a delete closes the address to some agents only: those it
           * stays open to, by their own settings. Left out, with neither
           * `closes_on_delete` nor `closes_to_new_agents` true, when it closes
           * to none.
           */
          stays_open_to: z.array(z.strictObject(namedAgentShape)).optional(),
          /**
           * Set when a delete closes the address to no agent there is, as each
           * has it open by something of its own, but does to one made later,
           * which starts with GitHub on and public web read off.
           */
          closes_to_new_agents: z.boolean().optional(),
          /**
           * Set when some agents' requests to the address carry Werft's own
           * credentials and never this connection's key: those agents. For a
           * GitHub Enterprise Server's API, the ones that work with GitHub.
           * `unused` is set instead when that is every agent.
           */
          unused_for: z.array(z.strictObject(namedAgentShape)).optional(),
        }),
      ),
      /** The agents its key went out for in the last 7 days. */
      used_by: z.array(z.strictObject(namedAgentShape)),
      /** The agents that use their own connection in its place. */
      replaced_by: z.array(
        z.strictObject({
          ...namedAgentShape,
          /**
           * Where this connection alone opens requests, some or all, that
           * the agent's own key goes with now.
           */
          closes_on_delete: z.array(z.strictObject(addressShape)),
        }),
      ),
    }),
  ),
});
export type ListApiConnectionsResponse = z.infer<
  typeof listApiConnectionsResponseSchema
>;

export const listAgentApiConnectionsResponseSchema = z.strictObject({
  connections: z.array(
    z.strictObject({
      ...connectionSummaryShape,
      hosts: z.array(
        z.strictObject({
          ...listedAddressShape,
          /**
           * Whether this agent's requests with the connection's key can go to
           * the address as the settings stand now. False: no key is saved, an
           * owner of the workspace has to allow it first, a block
           * covers it, Werft's own credentials go there (`unused`), or the
           * agent's own connection replaces this one.
           */
          open: z.boolean(),
        }),
      ),
      level: z.enum(["workspace", "agent"]),
      /** A workspace connection one of the agent's replaces. */
      overridden: z.boolean(),
    }),
  ),
});
export type ListAgentApiConnectionsResponse = z.infer<
  typeof listAgentApiConnectionsResponseSchema
>;
