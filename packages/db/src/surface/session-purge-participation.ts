import { eq } from "drizzle-orm";
import { emptyInputTextOf } from "../conversations/index.ts";
import { slackOutbox, taskThreadMirrors } from "../schema.ts";
import type { SessionPurgeParticipation } from "../sessions/index.ts";

/**
 * Slack's part in the purge of a session: the lines it sent or was to send
 * for the session, which hold their text, and the pointers other threads
 * kept to it go; the text an old web input copied from one of its turns is
 * emptied. Its links stay, which hold no text.
 */
export const slackSessionPurgeParticipation: SessionPurgeParticipation = {
  async purge(tx, session) {
    const lines = await tx
      .delete(slackOutbox)
      .where(eq(slackOutbox.sessionId, session.sessionId))
      .returning({ id: slackOutbox.id });
    const mirrors = await tx
      .delete(taskThreadMirrors)
      .where(eq(taskThreadMirrors.sessionId, session.sessionId))
      .returning({ id: taskThreadMirrors.id });
    const inputs = await emptyInputTextOf(tx, session.turnIds);
    return lines.length + mirrors.length + inputs;
  },
};
