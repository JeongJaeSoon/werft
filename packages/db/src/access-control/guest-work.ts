import { eq, inArray } from "drizzle-orm";
import { UUID } from "../control-shared.ts";
import { readEach } from "../one-read.ts";
import type { Database } from "../queries.ts";
import { sessions, turns } from "../schema.ts";
import { rootOf, turnRequesterKindOf } from "../sessions/index.ts";

/** Who asked for the session's turns, each once. */
const askedIn = readEach(
  async (db, asked: [ownerId: string, sessionId: string][]) => {
    const rows = await db
      .selectDistinct({
        ownerId: sessions.ownerId,
        sessionId: sessions.id,
        workspaceId: sessions.workspaceId,
        requesterKind: turns.requesterKind,
        requesterId: turns.requesterId,
        requesterAuth: turns.requesterAuth,
      })
      .from(turns)
      .innerJoin(sessions, eq(sessions.id, turns.sessionId))
      .where(
        inArray(
          sessions.id,
          asked.map(([, session]) => session),
        ),
      );
    return asked.map(([ownerId, sessionId]) =>
      rows.filter(
        (row) => row.ownerId === ownerId && row.sessionId === sessionId,
      ),
    );
  },
);

/** SessionShareStore.guestsAlone. */
export async function guestsAlone(
  db: Database,
  ownerId: string,
  sessionId: string,
): Promise<boolean> {
  if (!UUID.test(sessionId)) return false;
  let known = false;
  for (const turn of await askedIn(db, ownerId, sessionId.toLowerCase())) {
    // The agent's own turn goes on from one before it, counted by itself.
    if (turn.requesterKind === "agent" && rootOf(turn.requesterAuth) === null) {
      continue;
    }
    // One who cannot be told may be a member.
    if ((await turnRequesterKindOf(db, turn.workspaceId, turn)) !== "guest") {
      return false;
    }
    known = true;
  }
  return known;
}
