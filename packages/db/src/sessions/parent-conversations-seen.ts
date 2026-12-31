import type { SessionViewer } from "@werft-ai/platform";
import { and, inArray, sql } from "drizzle-orm";
import { conversationVisibleTo } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";

/** Those of the sessions `ids` whose parent conversation `viewer` may see. */
export async function parentConversationsSeen(
  db: Database,
  viewer: SessionViewer,
  ids: readonly string[],
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await db
    .select({ id: sessions.id })
    .from(sessions)
    .where(
      and(
        inArray(sessions.id, [...ids]),
        conversationVisibleTo(viewer, sql`${sessions}.parent_conversation_id`),
      ),
    );
  return new Set(rows.map(({ id }) => id));
}
