import { readAgentBudget } from "../agents/agent-budget.ts";
import { forgetFollowUpNotes } from "../conversations/follow-up-wake.ts";
import { conversationSessionSourceParticipation as sessionSources } from "../conversations/session-source-participation.ts";
import type { Database } from "../queries.ts";
import { routineCutTurnRequester } from "../routines/cut-turn-requester.ts";
import { slackAskerKind } from "../surface/asker-kind.ts";
import { authorsToAsk } from "../surface/slack-post-authors.ts";
import { slackWaitNotices, tellNoWaitInDm } from "../surface/wait-notices.ts";
import {
  createPostgresConversationWaitStore as createConversationWaitStoreWith,
  createPostgresSessionRestartStore as createSessionRestartStoreWith,
  createPostgresStoppedWaitStore as createStoppedWaitStoreWith,
  createPostgresThreadWaitWakes as createThreadWaitWakesWith,
  createPostgresWaitArmStore as createWaitArmStoreWith,
  createPostgresWaitAuthorStore as createWaitAuthorStoreWith,
  createPostgresWaitListStore as createWaitListStoreWith,
  createPostgresWaitReadStore as createWaitReadStoreWith,
  forgetWaitNotes,
  runWaitWakes as runWaitWakesWith,
  type WaitWakeParts,
} from "../waits/index.ts";

export {
  openWaitsOf,
  shortWaitUntil,
  type WaitWakesApplied,
} from "../waits/index.ts";

/** What agents wait for, as the console lists it, turns it off and on. */
export const createPostgresWaitListStore = (db: Database) =>
  createWaitListStoreWith(db, slackWaitNotices);

/** A session's restarts, and what each ended armed again. */
export const createPostgresSessionRestartStore = (db: Database) =>
  createSessionRestartStoreWith(db, slackWaitNotices);

/** Deletes the notes restarts left once no one may arm their wait again. */
export const forgetRestartedNotes = async (db: Database) =>
  (await forgetWaitNotes(db)) + (await forgetFollowUpNotes(db));

const waitWakeParts = {
  ...routineCutTurnRequester,
  ...slackAskerKind,
  budgetOf: readAgentBudget,
  tell: slackWaitNotices,
} satisfies WaitWakeParts;

/** The waits a session's agent arms and takes back. */
export const createPostgresWaitArmStore = (db: Database) =>
  createWaitArmStoreWith(db, {
    budgetOf: readAgentBudget,
    tell: slackWaitNotices,
  });

/** The waits a conversation's turn arms in its thread. */
export const createPostgresConversationWaitStore = (db: Database) =>
  createConversationWaitStoreWith(db, {
    tell: slackWaitNotices,
    tellNoWaitInDm: (turnId) => tellNoWaitInDm(db, turnId),
  });

/** The pass that wakes the waits armed in threads. */
export const createPostgresThreadWaitWakes = (db: Database) =>
  createThreadWaitWakesWith(db, { tell: slackWaitNotices });

/** The waits due to be read from GitHub, and what the reads saw. */
export const createPostgresWaitReadStore = (
  db: Database,
  onError: Parameters<typeof createWaitReadStoreWith>[2] = (_, error) => {
    throw error;
  },
  sessionBudget?: Parameters<typeof createWaitReadStoreWith>[3],
) => createWaitReadStoreWith(db, waitWakeParts, onError, sessionBudget);

/** The reconciler's pass that wakes the waits armed in sessions. */
export const runWaitWakes = (
  db: Database,
  sessionBudget: Parameters<typeof runWaitWakesWith>[1],
  onError: Parameters<typeof runWaitWakesWith>[3],
) => runWaitWakesWith(db, sessionBudget, waitWakeParts, onError);

/** The waits whose writers Slack is asked about again. */
export const createPostgresWaitAuthorStore = (db: Database) =>
  createWaitAuthorStoreWith(db, authorsToAsk);

/** The stopped waits an inbox lists, a deleted source's title withheld. */
export const createPostgresStoppedWaitStore = (db: Database) =>
  createStoppedWaitStoreWith(db, sessionSources);
