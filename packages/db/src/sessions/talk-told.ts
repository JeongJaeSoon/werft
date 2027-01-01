import { earlierWorkText } from "@werft-ai/platform";
import { and, eq, inArray, type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { hiddenSessions, turns } from "../schema.ts";
import type { SessionRow } from "./fence.ts";
import type { SessionSourceParticipation } from "./source-participation.ts";

/**
 * The talk before the message that began the session, for an input whose
 * engine holds nothing of the session yet, without what is hidden now: its
 * words where a message they are of is, the earlier threads that are, and the
 * files that passed through one. Null where there is none left, or a message
 * it is of was deleted.
 */
export async function talkToldFirst(
  tx: Database,
  sources: Pick<
    SessionSourceParticipation,
    "directSourceDeletedAt" | "directSourceHidden"
  >,
  session: SessionRow,
): Promise<string | null> {
  const workspaceId = sql`${session.workspaceId}::uuid`;
  const [first] = await tx
    .select({
      talk: turns.talkBefore,
      wordsHidden: sql<boolean>`${sources.directSourceHidden(sql`${turns.talkBefore}`, workspaceId)}`,
    })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, session.id),
        eq(turns.sequence, 1),
        sql`${sources.directSourceDeletedAt(sql`${turns.talkBefore}`, workspaceId)} IS NULL`,
      ),
    );
  if (!first?.talk) return null;
  const { text, earlier = [] } = first.talk;
  const ids = earlier.flatMap(({ session_id, files = [] }) => [
    session_id,
    ...files.flatMap(({ from_session_ids }) => from_session_ids),
  ]);
  const hidden =
    ids.length === 0
      ? []
      : await tx
          .select({ id: hiddenSessions.sessionId })
          .from(hiddenSessions)
          .where(inArray(hiddenSessions.sessionId, ids));
  const shown = (from: string) => hidden.every(({ id }) => id !== from);
  const told = earlierWorkText(
    earlier
      .filter(({ session_id }) => shown(session_id))
      .map(({ files = [], ...thread }) => ({
        ...thread,
        files: files.filter((file) => file.from_session_ids.every(shown)),
      })),
  );
  return (
    [first.wordsHidden ? "" : text, told].filter(Boolean).join("\n\n") || null
  );
}

/**
 * Empties the talk that the sessions `sessions` names began with, where one of
 * the messages it is of is among `inputs`, by id, or `posts`, by its Slack
 * team, channel and time. The names of the messages stay: what the session may
 * give out still depends on them.
 */
export async function emptyTalkTold(
  tx: Database,
  of: { sessions: SQL; inputs: SQL; posts: SQL },
): Promise<void> {
  await tx.execute(sql`
    UPDATE turns t SET talk_before = t.talk_before || '{"text": ""}'::jsonb
    WHERE t.session_id IN (${of.sessions}) AND t.talk_before ->> 'text' <> ''
      AND EXISTS (
        SELECT 1 FROM jsonb_array_elements(t.talk_before -> 'direct') k
        WHERE (k.value ->> 'input_id')::uuid IN (${of.inputs})
          OR (k.value ->> 'team_id', k.value ->> 'channel_id',
            k.value ->> 'ts') IN (${of.posts}))`);
}
