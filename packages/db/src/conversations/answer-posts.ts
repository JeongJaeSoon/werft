import {
  EMPTY_SOURCE_SET,
  placeSource,
  sourceSetOf,
  storedSourceSet,
  turnSources,
  withDirectSources,
} from "@werft-ai/platform";
import type { Database } from "../queries.ts";
import { type AnswerPost, nameTurnSourcesFrom } from "../sessions/index.ts";
import { recordSlackPostAuthors } from "../surface/index.ts";
import { lockedDeletedSource } from "./deleted-sources.ts";

/** Whether a post an answer was written in was deleted since. */
export async function answerPostDeleted(
  tx: Database,
  workspaceId: string | null,
  posts: readonly AnswerPost[],
): Promise<boolean> {
  if (posts.length === 0) return false;
  if (workspaceId === null) return true;
  const direct = posts.map(({ place }) => placeSource(place));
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
 * asked, and of the turns after it, as if each had come with them: who wrote
 * each is kept, and the files on it are theirs to read.
 */
export async function nameAnswerPosts(
  tx: Database,
  asked: { workspaceId: string; sessionId: string; turnRowId: number },
  posts: readonly AnswerPost[],
): Promise<void> {
  await recordSlackPostAuthors(tx, asked.workspaceId, posts);
  const keys = posts.map(({ place }) => placeSource(place));
  await nameTurnSourcesFrom(tx, asked, (stored, turnRowId) => {
    const set = sourceSetOf(stored);
    return storedSourceSet(
      turnRowId === asked.turnRowId
        ? withDirectSources(set, keys)
        : turnSources({
            direct: set.direct,
            earlier: [{ ...set, direct: keys }],
          }),
    );
  });
}
