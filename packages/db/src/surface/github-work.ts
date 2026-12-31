import { readAgentBudget } from "../agents/index.ts";
import type { Database } from "../queries.ts";
import { createPostgresWorkTakeOver as createTakeOverWith } from "../waits/index.ts";
import { slackWaitNotices } from "./wait-notices.ts";

// What a pull request that is a session's work asks of the domains around it,
// put together for the servers.

export { createPostgresCiStopStore, settleWork } from "../github/index.ts";
export { signalWork } from "../waits/index.ts";

export const createPostgresWorkTakeOver = (db: Database) =>
  createTakeOverWith(db, { budgetOf: readAgentBudget, tell: slackWaitNotices });
