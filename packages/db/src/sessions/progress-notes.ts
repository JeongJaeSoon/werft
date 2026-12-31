import type { ProgressNoteText } from "@werft-ai/contracts";
import type { ProgressNoteStore } from "@werft-ai/platform";
import { maskForReader, storable } from "@werft-ai/system";
import { and, desc, eq, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  attempts,
  sessionProgressNotes as notes,
  sessions,
  turns,
} from "../schema.ts";
import { wakeSlack } from "../slack-wake.ts";

/**
 * What `plan` begins with when it holds the note's steps: an agent's words are
 * trimmed, so none begin so. An earlier release shows `now` and never a `plan`
 * beside it, so it reads the row as a note of its own.
 */
const STEPS_MARK = "\n";

/** The note as its row's words tell it. */
export const storedProgressNote = (row: ProgressNoteText): ProgressNoteText =>
  row.plan?.startsWith(STEPS_MARK)
    ? { ...row, steps: JSON.parse(row.plan), plan: null }
    : row;

/** Whether the attempt still is the worker the session has. */
async function holdsSession(
  tx: Database,
  { sessionId, attemptId }: { sessionId: string; attemptId: string },
): Promise<boolean> {
  const [held] = await tx
    .select({ id: sessions.id })
    .from(sessions)
    .innerJoin(attempts, eq(attempts.executionId, sessions.executionId))
    .where(
      and(
        eq(sessions.id, sessionId),
        eq(sessions.admissionState, "active"),
        eq(attempts.id, attemptId),
      ),
    );
  return held !== undefined;
}

export function createPostgresProgressNoteStore(
  db: Database,
): ProgressNoteStore {
  return {
    write: (call, note) =>
      db.transaction(async (tx) => {
        // Held to the commit, so a turn that ends meanwhile ends after it.
        const [turn] = await tx
          .select({
            sequence: turns.sequence,
            status: turns.status,
            endedAt: turns.endedAt,
          })
          .from(turns)
          .where(
            and(
              eq(turns.sessionId, call.sessionId),
              eq(turns.attemptId, call.attemptId),
            ),
          )
          .orderBy(desc(turns.sequence))
          .limit(1)
          .for("share");
        if (turn === undefined) return false;
        // Between turns the engine tells of the work the last one left.
        if (
          turn.status !== "running" &&
          (turn.endedAt === null || !(await holdsSession(tx, call)))
        ) {
          return false;
        }
        // Throws for a note that could not be checked, which leaves the last
        // one: the agent is told and writes it again.
        const { steps, ...words } = maskForReader(
          // The steps are stored as JSON, whose escapes hide from this write
          // the characters the outbox's jsonb would refuse.
          JSON.parse(JSON.stringify(note), storable) as ProgressNoteText,
        );
        const said =
          steps === undefined
            ? words
            : { ...words, plan: STEPS_MARK + JSON.stringify(steps) };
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
  return note === undefined ? null : { ...note, ...storedProgressNote(note) };
}
