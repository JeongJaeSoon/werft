import type { ConversationTurnId } from "@werft-ai/contracts";
import type {
  ConversationRepositoryReadTool,
  RepositoryReadLocation,
  RepositoryReadOutcome,
} from "@werft-ai/contracts/repository-reads";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { conversationRepositoryReadTallies } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";

/** The places a turn read, first read first; none for a turn that read none. */
export async function turnRepositoryReads(
  db: Database,
  turnId: ConversationTurnId,
) {
  const rows = rowsOf<{
    kind: string;
    repository: string;
    path: string | null;
    number: number | string | null;
    commit_sha: string | null;
    read_at: Date | string;
  }>(
    await db.execute(sql`
      SELECT kind, repository, path, number, commit_sha, read_at
      FROM conversation_turn_repository_reads
      WHERE turn_id = ${turnId}::uuid
      ORDER BY read_at, kind, repository, path, number, commit_sha`),
  );
  return rows.map((row) => ({
    kind: row.kind,
    repository: row.repository,
    path: row.path,
    number: row.number === null ? null : Number(row.number),
    commit: row.commit_sha,
    read_at: new Date(row.read_at).toISOString(),
  }));
}

export function readRepositoryReadTallies(db: Database) {
  const { tool, outcome, count } = conversationRepositoryReadTallies;
  return db
    .select({ tool, outcome, count })
    .from(conversationRepositoryReadTallies)
    .orderBy(tool, outcome);
}

/** Counts one repository read by its tool and what it came to. */
export async function tallyRepositoryRead(
  db: Database,
  tool: ConversationRepositoryReadTool,
  outcome: RepositoryReadOutcome,
): Promise<void> {
  await db.execute(sql`
    INSERT INTO conversation_repository_read_tallies (tool, outcome, count)
    VALUES (${tool}, ${outcome}, 1)
    ON CONFLICT (tool, outcome) DO UPDATE
    SET count = conversation_repository_read_tallies.count + 1`);
}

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
