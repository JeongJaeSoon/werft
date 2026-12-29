import {
  type AuthorizationResource,
  isWorkspaceManager,
  type RelationTo,
  relationHolds,
  type WorkspaceRole,
} from "@werft-ai/contracts";

/**
 * Whether a person may change an account at an MCP server for all who use
 * it, which is beside the right to answer one call: those who connect and
 * disconnect that account.
 */
export async function managesMcpAccount(
  account: NonNullable<AuthorizationResource["lasting_account"]>,
  person: { id: string; role: WorkspaceRole },
  relationToAgent: () => Promise<RelationTo<"agent"> | null>,
): Promise<boolean> {
  if (account.owner === "user") {
    return account.user_id.toLowerCase() === person.id.toLowerCase();
  }
  return (
    isWorkspaceManager(person.role) ||
    (account.owner === "agent" &&
      relationHolds("agent", await relationToAgent(), "manager"))
  );
}
