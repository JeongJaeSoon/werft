// The tasks a person's web messages ask for. They open on this role's pass,
// as those Slack's messages ask for do.
import type { ConversationTurnId } from "@werft-ai/contracts";
import {
  createDatabaseAgentAuthority,
  createPostgresAgentStore,
  createPostgresWebTasks,
  type Database,
  findLiveRole,
} from "@werft-ai/db";
import {
  type ConversationRouteOutcome,
  type ConversationTaskOutcome,
  createDmRequester,
  routeWebTurn,
  spawnWebTask,
} from "@werft-ai/platform";

type TaskDeps = Parameters<typeof spawnWebTask>[0];
type TurnTasks = {
  spawn(turnId: ConversationTurnId): Promise<ConversationTaskOutcome>;
  route(turnId: ConversationTurnId): Promise<ConversationRouteOutcome>;
};

/** `slack`, and what a web message's turn asked for, which is no Slack user's. */
export function withWebTasks(
  slack: TurnTasks,
  deps: Omit<TaskDeps, "store" | "requester"> & {
    db: Database;
    secretKey: Parameters<typeof createPostgresWebTasks>[1];
    authorization: Parameters<typeof createDmRequester>[0]["authorization"];
  },
): TurnTasks {
  const { db } = deps;
  const tasks: TaskDeps = {
    ...deps,
    store: createPostgresWebTasks(db, deps.secretKey),
    requester: createDmRequester({
      authorization: deps.authorization,
      agents: createPostgresAgentStore(db),
      usage: createDatabaseAgentAuthority(db),
      roleOf: (userId, workspaceId) => findLiveRole(db, userId, workspaceId),
    }),
  };
  return {
    async spawn(turnId) {
      const spawned = await slack.spawn(turnId);
      return spawned === "none" ? spawnWebTask(tasks, turnId) : spawned;
    },
    async route(turnId) {
      const routed = await slack.route(turnId);
      return routed === "none" ? routeWebTurn(tasks, turnId) : routed;
    },
  };
}
