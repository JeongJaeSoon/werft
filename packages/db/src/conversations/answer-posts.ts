import {
  EMPTY_SOURCE_SET,
  placeSource,
  type SourceKey,
  sourceSetOf,
  storedSourceSet,
  turnSources,
  withDirectSources,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { agentIdOfRelease } from "../agents/index.ts";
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
 * each is kept, and the files on it are theirs to read. One held to be judged
 * is that turn's from here on, so its own event finds it taken and it is no
 * later turn's input too.
 */
export async function nameAnswerPosts(
  tx: Database,
  asked: { workspaceId: string; sessionId: string; turnRowId: number },
  posts: readonly AnswerPost[],
): Promise<void> {
  await recordSlackPostAuthors(tx, asked.workspaceId, posts);
  for (const { place } of posts) {
    await tx.execute(sql`
      UPDATE conversation_inputs i SET turn_id = ${asked.turnRowId}::bigint,
        body = NULL, buffer_expires_at = NULL
      WHERE i.agent_id = (
          SELECT ${agentIdOfRelease(sql`s.agent_release_id`)} FROM sessions s
          WHERE s.id = ${asked.sessionId}::uuid)
        AND i.slack_team_id = ${place.teamId}
        AND i.slack_channel_id = ${place.channelId} AND i.slack_ts = ${place.ts}
        AND i.buffer_expires_at IS NOT NULL AND i.turn_id IS NULL
        AND i.judgment_batch_id IS NULL AND EXISTS (
          SELECT 1 FROM conversation_judgments j
          WHERE j.input_id = i.id AND j.grade = 'm1_to_task')`);
  }
  await addTurnSources(
    tx,
    asked,
    posts.map(({ place }) => placeSource(place)),
  );
}

/**
 * Adds what a turn was given to its sources, and to what later ones hold.
 * `cut`: it came from more than `keys`.
 */
export const addTurnSources = (
  tx: Database,
  turn: { sessionId: string; turnRowId: number },
  keys: readonly SourceKey[],
  cut = false,
): Promise<void> =>
  nameTurnSourcesFrom(tx, turn, (stored, turnRowId) => {
    const held = sourceSetOf(stored);
    const set = { ...held, overflow: held.overflow || cut };
    return storedSourceSet(
      turnRowId === turn.turnRowId
        ? withDirectSources(set, keys)
        : turnSources({
            direct: set.direct,
            earlier: [{ ...set, direct: [...keys] }],
          }),
    );
  });
