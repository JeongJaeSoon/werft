import { z } from "zod";
import { mcpServerIdSchema } from "../agents/agents.ts";
import {
  MCP_RESERVED_SERVER_NAMES,
  WERFT_MCP_SERVER,
} from "../agents/builtin-mcp.ts";
import { workspaceMcpLeftOutReasonSchema } from "../agents/session-extensions.ts";
import { usingAgentSchema } from "../agents/using-agent.ts";
import {
  mcpConnectionAccountSchema,
  mcpServerIconSchema,
  mcpToolChangesSchema,
  mcpToolOffReasonSchema,
  mcpToolsUnreadSchema,
} from "../extensions/index.ts";
import {
  personSchema,
  receiptIdSchema,
  timestampSchema,
} from "../shared/index.ts";
import { LIST_OR_CHANGE, listOrChange } from "../shared/setting-change.ts";

// Remote MCP servers a workspace registers and authenticates once; every
// agent that turns one on calls it with that one credential. No value of a credential is ever in a response.

export const WORKSPACE_MCP_TOOL_DESCRIPTION_MAX = 1024;
/** How much of a server-sent tool name or hint value a list-failure note keeps. */
export const WORKSPACE_MCP_UNLISTABLE_TEXT_MAX = 200;

/**
 * The tool annotations an MCP client requires to be booleans when present
 * (the SDK's ToolAnnotationsSchema): one that is not fails the client's whole
 * tools/list, so a session gets none of that server's tools.
 */
export const MCP_TOOL_HINTS = [
  "readOnlyHint",
  "destructiveHint",
  "idempotentHint",
  "openWorldHint",
] as const;
export type McpToolHint = (typeof MCP_TOOL_HINTS)[number];

/** What a note names: one of the hints, or `annotations` itself when it is not an object. */
export const WORKSPACE_MCP_UNLISTABLE_HINTS = [
  ...MCP_TOOL_HINTS,
  "annotations",
] as const;
export type WorkspaceMcpUnlistableHint =
  (typeof WORKSPACE_MCP_UNLISTABLE_HINTS)[number];

/**
 * What a listed tool has that fails an MCP client's list, its value as whole
 * JSON: `annotations` that is present and not an object, else the first hint
 * that is not a boolean.
 */
export function unlistableToolHint(
  tool: unknown,
): { hint: WorkspaceMcpUnlistableHint; value: string } | null {
  if (typeof tool !== "object" || tool === null) return null;
  const annotations: unknown = (tool as { annotations?: unknown }).annotations;
  if (annotations === undefined) return null;
  if (
    typeof annotations !== "object" ||
    annotations === null ||
    Array.isArray(annotations)
  ) {
    return { hint: "annotations", value: String(JSON.stringify(annotations)) };
  }
  for (const hint of MCP_TOOL_HINTS) {
    const value: unknown = (annotations as Record<string, unknown>)[hint];
    if (value === undefined || typeof value === "boolean") continue;
    return { hint, value: String(JSON.stringify(value)) };
  }
  return null;
}
/** An OAuth access token is often a JWT, longer than other stored secrets. */
export const WORKSPACE_MCP_SECRET_MAX_LENGTH = 16 * 1024;
export const WORKSPACE_MCP_URL_MAX = 2048;
export const WORKSPACE_MCP_SCOPE_MAX = 1024;
export const WORKSPACE_MCP_OAUTH_FLOW_TTL_SECONDS = 600;
/**
 * Names a new workspace server may not take. `memory` and the built-in
 * `werft` are refused at registration only, so a server that already holds
 * one keeps its row; a session leaves a workspace server named `werft` out,
 * since that name is the built-in server's there.
 */
export const WORKSPACE_MCP_RESERVED_NAMES = [
  ...MCP_RESERVED_SERVER_NAMES,
  "memory",
  WERFT_MCP_SERVER,
] as const;

export const workspaceMcpServerIdSchema = z.uuid();
export const workspaceMcpAuthKindSchema = z.enum(["oauth", "bearer", "none"]);
/**
 * A server's kind as a response reports it. A later release may store a kind
 * this one does not know: the server still lists, its kind as stored, and
 * this release offers no credential change for it.
 */
export const workspaceMcpServerAuthKindSchema = z.union([
  workspaceMcpAuthKindSchema,
  z.string().min(1),
]);
/** How one connection signs in: a static token or an OAuth sign-in. */
export const workspaceMcpConnectionAuthKindSchema = z.enum(["oauth", "bearer"]);
export type WorkspaceMcpConnectionAuthKind = z.infer<
  typeof workspaceMcpConnectionAuthKindSchema
>;
/** Whose connections a server takes: the workspace's, an agent's, a person's own. */
export const WORKSPACE_MCP_CONNECTION_LAYERS = [
  "workspace",
  "agent",
  "user",
] as const;
export const workspaceMcpConnectionLayerSchema = z.enum(
  WORKSPACE_MCP_CONNECTION_LAYERS,
);
export type WorkspaceMcpConnectionLayer = z.infer<
  typeof workspaceMcpConnectionLayerSchema
>;
const connectionLayersSchema = z
  .array(workspaceMcpConnectionLayerSchema)
  .min(1)
  .refine((layers) => new Set(layers).size === layers.length, {
    message: "must name each layer once",
  });
/** The kinds a server takes connections with: one or both, each named once. */
const acceptedAuthKindsSchema = z
  .array(workspaceMcpConnectionAuthKindSchema)
  .min(1)
  .refine((kinds) => new Set(kinds).size === kinds.length, {
    message: "must name each kind once",
  });
export const workspaceMcpConnectionStateSchema = z.enum([
  "none",
  "active",
  "needs_reauth",
]);
/** Why a connection needs a new sign-in. */
export const workspaceMcpReauthReasonSchema = z.enum([
  "invalid_grant",
  "invalid_client",
  "scope_widened",
  "expired",
]);

const workspaceMcpSecretSchema = z
  .string()
  .min(8)
  .max(WORKSPACE_MCP_SECRET_MAX_LENGTH)
  .regex(/^[\x21-\x7e]+$/, "must be printable ASCII without spaces");

/**
 * Whether PostgreSQL can keep `text` whole, in a text column or a JSON
 * string: it refuses NUL (a control character) and a surrogate that stands
 * alone. Names, URLs, scopes and the like are refused, never rewritten.
 */
export function isStorableIdentifier(text: string): boolean {
  return !/[\p{Cc}\p{Cs}]/u.test(text);
}

const workspaceMcpUrlSchema = z
  .string()
  .min(1)
  .max(WORKSPACE_MCP_URL_MAX)
  .refine(isStorableIdentifier, {
    message: "must hold no control character or lone surrogate",
  });

const scopeSchema = z
  .string()
  .max(WORKSPACE_MCP_SCOPE_MAX)
  .regex(/^[\x21\x23-\x5b\x5d-\x7e]+( [\x21\x23-\x5b\x5d-\x7e]+)*$/, {
    message: "must be space-separated scope tokens",
  });

/**
 * What a server lets through of a tool no owner chose for: `read_only` lets
 * only the tools the server marks `readOnlyHint: true`, `allow_all` every
 * one. A server registered from this release starts `read_only`; one
 * registered before keeps `allow_all`.
 */
export const workspaceMcpToolDefaultSchema = z.enum(["allow_all", "read_only"]);
export type WorkspaceMcpToolDefault = z.infer<
  typeof workspaceMcpToolDefaultSchema
>;
export const workspaceMcpToolChoiceSchema = z.enum(["allow", "block"]);

const toolNameSchema = z.string().min(1).max(128);

/** An owner's word by tool name; a tool left out follows `tool_default`. */
const toolChoicesSchema = z.record(
  toolNameSchema,
  workspaceMcpToolChoiceSchema,
);

/** What a connection's answers say of its server's changed tools. */
const toolChangeFields = {
  /** Absent when the lists are the same, and from a release before it. */
  tools_unread: mcpToolsUnreadSchema.optional(),
  /** Only in the answer to reading the tools again. */
  tool_changes: mcpToolChangesSchema.optional(),
};

export const workspaceMcpToolSchema = z
  .object({
    name: z.string().min(1),
    description: z.string().max(WORKSPACE_MCP_TOOL_DESCRIPTION_MAX).nullable(),
    /** The server marked it `readOnlyHint: true` when the list was last read. */
    read_only: z.boolean(),
    /** An owner's word for it; null follows the server's `tool_default`. */
    choice: workspaceMcpToolChoiceSchema.nullable(),
    /** Agents may call it, unless an agent manager blocks it for one. */
    allowed: z.boolean(),
    /**
     * Neither the workspace's account nor an agent's own is connected and
     * listed it now: no agent can call it with either, whatever `allowed`
     * says. Absent while one is, and from a release before it.
     */
    unavailable: z.literal(true).optional(),
    /** Set while it waits for an owner's word, which its `choice` then is. */
    off: mcpToolOffReasonSchema.optional(),
    /**
     * The server lists it to agents' own accounts and not to the workspace's:
     * sent to whoever manages the workspace alone.
     */
    agent_account_only: z.literal(true).optional(),
  })
  .strict();

/**
 * A tool whose hint is not a boolean, or whose annotations are not an object,
 * so sessions cannot read the server's tool list at all; the name and value
 * are the server's, cut short.
 */
export const workspaceMcpUnlistableSchema = z
  .object({
    tool: z.string().max(WORKSPACE_MCP_UNLISTABLE_TEXT_MAX),
    hint: z.enum(WORKSPACE_MCP_UNLISTABLE_HINTS),
    /** The value as JSON. */
    value: z.string().max(WORKSPACE_MCP_UNLISTABLE_TEXT_MAX),
  })
  .strict();
export type WorkspaceMcpUnlistable = z.infer<
  typeof workspaceMcpUnlistableSchema
>;

export const workspaceMcpServerSchema = z
  .object({
    id: workspaceMcpServerIdSchema,
    name: mcpServerIdSchema,
    url: z.string(),
    icon: mcpServerIconSchema.optional(),
    /** How the workspace's own connection signs in. */
    auth_kind: workspaceMcpServerAuthKindSchema,
    /**
     * The kinds a connection to it may sign in with, the workspace's
     * `auth_kind` among them; empty for a server that takes no credential.
     * Each connection (the workspace's, an agent's, a person's own) picks one
     * of them. Absent from a release before it: then `auth_kind` alone.
     */
    accepted_auth_kinds: z.array(workspaceMcpServerAuthKindSchema).optional(),
    /**
     * Whose connections it takes. A layer turned off has none, and none can
     * be made. Absent from a release before it: then all three.
     */
    connection_layers: z.array(workspaceMcpConnectionLayerSchema).optional(),
    /**
     * Where the authorization server sends the browser back; null unless the
     * server takes OAuth.
     */
    redirect_uri: z.string().nullable(),
    oauth: z
      .object({
        issuer: z.string(),
        scope: z.string().nullable(),
        client_registration: z.enum(["dcr", "manual"]).nullable(),
        client_id: z.string().nullable(),
        has_client_secret: z.boolean(),
        /** The authorization server takes dynamic client registration. */
        dcr_supported: z.boolean(),
      })
      .strict()
      .nullable(),
    bearer: z.object({ last4: z.string().nullable() }).strict().nullable(),
    connection: z
      .object({
        state: workspaceMcpConnectionStateSchema,
        reauth_reason: workspaceMcpReauthReasonSchema.nullable(),
        /**
         * The console user who connected it. Agents' calls run as the
         * external account that person signed in with (or the token they
         * put in), and are recorded under it.
         */
        connected_by: personSchema.nullable(),
        connected_at: timestampSchema.nullable(),
        granted_scope: z.string().nullable(),
        access_expires_at: timestampSchema.nullable(),
        account: mcpConnectionAccountSchema.optional(),
      })
      .strict(),
    tool_default: workspaceMcpToolDefaultSchema,
    tools: z.array(workspaceMcpToolSchema),
    unlisted_tools_off: z
      .array(
        z
          .object({
            name: z.string().min(1),
            reason: mcpToolOffReasonSchema,
          })
          .strict(),
      )
      .optional()
      .meta({
        description:
          "Tools off until an owner gives a word for them that are not in `tools` now. An account may still have one, or be listed it again. Absent when there is none.",
      }),
    /**
     * Absent when a save drops none, and from a release before it, which says
     * nothing of what its save drops.
     */
    tool_allows_dropped: z.array(z.string()).optional().meta({
      description:
        "The tools the server no longer lists whose `allow` the next save of its tool rules drops, by name; that save's receipt names them in `dropped_allows`. Absent when there is none.",
    }),
    /** Tools the server listed that no session can call: a bad or repeated name. */
    tools_skipped: z.number().int().nonnegative(),
    tools_read_at: timestampSchema.nullable(),
    ...toolChangeFields,
    /**
     * `server_too_large` when its tool list (names and descriptions) is more
     * than a session carries (SESSION_EXTENSIONS_BYTES), `tools_unfinished`
     * when reading it ran out of time before its end: no session gets the
     * server, and no tool of it is dropped to make it fit. Absent when sessions can take it,
     * and from a release before it.
     */
    session_left_out: z
      .enum(["server_too_large", "tools_unfinished"])
      .optional(),
    /**
     * Null when the last read list is one sessions can read. Absent from a
     * release before it, and null on a list read before it until read again.
     */
    tools_unlistable: workspaceMcpUnlistableSchema.nullable().optional(),
    /**
     * Whether an agent created from now on starts with the server on. An
     * agent that exists keeps its own choice.
     */
    default_install: z.boolean(),
    /**
     * Imported and not yet connected in this installation: nothing uses the
     * server until `POST .../connect` ends the check. Absent once it has.
     */
    unchecked: z.boolean().optional(),
    created_by: personSchema.nullable(),
    created_at: timestampSchema,
  })
  .strict();
export type WorkspaceMcpServer = z.infer<typeof workspaceMcpServerSchema>;

/** The one path that ends an imported server's check. */
export const connectWorkspaceMcpServerRequestSchema = z
  .object({
    /** As registering: confirms a URL that resolves to a private address. */
    acknowledge_private: z.boolean().optional(),
    /**
     * What follows the `?` of the server's address, which no settings file
     * carries; empty for an address without one.
     */
    url_query: z.string().max(WORKSPACE_MCP_URL_MAX).optional(),
    /** The workspace's static token, for a server that takes `bearer`. */
    token: workspaceMcpSecretSchema.optional(),
  })
  .strict();
export type ConnectWorkspaceMcpServerRequest = z.infer<
  typeof connectWorkspaceMcpServerRequestSchema
>;

export const workspaceMcpServerListSchema = z
  .object({
    items: z.array(
      workspaceMcpServerSchema
        .extend({
          agents: z.array(usingAgentSchema).optional().meta({
            description:
              "The agents it is on for that the caller can see, by name.",
          }),
        })
        .strict(),
    ),
  })
  .strict();
export type WorkspaceMcpServerList = z.infer<
  typeof workspaceMcpServerListSchema
>;

export const workspaceMcpServerParamsSchema = z
  .object({ id: workspaceMcpServerIdSchema })
  .strict();

/**
 * True once the manager has checked that a URL resolving to private
 * addresses is an MCP server they run. Such a URL is neither discovered nor
 * registered without it (`private_address_unacknowledged`).
 */
const acknowledgePrivateSchema = z.boolean().optional();

export const discoverWorkspaceMcpServerRequestSchema = z
  .object({
    url: workspaceMcpUrlSchema,
    acknowledge_private: acknowledgePrivateSchema,
  })
  .strict();
export type DiscoverWorkspaceMcpServerRequest = z.infer<
  typeof discoverWorkspaceMcpServerRequestSchema
>;

/** `oauth` is null when the server asks for no OAuth: register it with a token. */
export const discoverWorkspaceMcpServerResponseSchema = z
  .object({
    url: z.string(),
    oauth: z
      .object({
        issuer: z.string(),
        scopes_supported: z.array(z.string()),
        default_scope: z.string().nullable(),
        dcr_supported: z.boolean(),
      })
      .strict()
      .nullable(),
  })
  .strict();
export type DiscoverWorkspaceMcpServerResponse = z.infer<
  typeof discoverWorkspaceMcpServerResponseSchema
>;

export const createWorkspaceMcpServerRequestSchema = z.discriminatedUnion(
  "auth_kind",
  [
    z
      .object({
        name: mcpServerIdSchema,
        url: workspaceMcpUrlSchema,
        acknowledge_private: acknowledgePrivateSchema,
        /**
         * With `oauth` beside `bearer`, others may sign in with OAuth: the
         * server's OAuth metadata is read and kept, at its default scope.
         * Left out, the server takes a token only.
         */
        accepted_auth_kinds: acceptedAuthKindsSchema.optional(),
        /** Left out: all three. */
        connection_layers: connectionLayersSchema.optional(),
        auth_kind: z.literal("bearer"),
        token: workspaceMcpSecretSchema,
      })
      .strict()
      // The token is the workspace's own: none while its layer is off.
      .partial({ token: true })
      .refine(
        (body) =>
          body.token !== undefined ||
          body.connection_layers?.includes("workspace") === false,
        { path: ["token"], message: "is required for the workspace" },
      ),
    z
      .object({
        name: mcpServerIdSchema,
        url: workspaceMcpUrlSchema,
        acknowledge_private: acknowledgePrivateSchema,
        auth_kind: z.literal("oauth"),
        /** Narrower than discovery offered, or left out for its default. */
        scope: scopeSchema.optional(),
        /** With `bearer` beside `oauth`, others may put in a token of their own. */
        accepted_auth_kinds: acceptedAuthKindsSchema.optional(),
        /** Left out: all three. */
        connection_layers: connectionLayersSchema.optional(),
      })
      .strict(),
    /** A public server: nothing is stored, its calls go without a credential. */
    z
      .object({
        name: mcpServerIdSchema,
        url: workspaceMcpUrlSchema,
        acknowledge_private: acknowledgePrivateSchema,
        auth_kind: z.literal("none"),
      })
      .strict(),
  ],
);
export type CreateWorkspaceMcpServerRequest = z.infer<
  typeof createWorkspaceMcpServerRequestSchema
>;

export const putWorkspaceMcpBearerTokenRequestSchema = z
  .object({ token: workspaceMcpSecretSchema })
  .strict();
export type PutWorkspaceMcpBearerTokenRequest = z.infer<
  typeof putWorkspaceMcpBearerTokenRequestSchema
>;

/** A client registered by hand at the authorization server for `redirect_uri`. */
export const putWorkspaceMcpOAuthClientRequestSchema = z
  .object({
    client_id: z
      .string()
      .min(1)
      .max(512)
      .regex(/^[\x21-\x7e]+$/),
    client_secret: workspaceMcpSecretSchema.optional(),
  })
  .strict();
export type PutWorkspaceMcpOAuthClientRequest = z.infer<
  typeof putWorkspaceMcpOAuthClientRequestSchema
>;

export const startWorkspaceMcpOAuthResponseSchema = z
  .object({
    authorization_url: z.string(),
    expires_at: timestampSchema,
  })
  .strict();
export type StartWorkspaceMcpOAuthResponse = z.infer<
  typeof startWorkspaceMcpOAuthResponseSchema
>;

/** What the callback page read from its URL. */
export const completeWorkspaceMcpOAuthRequestSchema = z
  .object({
    code: z.string().min(1).max(4096),
    state: z.string().min(1).max(256),
    iss: z.string().min(1).max(WORKSPACE_MCP_URL_MAX).optional(),
  })
  .strict();
export type CompleteWorkspaceMcpOAuthRequest = z.infer<
  typeof completeWorkspaceMcpOAuthRequestSchema
>;

export const disconnectWorkspaceMcpServerResponseSchema = z
  .object({
    server: workspaceMcpServerSchema,
    /** Null when there was nothing to revoke or no revocation endpoint. */
    revoked: z.boolean().nullable(),
  })
  .strict();
export type DisconnectWorkspaceMcpServerResponse = z.infer<
  typeof disconnectWorkspaceMcpServerResponseSchema
>;

/**
 * A workspace server that takes people's own connections, with the caller's
 * connection to it: never another person's, nor the workspace's.
 */
export const personalMcpConnectionSchema = z
  .object({
    server_id: workspaceMcpServerIdSchema,
    name: mcpServerIdSchema,
    icon: mcpServerIconSchema.optional(),
    /** The kinds of sign-in the server takes; the person picks one. */
    accepted_auth_kinds: z.array(workspaceMcpServerAuthKindSchema),
    connection: z
      .object({
        state: workspaceMcpConnectionStateSchema,
        /** How the caller's connection signs in; null when there is none. */
        auth_kind: workspaceMcpServerAuthKindSchema.nullable(),
        reauth_reason: workspaceMcpReauthReasonSchema.nullable(),
        connected_at: timestampSchema.nullable(),
        granted_scope: z.string().nullable(),
        access_expires_at: timestampSchema.nullable(),
        account: mcpConnectionAccountSchema.optional(),
      })
      .strict(),
    /**
     * False for a server that signs in with OAuth and has no client yet, so
     * no one can sign in until an owner sets one. Absent from a release
     * before it.
     */
    sign_in_ready: z.boolean().optional(),
    /** Last four characters of the caller's static token, if that is how. */
    bearer_last4: z.string().nullable(),
    /**
     * How many tools the server lists to the caller's connection; null while
     * they have not been read since connecting. Absent from a release before it.
     */
    tool_count: z.number().int().nonnegative().nullable().optional(),
    /**
     * Why the caller's connection cannot be used now, only disconnected:
     * `layer_off`, the server takes no person's connection any more;
     * `no_agent`, no agent the caller may use has the server on. Absent while
     * it can be, and from a release before it.
     */
    unusable: z.enum(["layer_off", "no_agent"]).optional(),
    ...toolChangeFields,
    /**
     * The tools that are off in the caller's own list until they turn them
     * on. `can_turn_on` is false where the workspace's rules would block the
     * tool still. Absent when there is none.
     */
    tools_off: z
      .array(
        z
          .object({
            name: z.string().min(1),
            reason: mcpToolOffReasonSchema,
            can_turn_on: z.boolean(),
          })
          .strict(),
      )
      .optional(),
  })
  .strict();
export type PersonalMcpConnection = z.infer<typeof personalMcpConnectionSchema>;

/** Turns on tools of the caller's own `tools_off`, by name. */
export const turnOnPersonalMcpToolsRequestSchema = z
  .object({ tools: z.array(toolNameSchema).min(1) })
  .strict();
export type TurnOnPersonalMcpToolsRequest = z.infer<
  typeof turnOnPersonalMcpToolsRequestSchema
>;

export const personalMcpConnectionListSchema = z
  .object({ items: z.array(personalMcpConnectionSchema) })
  .strict();
export type PersonalMcpConnectionList = z.infer<
  typeof personalMcpConnectionListSchema
>;

export const disconnectPersonalMcpConnectionResponseSchema = z
  .object({
    connection: personalMcpConnectionSchema,
    /** Null when there was nothing to revoke or no revocation endpoint. */
    revoked: z.boolean().nullable(),
  })
  .strict();
export type DisconnectPersonalMcpConnectionResponse = z.infer<
  typeof disconnectPersonalMcpConnectionResponseSchema
>;

const LAST_READ = "as last read. Nothing changes when it is another by now.";

/** Replaces the server's default and every owner word for its tools. */
export const putWorkspaceMcpToolsRequestSchema = z
  .object({
    tool_default: workspaceMcpToolDefaultSchema,
    tool_choices: toolChoicesSchema,
    expected_tool_default: workspaceMcpToolDefaultSchema.meta({
      description: `The server's \`tool_default\` ${LAST_READ}`,
    }),
    expected_tool_choices: toolChoicesSchema.meta({
      description: `The owners' words by tool name ${LAST_READ}`,
    }),
  })
  .strict();
export type PutWorkspaceMcpToolsRequest = z.infer<
  typeof putWorkspaceMcpToolsRequestSchema
>;

/** `receipt_id` is null when the server already had these. */
export const putWorkspaceMcpToolsResponseSchema = z
  .object({
    server: workspaceMcpServerSchema,
    receipt_id: receiptIdSchema.nullable(),
  })
  .strict();
export type PutWorkspaceMcpToolsResponse = z.infer<
  typeof putWorkspaceMcpToolsResponseSchema
>;

export const putWorkspaceMcpDefaultInstallRequestSchema = z
  .object({ default_install: z.boolean() })
  .strict();
export type PutWorkspaceMcpDefaultInstallRequest = z.infer<
  typeof putWorkspaceMcpDefaultInstallRequestSchema
>;

/** `receipt_id` is null when the server already had it. */
export const putWorkspaceMcpDefaultInstallResponseSchema = z
  .object({
    server: workspaceMcpServerSchema,
    receipt_id: receiptIdSchema.nullable(),
  })
  .strict();
export type PutWorkspaceMcpDefaultInstallResponse = z.infer<
  typeof putWorkspaceMcpDefaultInstallResponseSchema
>;

/**
 * The kinds the server takes from now on. Taking one out disconnects every
 * connection made with it, whoever's it is: such a request is refused
 * (`connections_would_disconnect`, with their number) until it comes with
 * `acknowledge_disconnects`.
 */
export const putWorkspaceMcpAcceptedAuthKindsRequestSchema = z
  .object({
    accepted_auth_kinds: acceptedAuthKindsSchema,
    // As read, so none for a server this release knows no kind of.
    expected_accepted_auth_kinds: z
      .array(workspaceMcpConnectionAuthKindSchema)
      .meta({
        description: `The server's \`accepted_auth_kinds\` ${LAST_READ}`,
      }),
    acknowledge_disconnects: z.boolean().optional(),
  })
  .strict();
export type PutWorkspaceMcpAcceptedAuthKindsRequest = z.infer<
  typeof putWorkspaceMcpAcceptedAuthKindsRequestSchema
>;

/**
 * Whose connections the server takes from now on. Turning a layer off
 * disconnects its connections, refused and acknowledged as taking a kind out
 * is. The answer is the one `accepted-auth-kinds` gives.
 */
export const putWorkspaceMcpConnectionLayersRequestSchema = z
  .object({
    connection_layers: connectionLayersSchema,
    expected_connection_layers: connectionLayersSchema.meta({
      description: `The server's \`connection_layers\` ${LAST_READ}`,
    }),
    acknowledge_disconnects: z.boolean().optional(),
  })
  .strict();
export type PutWorkspaceMcpConnectionLayersRequest = z.infer<
  typeof putWorkspaceMcpConnectionLayersRequestSchema
>;

/** `receipt_id` is null when the server already took exactly these. */
export const putWorkspaceMcpAcceptedAuthKindsResponseSchema = z
  .object({
    server: workspaceMcpServerSchema,
    receipt_id: receiptIdSchema.nullable(),
    /** The connections it disconnected. */
    disconnected: z.number().int().nonnegative(),
  })
  .strict();
export type PutWorkspaceMcpAcceptedAuthKindsResponse = z.infer<
  typeof putWorkspaceMcpAcceptedAuthKindsResponseSchema
>;

export const deleteWorkspaceMcpServerResponseSchema = z
  .object({ id: workspaceMcpServerIdSchema })
  .strict();
export type DeleteWorkspaceMcpServerResponse = z.infer<
  typeof deleteWorkspaceMcpServerResponseSchema
>;

/**
 * The agent's own connection to a workspace server, apart from the
 * workspace's: an agent manager puts in a token or signs in for this agent
 * alone.
 */
export const agentMcpConnectionSchema = z
  .object({
    /** False when the server's `connection_layers` leave out `agent`. */
    allowed: z.boolean(),
    /**
     * False when they leave out `workspace`: nobody can connect the
     * workspace's. An api from before this field leaves it out.
     */
    workspace_allowed: z.boolean().optional(),
    /** The kinds of sign-in the server takes; the manager picks one. */
    accepted_auth_kinds: z.array(workspaceMcpServerAuthKindSchema),
    /** How the agent's connection signs in; null when there is none. */
    auth_kind: workspaceMcpServerAuthKindSchema.nullable(),
    /** Last four characters of the agent's static token, if that is how. */
    bearer_last4: z.string().nullable(),
    state: workspaceMcpConnectionStateSchema,
    reauth_reason: workspaceMcpReauthReasonSchema.nullable(),
    connected_by: personSchema.nullable(),
    connected_at: timestampSchema.nullable(),
    account: mcpConnectionAccountSchema.optional(),
    /** As a person's, of the agent's own sign-in. */
    sign_in_ready: z.boolean().optional(),
    /** As a person's `tool_count`, of the agent's own connection. */
    tool_count: z.number().int().nonnegative().nullable().optional(),
    ...toolChangeFields,
  })
  .strict();
export type AgentMcpConnection = z.infer<typeof agentMcpConnectionSchema>;

/** One workspace server as an agent's MCP tab shows it. */
export const agentWorkspaceMcpServerSchema = z
  .object({
    server_id: workspaceMcpServerIdSchema,
    name: mcpServerIdSchema,
    icon: mcpServerIconSchema.optional(),
    /** The agent's sessions may call it: a new one at once, a running one from its next turn. */
    on: z.boolean(),
    /**
     * Imported and not yet connected by a workspace owner: no session gets
     * it, and the agent cannot connect it. Absent once it has.
     */
    unchecked: z.boolean().optional(),
    /** Tools stay hidden from sessions until the connection is active. */
    state: workspaceMcpConnectionStateSchema,
    /** Whose external account the agent's calls run as. */
    connected_by: personSchema.nullable(),
    tool_count: z.number().int().nonnegative(),
    tool_default: workspaceMcpToolDefaultSchema,
    /** The tools last read from the server, by name. */
    tools: z.array(
      z
        .object({
          name: z.string().min(1),
          read_only: z.boolean(),
          /** The workspace's rules let agents call it. */
          workspace_allowed: z.boolean(),
          /** Set while it waits for a workspace owner to turn it on. */
          off: mcpToolOffReasonSchema.optional(),
          /** An agent manager blocked it for this agent. */
          agent_blocked: z.boolean(),
          /**
           * The account the agent's calls use (its own once it has one, else
           * the workspace's) is not connected now, or is not listed it.
           * Absent while it is, and from a release before it.
           */
          unavailable: z.literal(true).optional(),
          /**
           * The server lists it to this agent's own account and not to the
           * workspace's: sent to whoever manages the agent alone.
           */
          agent_account_only: z.literal(true).optional(),
        })
        .strict(),
    ),
    /**
     * Why the agent's next session would not get the server, which is on:
     * whole servers ride in their order (the agent's own first, then the
     * ones it called last, then the oldest) until SESSION_EXTENSIONS_BYTES.
     * Absent when it would, and from a release before it.
     */
    session_left_out: workspaceMcpLeftOutReasonSchema.optional(),
    /** Absent from a release before it. */
    agent_connection: agentMcpConnectionSchema.optional(),
  })
  .strict();
export type AgentWorkspaceMcpServer = z.infer<
  typeof agentWorkspaceMcpServerSchema
>;

/** Every server of the workspace, by name; `on` marks the ones the agent uses, all but those turned off for it. */
export const agentWorkspaceMcpServerListSchema = z
  .object({
    items: z.array(agentWorkspaceMcpServerSchema),
  })
  .strict();
export type AgentWorkspaceMcpServerList = z.infer<
  typeof agentWorkspaceMcpServerListSchema
>;

/** The servers to turn on and off for the agent; the rest stay as they are. */
export const putAgentWorkspaceMcpServersRequestSchema = z
  .object({
    add_server_ids: z.array(workspaceMcpServerIdSchema).optional(),
    remove_server_ids: z.array(workspaceMcpServerIdSchema).optional(),
    server_ids: z.array(workspaceMcpServerIdSchema).optional().meta({
      deprecated: true,
      description:
        "The whole list. Answers 409 when it is not the saved list: send what to add and what to remove instead.",
    }),
    seen_server_ids: z.array(workspaceMcpServerIdSchema).optional().meta({
      deprecated: true,
      description:
        "With `server_ids`: the servers it is the whole list of. One outside both is left out of the comparison.",
    }),
  })
  .strict()
  .refine(
    listOrChange("server_ids", "add_server_ids", "remove_server_ids"),
    LIST_OR_CHANGE,
  );
export type PutAgentWorkspaceMcpServersRequest = z.infer<
  typeof putAgentWorkspaceMcpServersRequestSchema
>;

/** `receipt_id` is null when the agent already had this set. */
export const putAgentWorkspaceMcpServersResponseSchema = z
  .object({
    servers: agentWorkspaceMcpServerListSchema,
    receipt_id: receiptIdSchema.nullable(),
  })
  .strict();
export type PutAgentWorkspaceMcpServersResponse = z.infer<
  typeof putAgentWorkspaceMcpServersResponseSchema
>;

export const agentWorkspaceMcpToolsParamsSchema = z
  .object({ id: z.uuid(), server_id: workspaceMcpServerIdSchema })
  .strict();

/**
 * The tools of one server the agent may not call, each as `block`; every
 * other tool follows the workspace's rules. An agent narrows them only:
 * `allow` is refused.
 */
export const putAgentWorkspaceMcpToolsRequestSchema = z
  .object({
    tool_choices: toolChoicesSchema,
    expected_tool_choices: toolChoicesSchema.meta({
      description: `The tools blocked for the agent, each as \`block\`, ${LAST_READ}`,
    }),
  })
  .strict();
export type PutAgentWorkspaceMcpToolsRequest = z.infer<
  typeof putAgentWorkspaceMcpToolsRequestSchema
>;

/** `receipt_id` is null when the agent already blocked these. */
export const putAgentWorkspaceMcpToolsResponseSchema = z
  .object({
    servers: agentWorkspaceMcpServerListSchema,
    receipt_id: receiptIdSchema.nullable(),
  })
  .strict();
export type PutAgentWorkspaceMcpToolsResponse = z.infer<
  typeof putAgentWorkspaceMcpToolsResponseSchema
>;

export const agentMcpConnectionResponseSchema = z
  .object({ servers: agentWorkspaceMcpServerListSchema })
  .strict();
export type AgentMcpConnectionResponse = z.infer<
  typeof agentMcpConnectionResponseSchema
>;

export const disconnectAgentMcpConnectionResponseSchema = z
  .object({
    servers: agentWorkspaceMcpServerListSchema,
    /** Null when there was nothing to revoke or no revocation endpoint. */
    revoked: z.boolean().nullable(),
  })
  .strict();
export type DisconnectAgentMcpConnectionResponse = z.infer<
  typeof disconnectAgentMcpConnectionResponseSchema
>;
