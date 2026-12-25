import { and, eq } from "drizzle-orm";
import { UUID } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import { sessions, turns } from "../schema.ts";
import { rootOf, turnRequesterKindOf } from "../sessions/index.ts";

/** SessionShareStore.guestsAlone. */
export async function guestsAlone(
  db: Database,
  ownerId: string,
  sessionId: string,
): Promise<boolean> {
  if (!UUID.test(sessionId)) return false;
  const asked = await db
    .selectDistinct({
      workspaceId: sessions.workspaceId,
      requesterKind: turns.requesterKind,
      requesterId: turns.requesterId,
      requesterAuth: turns.requesterAuth,
    })
    .from(turns)
    .innerJoin(sessions, eq(sessions.id, turns.sessionId))
    .where(
      and(
        eq(sessions.ownerId, ownerId),
        eq(sessions.id, sessionId.toLowerCase()),
      ),
    );
  let known = false;
  for (const turn of asked) {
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
