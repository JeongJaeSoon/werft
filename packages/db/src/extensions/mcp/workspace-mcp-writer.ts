import type { ManagerCheck, WorkspaceMcpSubject } from "@werft-ai/platform";
import { lockedRole, lockManager } from "../../access-control/index.ts";
import { lockAgentToChange } from "../../agents/index.ts";
import type { Database } from "../../queries.ts";

/**
 * Whether the actor may still write `subject`'s connection, under the lock
 * on their membership: the workspace's, a manager; a person's, that person
 * while still a member; an agent's, whoever manages that agent, with the
 * agent's row held so its delete waits for the write and then drops it.
 */
export async function stillWriter(
  tx: Database,
  workspaceId: string,
  check: ManagerCheck,
  subject: WorkspaceMcpSubject,
): Promise<boolean> {
  const { actorUserId } = check;
  switch (subject.kind) {
    case "workspace":
      return lockManager(tx, workspaceId, actorUserId);
    case "user":
      return (
        subject.userId.toLowerCase() === actorUserId.toLowerCase() &&
        (await lockedRole(tx, workspaceId, actorUserId)) !== null
      );
    case "agent":
      return (
        check.principal.actor?.userId === actorUserId &&
        "agent" in
          (await lockAgentToChange(
            tx,
            { principal: check.principal, workspaceId },
            subject.agentId.toLowerCase(),
          ))
      );
  }
}
