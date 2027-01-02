import { eq, sql } from "drizzle-orm";
import { emptyInputTextOf } from "../conversations/index.ts";
import { emptyHandoffWordsOfSession } from "../handoffs/index.ts";
import { slackOutbox, taskThreadMirrors } from "../schema.ts";
import type { SessionPurgeParticipation } from "../sessions/index.ts";
import { keepFileOrigins } from "./file-origins.ts";
import { bookPostRemovals } from "./post-removals.ts";
import { routineRowsOf } from "./routine-digest-rows.ts";
import { unusedDeletions } from "./unused-deletions.ts";
import { unusedHeard } from "./unused-heard.ts";

/**
 * Slack's part in the purge of a session. First, what the sessions that go on
 * from it have to know of the messages it came of. Then its notices still up
 * in Slack are booked to be taken down, by where they are alone, so Slack
 * neither holds the purge up nor fails it. The lines it sent or was to send
 * for the session, or that tell of its routine runs, which hold their text,
 * and the pointers other threads kept to it go; the text an old web input
 * copied from one of its turns, and what it and another agent wrote each other
 * over handed work, is emptied. Its links stay, which hold no text.
 */
export const slackSessionPurgeParticipation: SessionPurgeParticipation = {
  heard: unusedHeard,
  async begin(tx, sessionId) {
    await unusedDeletions.begun(tx, sessionId);
    await keepFileOrigins(tx, sessionId);
  },
  purged: (tx, sessionId) => unusedDeletions.purged(tx, sessionId),
  async clear(tx, session) {
    const ofRuns = sql`ANY(${`{${(await routineRowsOf(tx, session.sessionId)).join(",")}}`}::uuid[])`;
    await bookPostRemovals(
      tx,
      sql`(o.session_id = ${session.sessionId}::uuid OR o.id = ${ofRuns})`,
    );
    const lines = await tx
      .delete(slackOutbox)
      .where(eq(slackOutbox.sessionId, session.sessionId))
      .returning({ id: slackOutbox.id });
    const told = await tx
      .delete(slackOutbox)
      .where(sql`${slackOutbox.id} = ${ofRuns}`)
      .returning({ id: slackOutbox.id });
    const mirrors = await tx
      .delete(taskThreadMirrors)
      .where(eq(taskThreadMirrors.sessionId, session.sessionId))
      .returning({ id: taskThreadMirrors.id });
    const inputs = await emptyInputTextOf(tx, session.turnIds);
    const words = await emptyHandoffWordsOfSession(tx, session.sessionId);
    return lines.length + told.length + mirrors.length + inputs + words;
  },
};
