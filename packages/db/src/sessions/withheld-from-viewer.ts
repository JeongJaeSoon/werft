import type { ReadBy, SessionViewer, TurnRecord } from "@werft-ai/platform";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  conversationVisibleTo,
  placeWithheldFrom,
} from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";
import { routineTitlesWithheld } from "./routine-titles.ts";

/**
 * What `viewer` is not told of the sessions `ids`: those whose title they are
 * not told, those that do not say which conversation they came of, and those
 * that say nothing of the Slack channel either.
 */
export async function withheldFromViewer(
  db: Database,
  viewer: SessionViewer,
  ids: readonly string[],
): Promise<{
  titles: Set<string>;
  parents: Set<string>;
  places: Set<string>;
}> {
  const parent = sql`${sessions}.parent_conversation_id`;
  const read = await db
    .select({
      id: sessions.id,
      seen: sql<boolean>`${conversationVisibleTo(viewer, parent)}`,
      withheld: sql<boolean>`${placeWithheldFrom(viewer)}`,
    })
    .from(sessions)
    .where(inArray(sessions.id, [...ids]));
  const parents = new Set(ids);
  const places = new Set<string>();
  for (const { id, seen, withheld } of read) {
    if (seen) parents.delete(id);
    if (withheld) places.add(id);
  }
  return {
    titles: await routineTitlesWithheld(db, viewer, ids),
    parents,
    places,
  };
}

/** Whether `viewer` is not told which Slack channel the session came from. */
export async function placeWithheld(
  db: Database,
  viewer: SessionViewer,
  sessionId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ id: sessions.id })
    .from(sessions)
    .where(and(eq(sessions.id, sessionId), placeWithheldFrom(viewer)));
  return row !== undefined;
}

/** The session's turns, without their Slack messages' place where it is withheld. */
export async function withoutWithheldPlace<T extends TurnRecord>(
  db: Database,
  sessionId: string,
  turns: T[],
  readBy: ReadBy | undefined,
): Promise<T[]> {
  if (readBy === undefined) return turns;
  if (!turns.some((turn) => turn.slack_permalink || turn.slackPlace)) {
    return turns;
  }
  if (!(await placeWithheld(db, await readBy(), sessionId))) return turns;
  return turns.map((turn) => ({
    ...turn,
    slack_permalink: null,
    slackPlace: null,
  }));
}
