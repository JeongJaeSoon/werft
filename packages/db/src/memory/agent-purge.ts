import type {
  AgentMemoryPurgeRecord,
  DeletionRecords,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { dbNow } from "../db-clock.ts";
import {
  claimDeletionRecord,
  holdDeletionRecord,
  madeBy,
} from "../deletion-records.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { tellMemoryDeleted } from "./delete-again.ts";
import { lockFolder } from "./folder.ts";

type AgentRef = { workspaceId: string; agentId: string };

/**
 * Deletes all an agent has in its memory, under its folder's lock: the files,
 * which take their revisions, index lines, moves and what was made from them
 * along, and the rows that name files beside them. `upTo` keeps what is from
 * after it. The folders stay: they hold no words, and who may read a past
 * session is judged by the ones it read.
 */
async function deleteAll(
  tx: Database,
  { workspaceId, agentId }: AgentRef,
  upTo?: string,
): Promise<{ files: number; rows: number }> {
  const sessions = sql`(SELECT s.id FROM sessions s
    JOIN agent_releases r ON r.id = s.agent_release_id
    WHERE r.agent_id = ${agentId}::uuid AND s.workspace_id = ${workspaceId}::uuid)`;
  const ofAgent = sql`workspace_id = ${workspaceId}::uuid AND agent_id = ${agentId}::uuid`;
  const made = madeBy("created_at", upTo);
  const count = async (gone: SQL) => rowsOf(await tx.execute(gone)).length;
  const files = rowsOf<{ state: string }>(
    await tx.execute(
      sql`DELETE FROM memory_documents WHERE ${ofAgent} ${made} RETURNING state`,
    ),
  );
  const beside =
    (await count(
      sql`DELETE FROM memory_harvest_refusals WHERE ${ofAgent} ${madeBy("first_at", upTo)} RETURNING 1`,
    )) +
    (await count(
      sql`DELETE FROM memory_harvest_answers WHERE session_id IN ${sessions} ${made} RETURNING 1`,
    )) +
    (await count(
      sql`DELETE FROM memory_dropped_paths WHERE session_id IN ${sessions} ${made} RETURNING 1`,
    )) +
    (await count(
      sql`DELETE FROM memory_unsaved_files WHERE session_id IN ${sessions} ${made} RETURNING 1`,
    )) +
    (await count(
      sql`DELETE FROM memory_mounts WHERE attempt_id IN (SELECT a.id FROM attempts a WHERE a.session_id IN ${sessions}) ${made} RETURNING 1`,
    ));
  return {
    // One the agent had deleted itself still had its text, and is not counted.
    files: files.filter(({ state }) => state !== "deleted").length,
    rows: files.length + beside,
  };
}

/**
 * The memory's part in an agent's deletion, in its transaction. Answers how
 * many files it deleted. The record is held, not written: an object store
 * that is away does not keep an agent from being deleted.
 */
export async function purgeAgentMemory(
  tx: Database,
  records: DeletionRecords,
  agent: AgentRef,
): Promise<number> {
  const { files, rows } = await deleteAll(tx, agent);
  if (rows > 0) await holdPurge(tx, records, agent, await dbNow(tx));
  return files;
}

const holdPurge = (
  tx: Database,
  records: DeletionRecords,
  { workspaceId, agentId }: AgentRef,
  at: Date,
) =>
  holdDeletionRecord(tx, records, {
    workspace_id: workspaceId,
    kind: "agent_memory_purged",
    at,
    agent_id: agentId,
  });

/**
 * Carries the deletion out in a restored database, where the agent may be
 * there again: what it wrote after the restore stays. False when it was
 * already.
 */
export function purgeAgentMemoryAgain(
  db: Database,
  record: AgentMemoryPurgeRecord,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    if (!(await claimDeletionRecord(tx, record))) return false;
    await lockFolder(tx, record.agent_id);
    const agent = {
      workspaceId: record.workspace_id,
      agentId: record.agent_id,
    };
    const { files, rows } = await deleteAll(tx, agent, record.at);
    if (rows > 0) await tellDeleted(tx, agent, record.at, files);
    return true;
  });
}

const tellDeleted = (
  tx: Database,
  agent: AgentRef,
  deletedAt: string,
  files: number,
) =>
  tellMemoryDeleted(tx, agent, {
    deletion: "agent_memory_purged",
    deleted_at: deletedAt,
    memory_files: files,
  });

/**
 * Deletes what is left of the memory of agents an earlier release deleted,
 * each agent in a transaction of its own: a pass cut short leaves the next
 * start the rest, and one that finds nothing left writes nothing. Answers how
 * many agents had any.
 */
export async function purgeMemoryOfDeletedAgents(
  db: Database,
  records: DeletionRecords,
): Promise<number> {
  const left = rowsOf<{ workspace_id: string; id: string }>(
    await db.execute(sql`
      WITH gone AS MATERIALIZED (
        SELECT id, workspace_id FROM agents WHERE deleted_at IS NOT NULL
      ), theirs AS MATERIALIZED (
        SELECT s.id, g.id AS agent_id FROM gone g
        JOIN agent_releases r ON r.agent_id = g.id
        JOIN sessions s ON s.agent_release_id = r.id
          AND s.workspace_id = g.workspace_id
      )
      SELECT g.workspace_id::text AS workspace_id, g.id::text AS id
      FROM gone g
      WHERE g.id IN (
        SELECT agent_id FROM memory_documents
        UNION SELECT agent_id FROM memory_harvest_refusals
        UNION SELECT t.agent_id FROM theirs t
          JOIN memory_harvest_answers a ON a.session_id = t.id
        UNION SELECT t.agent_id FROM theirs t
          JOIN memory_dropped_paths p ON p.session_id = t.id
        UNION SELECT t.agent_id FROM theirs t
          JOIN memory_unsaved_files u ON u.session_id = t.id
        UNION SELECT t.agent_id FROM theirs t
          JOIN attempts a ON a.session_id = t.id
          JOIN memory_mounts m ON m.attempt_id = a.id)
      ORDER BY g.id`),
  );
  let purged = 0;
  for (const { workspace_id: workspaceId, id: agentId } of left) {
    const agent = { workspaceId, agentId };
    const had = await db.transaction(async (tx) => {
      await lockFolder(tx, agentId);
      const { files, rows } = await deleteAll(tx, agent);
      // Another API's start took them first.
      if (rows === 0) return false;
      const at = await dbNow(tx);
      await tellDeleted(tx, agent, at.toISOString(), files);
      await holdPurge(tx, records, agent, at);
      return true;
    });
    if (had) purged += 1;
  }
  return purged;
}
