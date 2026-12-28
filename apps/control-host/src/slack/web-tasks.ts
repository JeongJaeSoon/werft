// The tasks a person's web messages ask for. They open on this role's pass,
// as those Slack's messages ask for do.
import type { ConversationTurnId } from "@werft-ai/contracts";
import {
  createPostgresWebTasks,
  type Database,
  findLiveRole,
} from "@werft-ai/db";
import { spawnWebTask } from "@werft-ai/platform";

export function webTaskSpawn(
  db: Database,
  deps: Omit<Parameters<typeof spawnWebTask>[0], "store" | "roleOf">,
) {
  const whole = {
    ...deps,
    store: createPostgresWebTasks(db),
    roleOf: (userId: string, workspaceId: string) =>
      findLiveRole(db, userId, workspaceId),
  };
  return (turnId: ConversationTurnId) => spawnWebTask(whole, turnId);
}
