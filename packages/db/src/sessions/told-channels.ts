import { and, eq } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sessions, turns } from "../schema.ts";
import { turnStopped } from "./turn-stopped.ts";

/**
 * Keeps that the attempt's running turn is told what was said in `channels`,
 * null when which is not known: from then on its words go only where those
 * could be read, as of a session started with such words. Its own channel's
 * are nothing new there. Told what is `closed` to guests, the session is too,
 * whichever channels it was said in, if any; told what `staysPrivate`, it does
 * too. The turn's row; null, and nothing kept, once it is over.
 */
export async function tellRunningSession(
  tx: Database,
  { sessionId, attemptId }: { sessionId: string; attemptId: string },
  {
    channels,
    closed,
    staysPrivate,
  }: {
    channels: readonly string[] | null;
    closed: boolean;
    staysPrivate: boolean;
  },
  channelOf: (conversationId: string) => Promise<string | null>,
): Promise<number | null> {
  const [session] = await tx
    .select()
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .for("update");
  const [turn] = await tx
    .select()
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, sessionId),
        eq(turns.attemptId, attemptId),
        eq(turns.status, "running"),
      ),
    );
  if (!session || !turn || (await turnStopped(tx, session, turn))) return null;
  if (staysPrivate && !session.staysPrivate) {
    await tx
      .update(sessions)
      .set({ staysPrivate: true })
      .where(eq(sessions.id, sessionId));
  }
  const own =
    session.parentConversationId === null
      ? null
      : await channelOf(session.parentConversationId);
  const elsewhere = channels?.filter((channel) => channel !== own) ?? null;
  if (!closed && elsewhere?.length === 0) return turn.id;
  const unknown =
    elsewhere === null ||
    (session.closedToGuests && session.toldChannelIds === null);
  await tx
    .update(sessions)
    .set({
      closedToGuests: true,
      toldChannelIds: unknown
        ? null
        : [...new Set([...(session.toldChannelIds ?? []), ...elsewhere])],
    })
    .where(eq(sessions.id, sessionId));
  return turn.id;
}
