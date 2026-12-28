import { eq, sql } from "drizzle-orm";
import { emptyInputTextOf } from "../conversations/index.ts";
import { emptyHandoffWordsOfSession } from "../handoffs/index.ts";
import { slackOutbox, taskThreadMirrors } from "../schema.ts";
import type { SessionPurgeParticipation } from "../sessions/index.ts";
import { bookPostRemovals } from "./post-removals.ts";

/**
 * Slack's part in the purge of a session: the lines it sent or was to send
 * for the session, which hold their text, and the pointers other threads
 * kept to it go; the text an old web input copied from one of its turns, and
 * what it and another agent wrote each other over handed work, is emptied.
 * Its notices still up in Slack are booked to be taken down, by where they are
 * alone, so Slack neither holds the purge up nor fails it.
 * Its links stay, which hold no text.
 */
export const slackSessionPurgeParticipation: SessionPurgeParticipation = {
  async clear(tx, session) {
    await bookPostRemovals(tx, sql`o.session_id = ${session.sessionId}::uuid`);
    const lines = await tx
      .delete(slackOutbox)
      .where(eq(slackOutbox.sessionId, session.sessionId))
      .returning({ id: slackOutbox.id });
    const mirrors = await tx
      .delete(taskThreadMirrors)
      .where(eq(taskThreadMirrors.sessionId, session.sessionId))
      .returning({ id: taskThreadMirrors.id });
    const inputs = await emptyInputTextOf(tx, session.turnIds);
    const words = await emptyHandoffWordsOfSession(tx, session.sessionId);
    return lines.length + mirrors.length + inputs + words;
  },
};
