import type { ToldTalk } from "@werft-ai/platform";
import { and, eq, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { turns } from "../schema.ts";
import type { SessionRow } from "./fence.ts";
import type { SessionSourceParticipation } from "./source-participation.ts";

/**
 * The talk before the message that began the session, for an input whose
 * engine holds nothing of the session yet; null where there is none, or a
 * message it is of was deleted.
 */
export async function talkToldFirst(
  tx: Database,
  sources: Pick<SessionSourceParticipation, "directSourceDeletedAt">,
  session: SessionRow,
): Promise<ToldTalk["text"] | null> {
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
  return first?.talk?.text ?? null;
}
