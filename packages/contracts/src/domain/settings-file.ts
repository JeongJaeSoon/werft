import { z } from "zod";
import { ENV_VARIABLE_NAME_PATTERN } from "../agents/env-variables.ts";
import { egressEntryMethodSchema } from "../api/egress-destinations.ts";
import {
  isStorableIdentifier,
  WORKSPACE_MCP_URL_MAX,
  workspaceMcpAuthKindSchema,
  workspaceMcpConnectionLayerSchema,
} from "../api/workspace-mcp.ts";
import { toolPermissionSchema } from "./tool-permission.ts";

// What a settings file of version 2 holds beside model connections and
// repositories. No shape here has a field a secret value fits in.

const eachOnce = <T>(items: readonly T[]) =>
  new Set(items).size === items.length;
const port = z.number().int().min(1).max(65_535);

/** A workspace MCP server, by its name. Its sign-ins and tool list stay. */
export const mcpServerFileSchema = z
  .strictObject({
    url: z
      .string()
      .min(1)
      .max(WORKSPACE_MCP_URL_MAX)
      .refine(isStorableIdentifier),
    auth_kind: workspaceMcpAuthKindSchema,
    /** Every way to sign in it takes; none for `none`. */
    accepted_auth_kinds: z
      .array(z.enum(["oauth", "bearer"]))
      .refine(eachOnce)
      .default([]),
    connection_layers: z
      .array(workspaceMcpConnectionLayerSchema)
      .min(1)
      .refine(eachOnce)
      .default(["workspace", "agent", "user"]),
    /**
     * `read_only` keeps a Google Drive server's tools blocked that have no
     * word in `tools`. `allow_all`, as older files have it, opens nothing.
     */
    tool_default: z.enum(["allow_all", "read_only"]).optional(),
    /** Tools an owner chose for, by name; a word for one the server lacks goes later. */
    tools: z
      .record(z.string().min(1).max(128), toolPermissionSchema)
      .default({}),
    /** In older files; read and not used. */
    default_install: z.boolean().optional(),
  })
  .refine(
    ({ auth_kind, accepted_auth_kinds }) =>
      auth_kind === "none"
        ? accepted_auth_kinds.length === 0
        : accepted_auth_kinds.includes(auth_kind),
    {
      path: ["accepted_auth_kinds"],
      message: "must hold auth_kind, and be empty for none",
    },
  );
export type McpServerFile = z.infer<typeof mcpServerFileSchema>;

/** A workspace's API connection, by its name. Its keys stay. */
export const apiConnectionFileSchema = z.strictObject({
  hosts: z
    .array(
      z.strictObject({
        host: z
          .string()
          .max(253)
          .regex(/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/),
        port,
      }),
    )
    .min(1)
    .refine((hosts) => eachOnce(hosts.map((it) => `${it.host}:${it.port}`))),
  fields: z
    .array(
      z.strictObject({
        field_no: z.number().int().min(1).max(2_147_483_647),
        env_name: z.string().regex(new RegExp(ENV_VARIABLE_NAME_PATTERN)),
        placement: z.enum(["bearer", "header", "basic_password", "query"]),
        param_name: z.string().min(1).max(256).nullable(),
        fake_prefix: z
          .string()
          .regex(/^[!-~]*$/)
          .max(4082),
        fake_length: z.number().int().min(14).max(4096).nullable(),
      }),
    )
    .min(1)
    .refine((fields) => eachOnce(fields.map((it) => it.field_no)))
    .refine((fields) => eachOnce(fields.map((it) => it.env_name))),
  /** Left out: none were named, so the key also goes as the address is allowed. */
  methods: z.array(egressEntryMethodSchema).min(1).refine(eachOnce).optional(),
  path_patterns: z.array(z.string().min(1)).default([]),
});
export type ApiConnectionFile = z.infer<typeof apiConnectionFileSchema>;

/** One allowed or blocked address of the whole workspace. */
export const egressFileSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("allow"),
    host: z.string().min(1).max(255),
    port,
    methods: z.array(egressEntryMethodSchema).min(1).refine(eachOnce),
    path_patterns: z.array(z.string().min(1)).default([]),
  }),
  z.strictObject({
    kind: z.literal("block"),
    host: z.string().min(1).max(255),
    port,
  }),
]);
export type EgressFile = z.infer<typeof egressFileSchema>;
