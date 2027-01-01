import { and, eq, type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { turns } from "../schema.ts";
import type { SessionRow } from "./fence.ts";
import type { SessionSourceParticipation } from "./source-participation.ts";

/**
 * The talk before the message that began the session, for an input whose
 * engine holds nothing of the session yet; null where there is none, or a
 * message it is of was deleted.
 */
export async function talkToldFirst(
  tx: Database,
  sources: Pick<SessionSourceParticipation, "directSourceDeletedAt">,
  session: SessionRow,
): Promise<string | null> {
  const [first] = await tx
    .select({ talk: turns.talkBefore })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, session.id),
        eq(turns.sequence, 1),
        sql`${sources.directSourceDeletedAt(sql`${turns.talkBefore}`, sql`${session.workspaceId}::uuid`)} IS NULL`,
      ),
    );
  return first?.talk?.text || null;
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
