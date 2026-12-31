import type { AgentAccountOff, WorkspaceMcpLeftOut } from "@werft-ai/contracts";
import type { AttachedSkill } from "../bundles/session-attachments.ts";

/** An MCP server as a claim names it. */
export type AttachedMcpServer = {
  name: string;
  endpoint: string;
  binding: string;
  tools: string[];
  trusted?: string[];
  asks?: string[];
  platform?: true;
};

/**
 * A built-in MCP server's line: its claim entry, null when the session does
 * not get it, and whether it is in the checkpoint fingerprint.
 */
export type BuiltinMcpAttachment = {
  name: string;
  fingerprinted: boolean;
  server: AttachedMcpServer | null;
};

export type SessionAttachment =
  | { kind: "skill"; skill: AttachedSkill }
  | {
      kind: "mcp";
      server: AttachedMcpServer;
      /** Named in the claim's `mcp_servers`. */
      claimed: boolean;
      /** Named in the configs a checkpoint restores under. */
      fingerprinted: boolean;
    };

/**
 * Everything a session carries, one list: the skills it pinned, then the
 * workspace's remote MCP servers it started with, the fingerprinted built-in
 * servers, and last those the worker leaves out of the fingerprint, so the
 * MCP token stays held to the first claimed server's binding.
 *
 * A workspace server holding the name of a built-in server outside the
 * fingerprint, registered before the name was reserved, stays in the
 * fingerprint for the restore configs to judge but is never claimed.
 */
export function sessionAttachments(input: {
  skills: readonly AttachedSkill[];
  workspaceMcp: readonly AttachedMcpServer[];
  builtinMcp: readonly BuiltinMcpAttachment[];
}): SessionAttachment[] {
  const reserved = new Set(
    input.builtinMcp
      .filter((builtin) => !builtin.fingerprinted)
      .map((builtin) => builtin.name),
  );
  const builtin = (fingerprinted: boolean): SessionAttachment[] =>
    input.builtinMcp
      .filter((line) => line.fingerprinted === fingerprinted)
      .flatMap((line) =>
        line.server === null
          ? []
          : [
              {
                kind: "mcp",
                server: line.server,
                claimed: true,
                fingerprinted,
              },
            ],
      );
  return [
    ...input.skills.map(
      (skill): SessionAttachment => ({ kind: "skill", skill }),
    ),
    ...input.workspaceMcp.map(
      (server): SessionAttachment => ({
        kind: "mcp",
        server,
        claimed: !reserved.has(server.name),
        fingerprinted: true,
      }),
    ),
    ...builtin(true),
    ...builtin(false),
  ];
}

/** The claim's words for the workspace servers the session goes without. */
export function absentMcpServers(
  session: {
    workspaceMcpLeftOut?: WorkspaceMcpLeftOut | undefined;
    signInAgain?: readonly string[];
    agentAccountOff?: Pick<AgentAccountOff, "name" | "todo">[] | undefined;
  },
  /** What the worker announced. */
  worker:
    | {
        workspace_mcp_sign_in_again?: true | undefined;
        workspace_mcp_agent_account_off?: true | undefined;
      }
    | undefined,
) {
  const {
    workspaceMcpLeftOut: leftOut,
    signInAgain = [],
    agentAccountOff,
  } = session;
  return {
    // Only a worker that announced `workspace_mcp_ordered` is bound to one.
    ...(leftOut === undefined ? {} : { workspace_mcp_left_out: leftOut }),
    // An older worker refuses the field; it runs untold.
    ...(signInAgain.length > 0 && worker?.workspace_mcp_sign_in_again === true
      ? { workspace_mcp_sign_in_again: [...signInAgain] }
      : {}),
    ...(agentAccountOff !== undefined &&
    worker?.workspace_mcp_agent_account_off === true
      ? { workspace_mcp_agent_account_off: agentAccountOff }
      : {}),
  };
}

/** The claim's MCP servers, or with `fingerprinted` those restore configs name. */
export function attachedMcpServers(
  attachments: readonly SessionAttachment[],
  which: "claimed" | "fingerprinted",
): AttachedMcpServer[] {
  return attachments.flatMap((attachment) =>
    attachment.kind === "mcp" && attachment[which] ? [attachment.server] : [],
  );
}
