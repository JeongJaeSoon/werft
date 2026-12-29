import type { WorkspacePermissions } from "@werft-ai/contracts";
import type { MessageKey } from "../../i18n/i18n.tsx";

type Row = WorkspacePermissions["matrix"][number];

/** The matrix's columns: a role's own name, and what it is called. */
export const MATRIX_ROLES = [
  ["owner", "role.owner"],
  ["member", "role.member"],
  ["teamManager", "permissions.teamManager"],
  ["teamMember", "permissions.teamMember"],
  ["agentManager", "permissions.agentAdmin"],
] as const satisfies readonly (readonly [string, MessageKey])[];
export type MatrixRole = (typeof MATRIX_ROLES)[number][0];

/** What a workspace role may do before any policy. */
function byWorkspaceRole(row: Row, role: "owner" | "member"): MessageKey {
  if (row.primary_owner && row.roles.includes(role))
    return "permissions.reason";
  if (row.check === "resource" && row.action !== "workspace.read")
    return "permissions.conditional";
  if (!row.roles.includes(role)) return "permissions.noAccess";
  return row.scope ? "permissions.scope" : "permissions.allow";
}

/**
 * What a cell of the matrix says. A role in a team or on an agent adds what it
 * may do there to what every member may; tests/web-permission-words.test.ts holds
 * each cell to the server's decisions.
 */
export function matrixCell(row: Row, role: MatrixRole): MessageKey {
  if (role === "owner" || role === "member") return byWorkspaceRole(row, role);
  const there = {
    // A server older than the field counts them with the agent's managers.
    teamManager: row.team_manager ?? row.agent_manager,
    teamMember: row.team_member,
    agentManager: row.agent_manager,
  }[role];
  return there ? "permissions.conditional" : byWorkspaceRole(row, "member");
}
