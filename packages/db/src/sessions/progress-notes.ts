import type { ProgressNoteText } from "@werft-ai/contracts";
import type { ProgressNoteStore } from "@werft-ai/platform";
import { maskForReader } from "@werft-ai/system";
import { and, eq, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sessionProgressNotes as notes, turns } from "../schema.ts";
import { wakeSlack } from "../slack-wake.ts";

export function createPostgresProgressNoteStore(
  db: Database,
): ProgressNoteStore {
  return {
    write: (call, note) =>
      db.transaction(async (tx) => {
        // Held to the commit, so a turn that ends meanwhile ends after it.
        const [turn] = await tx
          .select({ sequence: turns.sequence })
          .from(turns)
          .where(
            and(
              eq(turns.sessionId, call.sessionId),
              eq(turns.attemptId, call.attemptId),
              eq(turns.status, "running"),
            ),
          )
          .for("share");
        if (turn === undefined) return false;
        // Throws for a note that could not be checked, which leaves the last
        // one: the agent is told and writes it again.
        const said: ProgressNoteText = maskForReader({
          plan: note.plan,
          now: note.now,
          changed: note.changed,
          learned: note.learned,
          blockedOn: note.blockedOn,
        });
        const written = await tx
          .insert(notes)
          .values({
            sessionId: call.sessionId,
            turnSequence: turn.sequence,
            ...said,
          })
          .onConflictDoUpdate({
            target: notes.sessionId,
            set: {
              ...said,
              turnSequence: turn.sequence,
              revision: sql`${notes.revision} + 1`,
              updatedAt: sql`clock_timestamp()`,
            },
            // The same note again is no news: the post keeps its time.
            setWhere: sql`(${notes.plan}, ${notes.now}, ${notes.changed}, ${notes.learned}, ${notes.blockedOn})
              IS DISTINCT FROM (excluded.plan, excluded.now, excluded.changed, excluded.learned, excluded.blocked_on)`,
          })
          .returning({ revision: notes.revision });
        if (written.length > 0) await wakeSlack(tx, "outbox");
        return true;
      }),
  };
}

export type StoredProgressNote = ProgressNoteText & { updatedAt: Date };

/** What the session's agent last said of its work, or null. */
export async function progressNoteOf(
  db: Database,
  sessionId: string,
): Promise<StoredProgressNote | null> {
  const [note] = await db
    .select({
      plan: notes.plan,
      now: notes.now,
      changed: notes.changed,
      learned: notes.learned,
      blockedOn: notes.blockedOn,
      updatedAt: notes.updatedAt,
    })
    .from(notes)
    .where(eq(notes.sessionId, sessionId));
  return note ?? null;
}
