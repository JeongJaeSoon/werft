import type { ConversationTurnId } from "@werft-ai/contracts";
import type { RepositoryReadLocation } from "@werft-ai/contracts/repository-reads";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

/**
 * Records a place in a repository a turn read, before what was read is
 * handed on. `turn_ended`: the turn has a decision, or is gone, so nothing
 * is recorded and the read is not handed on. A place read before is
 * `recorded` and stays as first read.
 */
export function recordTurnRepositoryRead(
  db: Database,
  input: { turnId: ConversationTurnId; place: RepositoryReadLocation },
): Promise<"recorded" | "turn_ended"> {
  const { turnId, place } = input;
  return db.transaction(async (tx) => {
    // A share lock waits on a turn's end under way and holds its end off
    // until the row is in: one that ended while this waited reads as ended.
    const running = rowsOf(
      await tx.execute(sql`
        SELECT 1 FROM conversation_turns
        WHERE id = ${turnId}::uuid AND origin = 'm2' AND state = 'running'
        FOR SHARE`),
    );
    if (running.length === 0) return "turn_ended";
    await tx.execute(sql`
      INSERT INTO conversation_turn_repository_reads
        (turn_id, repository, kind, path, number, commit_sha)
      VALUES (${turnId}::uuid, ${place.repository}, ${place.kind},
        ${place.path}, ${place.number}, ${place.commit})
      ON CONFLICT DO NOTHING`);
    return "recorded";
  });
}
