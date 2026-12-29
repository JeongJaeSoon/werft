import { ne, notInArray, or, type SQL } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { pendingRequests, turns } from "../schema.ts";

/**
 * The turns whose files are given to nobody, all of the session's when `all`
 * is set: nor is what their tools were called with.
 */
export type WithheldTurns = (
  db: Database,
  sessionId: string,
) => Promise<{ all: string | null; turns: ReadonlySet<number> }>;

/**
 * Of the session's requests that are over, those people may read: none over
 * a tool of such a turn. The statement joins the request's turn.
 */
export async function readableRequests(
  db: Database,
  withheldTurns: WithheldTurns,
  sessionId: string,
): Promise<SQL | undefined> {
  const { all, turns: held } = await withheldTurns(db, sessionId);
  if (all === null && held.size === 0) return undefined;
  const inWords = ne(pendingRequests.kind, "permission");
  return all === null
    ? or(inWords, notInArray(turns.sequence, [...held]))
    : inWords;
}
