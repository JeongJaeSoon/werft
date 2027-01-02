import { z } from "zod";
import { mcpPrefixedToolNameSchema, mcpServerIdSchema } from "./agents.ts";

// What a session carries of the workspace's MCP servers is sized in bytes,
// never counted: the engine defers tool definitions itself (tool search), so
// the only size Werft fixes is what rides in the snapshot and the claim. A
// protocol size, not policy: no owner setting moves it.

/**
 * The serialized servers (id, name, URL, tool names) one session's snapshot
 * and claim carry together. The engine takes 10,000 tools in a session, each
 * name at most 128 bytes: 10,000 × (128 + a few bytes of JSON) plus the
 * servers' own fields is about 1.3 MiB. It is 2 MiB so that it never narrows
 * what an earlier release carried at most (64 servers of 200 tools, about
 * 1.7 MB). A server is carried whole or not at all: past this, servers ride
 * in their order and the rest are named to the session and the console.
 */
export const SESSION_EXTENSIONS_BYTES = 2 * 1024 * 1024;

/** What one carried server costs of SESSION_EXTENSIONS_BYTES. */
export function sessionExtensionBytes(server: {
  id: string;
  name: string;
  url?: string | undefined;
  tools: readonly string[];
}): number {
  return new TextEncoder().encode(JSON.stringify(server)).byteLength;
}

/**
 * Why a server the agent has on is not in a session: `server_too_large`, its
 * tool list alone is more than SESSION_EXTENSIONS_BYTES; `tools_unfinished`,
 * its last tool list read ran out of time before the list's end;
 * `session_full`, the servers before it in their order took the rest.
 */
export const WORKSPACE_MCP_LEFT_OUT_REASONS = [
  "server_too_large",
  "tools_unfinished",
  "session_full",
] as const;
export const workspaceMcpLeftOutReasonSchema = z.enum(
  WORKSPACE_MCP_LEFT_OUT_REASONS,
);
export type WorkspaceMcpLeftOutReason = z.infer<
  typeof workspaceMcpLeftOutReasonSchema
>;

/** The servers a session's snapshot left out, each whole, in their order. */
export const workspaceMcpLeftOutSchema = z.array(
  z.object({
    id: z.uuid(),
    name: mcpServerIdSchema,
    /** The tools the session would have had of it. */
    tools: z.number().int().nonnegative(),
    reason: workspaceMcpLeftOutReasonSchema,
  }),
);
export type WorkspaceMcpLeftOut = z.infer<typeof workspaceMcpLeftOutSchema>;

/**
 * A server a session's turn would call on its holder's own account, which has
 * to be signed in to again, with no other account to call it on.
 */
export const ownAccountSignInSchema = z.object({
  id: z.uuid(),
  name: mcpServerIdSchema,
  /** The connection's: signing in makes another. */
  generation: z.number().int().nonnegative(),
});
export type OwnAccountSignIn = z.infer<typeof ownAccountSignInSchema>;

/**
 * A server only the agent's own account is connected to, in a session that may
 * not use it, and what would: `new_session`, one that whoever asks starts
 * themselves; `new_key`, one started with a key made by a person inside the
 * agent.
 */
export const agentAccountOffSchema = ownAccountSignInSchema.extend({
  todo: z.enum(["new_session", "new_key"]),
});
export type AgentAccountOff = z.infer<typeof agentAccountOffSchema>;
/** A server a person is told is not used for want of an account, once each. */
export type McpAccountTold = OwnAccountSignIn | AgentAccountOff;

/** The workspace servers a claim says its session goes without, and why. */
export const absentWorkspaceMcpShape = {
  // Left out of the snapshot, whole. Only sent to a worker that announced
  // `workspace_mcp_ordered`.
  workspace_mcp_left_out: workspaceMcpLeftOutSchema.min(1).optional(),
  // To be signed in to again (`OwnAccountSignIn`), by name. Only sent to a
  // worker that announced the capability of the same name.
  workspace_mcp_sign_in_again: z.array(mcpServerIdSchema).min(1).optional(),
  // `AgentAccountOff`, from an API of before it was told with each turn.
  workspace_mcp_agent_account_off: z
    .array(agentAccountOffSchema.pick({ name: true, todo: true }))
    .min(1)
    .optional(),
};

/**
 * The workspace MCP servers an agent had on as a session starts, taken again
 * at each of its turn boundaries (`sessions.workspace_mcp_start`), each with
 * its URL and the tools stored then. The session calls the tools still
 * stored that are in this list, so a change narrows at once and widens from
 * the session's next turn; a server moved to another URL since is refused
 * until then. Not strict, as `mcpStartSchema`.
 */
export const workspaceMcpStartSchema = z.object({
  servers: z.array(
    z.object({
      id: z.uuid(),
      name: mcpServerIdSchema,
      // Absent in a snapshot taken before the URL was kept.
      url: z.url().optional(),
      tools: z.array(mcpPrefixedToolNameSchema),
      // Of `tools`, those a person was asked about before every call. Only
      // says what has changed since: a claim and a call judge it anew.
      asks: z.array(mcpPrefixedToolNameSchema).optional().catch(undefined),
    }),
  ),
  // Set for a release that denies MCP tools of its own, once those were judged
  // with what the agent blocks and are already out of `tools`. In a snapshot
  // of such a release without it, they are still to be taken out.
  release_denies_moved: z.literal(true).optional().catch(undefined),
  // A list this image cannot read costs the session only the notice, never
  // its servers.
  left_out: workspaceMcpLeftOutSchema.optional().catch(undefined),
  // The servers of the two below are in neither list above.
  sign_in_again: z
    .array(ownAccountSignInSchema)
    .min(1)
    .optional()
    .catch(undefined),
  agent_account_off: z
    .array(agentAccountOffSchema)
    .min(1)
    .optional()
    .catch(undefined),
});
export type WorkspaceMcpStart = z.infer<typeof workspaceMcpStartSchema>;
