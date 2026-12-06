import {
  releaseBudgetIn,
  reserveBudgetIn,
  settleBudgetIn,
} from "../limits/budget-accounts.ts";
import type { Database } from "../queries.ts";

/** Reserve, settle and release, each in a transaction of its own. */
export function createBudgetLedger(db: Database) {
  return {
    reserve: (input: Parameters<typeof reserveBudgetIn>[1]) =>
      db.transaction((tx) => reserveBudgetIn(tx, input)),
    settle: (input: Parameters<typeof settleBudgetIn>[1]) =>
      db.transaction((tx) => settleBudgetIn(tx, input)),
    release: (callId: string) =>
      db.transaction((tx) => releaseBudgetIn(tx, callId)),
  };
}
