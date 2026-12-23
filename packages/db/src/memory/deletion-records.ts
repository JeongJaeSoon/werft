import {
  type AgentId,
  MEMORY_DELETION_RECORD_NOT_WRITTEN,
  MEMORY_DELETION_RECORD_UNCONFIRMED,
} from "@werft-ai/contracts";
import {
  appliedRecordId,
  type DeletionRecord,
  type DeletionRecordStore,
  type DeletionRecords,
  deletionRecord,
  deletionRecordKey,
  memoryFileMove,
  parseDeletionRecord,
  SessionServiceError,
} from "@werft-ai/platform";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  appliedDeletionRecords,
  memoryDocuments,
  memoryRevisions,
} from "../schema.ts";
import { folderRows, lockFolder } from "./folder.ts";

/** Reads of records at once: a restore from an old backup may have many. */
const READS_AT_ONCE = 16;

/** Whether the record was not applied yet; from then on it is, if `tx` commits. */
async function claimed(tx: Database, key: string): Promise<boolean> {
  const taken = await tx
    .insert(appliedDeletionRecords)
    .values({ recordId: appliedRecordId(key) })
    .onConflictDoNothing()
    .returning({ recordId: appliedDeletionRecords.recordId });
  return taken.length > 0;
}

/**
 * Writes a deletion down outside the database. The last statement of the
 * deletion's transaction, so the deletion does not stand without its record.
 *
 * The other way round can happen: the record stored and the commit lost. The
 * next start then finishes the deletion, and `up_to_revision` keeps what was
 * written to the file since. The row goes in before the record is stored: a
 * start that finds the record while this transaction is open waits on the
 * row, and does not apply the deletion a second time.
 */
export async function recordDeletion(
  tx: Database,
  records: DeletionRecords,
  deletion: Parameters<typeof deletionRecord>[0],
): Promise<void> {
  if (records === "disabled") return;
  const record = deletionRecord(deletion);
  await claimed(tx, deletionRecordKey(record));
  let written: "stored" | "refused";
  try {
    written = await records.write(record);
  } catch (error) {
    const unconfirmed = new SessionServiceError(
      "BACKEND_UNAVAILABLE",
      "Nothing is deleted yet: it is not known whether the object store has the record that keeps a deletion from being undone by a restore. If it does, the next start of the API carries the deletion out",
      { afterSeconds: 5 },
      { reason_code: MEMORY_DELETION_RECORD_UNCONFIRMED },
    );
    unconfirmed.cause = error;
    throw unconfirmed;
  }
  if (written === "refused") {
    throw new SessionServiceError(
      "BACKEND_UNAVAILABLE",
      "Nothing was deleted: the object store refused the record that keeps a deletion from being undone by a restore",
      { afterSeconds: 5 },
      { reason_code: MEMORY_DELETION_RECORD_NOT_WRITTEN },
    );
  }
}

/**
 * Carries out the deletions the bucket has a record of and this database does
 * not, as after a restore from an older backup. For the API's start, before
 * it takes a request. Answers how many it applied; `unread` is told each key
 * this release cannot apply, which stays unapplied.
 */
export async function applyDeletionRecords(
  db: Database,
  records: Pick<DeletionRecordStore, "read">,
  keys: readonly string[],
  unread: (key: string) => void,
): Promise<number> {
  const applied = new Set(
    (await db.select().from(appliedDeletionRecords)).map((row) => row.recordId),
  );
  const waiting = keys.filter((key) => !applied.has(appliedRecordId(key)));
  const found: DeletionRecord[] = [];
  for (let start = 0; start < waiting.length; start += READS_AT_ONCE) {
    const read = await Promise.all(
      waiting
        .slice(start, start + READS_AT_ONCE)
        .map(async (key) => ({ key, body: await records.read(key) })),
    );
    for (const { key, body } of read) {
      const record = parseDeletionRecord(key, body);
      if (record === null) unread(key);
      else found.push(record);
    }
  }
  if (found.length === 0) return 0;
  return db.transaction(async (tx) => {
    // One start at a time: a second waits here, then finds each row there.
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended('deletion_records_at_start', 0))`,
    );
    let done = 0;
    for (const record of found) {
      if (!(await claimed(tx, deletionRecordKey(record)))) continue;
      for (const item of record.items) await deleteAgain(tx, record, item);
      done += 1;
    }
    return done;
  });
}

async function deleteAgain(
  tx: Database,
  record: DeletionRecord,
  item: DeletionRecord["items"][number],
): Promise<void> {
  const [owner] = await tx
    .select({ agentId: memoryDocuments.agentId })
    .from(memoryDocuments)
    .where(
      and(
        eq(memoryDocuments.workspaceId, record.workspace_id),
        eq(memoryDocuments.id, item.document_id),
        eq(memoryDocuments.scope, "agent"),
      ),
    );
  if (owner?.agentId == null) return;
  const agentId = owner.agentId as AgentId;
  await lockFolder(tx, agentId);
  const doc = (await folderRows(tx, record.workspace_id, agentId)).find(
    (row) => row.id === item.document_id,
  );
  if (doc === undefined) return;
  const takeOut = async () => {
    const move = memoryFileMove(doc.state, "harvest_delete");
    if (!("current" in move)) return;
    await tx
      .update(memoryDocuments)
      .set({ state: move.to })
      .where(eq(memoryDocuments.id, doc.id));
  };
  switch (record.kind) {
    case "file_deleted":
      if ((doc.currentRevision ?? 0) <= item.up_to_revision) await takeOut();
      return;
    case "file_purged":
      if (doc.lastRevision <= item.up_to_revision) {
        await tx.delete(memoryDocuments).where(eq(memoryDocuments.id, doc.id));
      }
      return;
    case "revision_erased": {
      const erased = await tx
        .update(memoryRevisions)
        // No `erased_by`: the record names nobody.
        .set({ body: "", unmerged: null, erasedAt: sql`now()` })
        .where(
          and(
            eq(memoryRevisions.documentId, doc.id),
            eq(memoryRevisions.revision, item.up_to_revision),
            isNull(memoryRevisions.erasedAt),
          ),
        )
        .returning({ revision: memoryRevisions.revision });
      // The backup may be from when this revision was still the file's.
      if (erased.length > 0 && doc.currentRevision === item.up_to_revision) {
        await takeOut();
      }
    }
  }
}
