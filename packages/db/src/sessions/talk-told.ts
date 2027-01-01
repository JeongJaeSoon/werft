import { earlierWorkText } from "@werft-ai/platform";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { hiddenSessions, turns } from "../schema.ts";
import type { SessionRow } from "./fence.ts";
import type { SessionSourceParticipation } from "./source-participation.ts";

/**
 * The talk before the message that began the session, for an input whose
 * engine holds nothing of the session yet, without the earlier threads that
 * are hidden now; null where there is none, or a message it is of was deleted.
 */
export async function talkToldFirst(
  tx: Database,
  sources: Pick<SessionSourceParticipation, "directSourceDeletedAt">,
  session: SessionRow,
): Promise<string | null> {
  const [first] = await tx
    .select({ talk: turns.talkBefore })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, session.id),
        eq(turns.sequence, 1),
        sql`${sources.directSourceDeletedAt(sql`${turns.talkBefore}`, sql`${session.workspaceId}::uuid`)} IS NULL`,
      ),
    );
  if (!first?.talk) return null;
  const { text, earlier = [] } = first.talk;
  const ids = earlier.map(({ session_id }) => session_id);
  const hidden =
    ids.length === 0
      ? []
      : await tx
          .select({ id: hiddenSessions.sessionId })
          .from(hiddenSessions)
          .where(inArray(hiddenSessions.sessionId, ids));
  const told = earlierWorkText(
    earlier.filter(({ session_id }) =>
      hidden.every(({ id }) => id !== session_id),
    ),
  );
  return [text, told].filter(Boolean).join("\n\n") || null;
}
