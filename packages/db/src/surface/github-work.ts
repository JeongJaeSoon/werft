import { readAgentBudget } from "../agents/index.ts";
import type { Database } from "../queries.ts";
import { routineCutTurnRequester } from "../routines/index.ts";
import {
  clearMentions as clearMentionsWith,
  createMentionStoreWith,
  createPostgresWorkTakeOver as createTakeOverWith,
} from "../waits/index.ts";
import { slackAskerKind } from "./asker-kind.ts";
import { slackWaitNotices } from "./wait-notices.ts";

// What a pull request that is a session's work asks of the domains around it,
// put together for the servers.

export { createPostgresCiStopStore, settleWork } from "../github/index.ts";
export { dropMentionsSince, markMentionsSince } from "../sessions/index.ts";
export {
  askerOfSession,
  budgetRootOfSession,
  dropWokenTurns,
  signalWork,
  worksForMention,
} from "../waits/index.ts";

export const createPostgresWorkTakeOver = (db: Database) =>
  createTakeOverWith(db, { budgetOf: readAgentBudget, tell: slackWaitNotices });

/** The comments on GitHub that call an agent, and the turns they become. */
export const createPostgresMentionStore = (db: Database) =>
  createMentionStoreWith(db, { ...routineCutTurnRequester, ...slackAskerKind });

/** `waits/mentions-before-older-release.ts`, on that store. */
export const clearMentions = (db: Database) =>
  clearMentionsWith(db, createPostgresMentionStore(db));
