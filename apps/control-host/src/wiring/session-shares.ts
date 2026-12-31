import { type Database, sessionStatesOf } from "@werft-ai/db";
import { createSessionShareService } from "@werft-ai/platform";

/** The share service, with an audit's list told the state of each session. */
export const wireSessionShares = (
  db: Database,
  deps: Pick<
    Parameters<typeof createSessionShareService>[0],
    "authorization" | "store"
  >,
) =>
  createSessionShareService({
    ...deps,
    statesOf: (ids) => sessionStatesOf(db, ids),
  });
