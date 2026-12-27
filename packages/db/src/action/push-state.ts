import { eq, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sessionPushes, sessions } from "../schema.ts";

export type PushRow = typeof sessionPushes.$inferSelect;

/**
 * When its sender last said it was sending. A row an earlier version wrote
 * has only when it was sent.
 */
const lastHeard = sql`coalesce(${sessionPushes.sendingAt}, ${sessionPushes.sentAt})`;

/**
 * Whether the platform may still be sending it. However long that takes, its
 * sender says so many times over in these minutes (session-push.ts).
 */
export const mayBeSending = sql<boolean>`(${sessionPushes.state} = 'sent' AND ${lastHeard} > now() - interval '5 minutes')`;

/** Its end is not known, and nothing may still be sending it. */
export const answerLost = sql<boolean>`(${sessionPushes.state} = 'sent' AND ${lastHeard} <= now() - interval '5 minutes')`;

/**
 * Its sender was told after its end was written that GitHub took it. What the
 * ref holds by now may be something else, so GitHub is asked that first.
 */
export const TAKEN_UNCONFIRMED = "unconfirmed";
export const takenUnconfirmed = sql<boolean>`coalesce(${sessionPushes.laterAnswer} = 'unconfirmed', false)`;

/**
 * How it ended by the best that is known: GitHub's own answer, where that came
 * after an end had been written and says otherwise.
 */
export const knownState = sql<string>`coalesce(nullif(${sessionPushes.laterAnswer}, 'unconfirmed'), ${sessionPushes.state})`;

/** The push, its session's row held first as every writer of both does. */
export async function heldPush(
  tx: Database,
  pushId: string,
): Promise<PushRow | null> {
  const [at] = await tx
    .select({ sessionId: sessionPushes.sessionId })
    .from(sessionPushes)
    .where(eq(sessionPushes.id, pushId));
  if (at === undefined) return null;
  await tx
    .select({ id: sessions.id })
    .from(sessions)
    .where(eq(sessions.id, at.sessionId))
    .for("update");
  const [row] = await tx
    .select()
    .from(sessionPushes)
    .where(eq(sessionPushes.id, pushId))
    .for("update");
  return row ?? null;
}
