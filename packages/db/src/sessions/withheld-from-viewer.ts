import type { SessionViewer } from "@werft-ai/platform";
import { and, inArray, sql } from "drizzle-orm";
import { conversationVisibleTo } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";
import { routineTitlesWithheld } from "./routine-titles.ts";

/**
 * What `viewer` is not told of the sessions `ids`: those whose title they are
 * not told, and those that do not say which conversation they came of.
 */
export async function withheldFromViewer(
  db: Database,
  viewer: SessionViewer,
  ids: readonly string[],
): Promise<{ titles: Set<string>; parents: Set<string> }> {
  const parent = sql`${sessions}.parent_conversation_id`;
  const seen = await db
    .select({ id: sessions.id })
    .from(sessions)
    .where(
      and(
        inArray(sessions.id, [...ids]),
        conversationVisibleTo(viewer, parent),
      ),
    );
  const parents = new Set(ids);
  for (const { id } of seen) parents.delete(id);
  return { titles: await routineTitlesWithheld(db, viewer, ids), parents };
}
