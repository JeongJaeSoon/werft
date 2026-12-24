import {
  EMPTY_SOURCE_SET,
  placeSource,
  sourceSetOf,
  storedSourceSet,
  turnSources,
  withDirectSources,
} from "@werft-ai/platform";
import { eq, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { turns } from "../schema.ts";
import type { SourceMessage } from "../sessions/index.ts";
import { lockedDeletedSource } from "./deleted-sources.ts";

/** Whether a post an answer was written in was deleted since. */
export async function answerPostDeleted(
  tx: Database,
  workspaceId: string | null,
  posts: readonly SourceMessage[],
): Promise<boolean> {
  if (posts.length === 0) return false;
  if (workspaceId === null) return true;
  const direct = posts.map(placeSource);
  const deleted = await lockedDeletedSource(tx, {
    workspaceId,
    sessionId: null,
    sources: storedSourceSet({ ...EMPTY_SOURCE_SET, direct }),
    throughTurn: null,
  });
  return deleted !== null;
}

/**
 * Names the posts an answer was written in among the sources of the turn that
 * asked, and of the turns after it, as if each had come with them.
 */
export async function nameAnswerPosts(
  tx: Database,
  asked: { sessionId: string; turnRowId: number },
  posts: readonly SourceMessage[],
): Promise<void> {
  const keys = posts.map(placeSource);
  const rows = await tx
    .select({ id: turns.id, sources: turns.sources })
    .from(turns)
    .where(
      sql`${turns.sessionId} = ${asked.sessionId}::uuid AND ${turns.id} >= ${asked.turnRowId}`,
    );
  for (const row of rows) {
    const set = sourceSetOf(row.sources);
    const named =
      row.id === asked.turnRowId
        ? withDirectSources(set, keys)
        : turnSources({
            direct: set.direct,
            earlier: [{ ...set, direct: keys }],
          });
    await tx
      .update(turns)
      .set({ sources: storedSourceSet(named) })
      .where(eq(turns.id, row.id));
  }
}
