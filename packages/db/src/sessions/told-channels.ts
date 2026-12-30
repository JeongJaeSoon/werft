import { and, eq } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sessions, turns } from "../schema.ts";
import { turnStopped } from "./turn-stopped.ts";

type ChannelOf = (conversationId: string) => Promise<string | null>;

const held = async (tx: Database, sessionId: string) => {
  const [session] = await tx
    .select()
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .for("update");
  return session;
};

/**
 * Closes to guests a session told what was said in `channels`, beside those it
 * was told of before; null when which is not known.
 */
async function close(
  tx: Database,
  session: typeof sessions.$inferSelect,
  channels: readonly string[] | null,
): Promise<void> {
  const unknown =
    channels === null ||
    (session.closedToGuests && session.toldChannelIds === null);
  await tx
    .update(sessions)
    .set({
      closedToGuests: true,
      toldChannelIds: unknown
        ? null
        : [...new Set([...(session.toldChannelIds ?? []), ...channels])],
    })
    .where(eq(sessions.id, session.id));
}

/** Of `channels`, those that are not the session's own. */
async function elsewhereOf(
  session: typeof sessions.$inferSelect,
  channels: readonly string[] | null,
  channelOf: ChannelOf,
): Promise<string[] | null> {
  const own =
    session.parentConversationId === null
      ? null
      : await channelOf(session.parentConversationId);
  return channels?.filter((channel) => channel !== own) ?? null;
}

/**
 * Closes the session to guests as one told what is closed to them and was said
 * in `channels`, whichever of its turns takes it, or none yet.
 */
export async function closeToldSession(
  tx: Database,
  sessionId: string,
  channels: readonly string[] | null,
  channelOf: ChannelOf,
): Promise<void> {
  const session = await held(tx, sessionId);
  if (session === undefined) return;
  await close(tx, session, await elsewhereOf(session, channels, channelOf));
}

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
  channelOf: ChannelOf,
): Promise<number | null> {
  const session = await held(tx, sessionId);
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
  const elsewhere = await elsewhereOf(session, channels, channelOf);
  if (closed || elsewhere?.length !== 0) await close(tx, session, elsewhere);
  return turn.id;
}
