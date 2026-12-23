import { createHash } from "node:crypto";
import { z } from "zod";

/**
 * Where a deletion is written down outside the database, in the checkpoint
 * bucket, so that a database restored from an older backup is told of it. No
 * record is ever removed: one gone before the oldest backup is a deletion
 * that backup undoes.
 */
export const DELETION_RECORDS_PREFIX = "deletions/";
const RECORD_SUFFIX = ".json";

/**
 * What was deleted, and how `up_to_revision` is read for it:
 * - `file_deleted`: an agent deleted the file. It is taken out of the folder
 *   if its current revision is no later than `up_to_revision`.
 * - `file_purged`: the file went with every revision, `up_to_revision` its
 *   last. It goes again if it has no later one.
 * - `revision_erased`: a person erased the text of the one revision
 *   `up_to_revision` names. The revisions before it keep theirs.
 */
export const DELETION_RECORD_KINDS = [
  "file_deleted",
  "file_purged",
  "revision_erased",
] as const;

/**
 * One transaction's deletions. It names no path, text, hash of a text or
 * person: it outlives what was deleted.
 */
const deletionRecordSchema = z.strictObject({
  v: z.literal(1),
  id: z.string().min(1),
  workspace_id: z.guid(),
  kind: z.enum(DELETION_RECORD_KINDS),
  at: z.iso.datetime(),
  items: z
    .array(
      z.strictObject({
        document_id: z.guid(),
        up_to_revision: z.int().min(1),
      }),
    )
    .min(1),
});
export type DeletionRecord = z.infer<typeof deletionRecordSchema>;

/**
 * The record of a deletion. Its id starts with its time, so that keys list
 * in the order things were deleted, and ends with a hash of the rest, so
 * that the same deletion tried again is the same object.
 */
export function deletionRecord(
  deletion: Omit<DeletionRecord, "v" | "id" | "at"> & { at: Date },
): DeletionRecord {
  const at = deletion.at.toISOString();
  const { workspace_id, kind, items } = deletion;
  const hash = createHash("sha256")
    .update(JSON.stringify([workspace_id, kind, at, items]))
    .digest("hex");
  return {
    v: 1,
    id: `${at.replace(/[-:.]/g, "")}-${hash.slice(0, 32)}`,
    workspace_id,
    kind,
    at,
    items,
  };
}

export const deletionRecordKey = (record: DeletionRecord) =>
  `${DELETION_RECORDS_PREFIX}memory/${record.id}${RECORD_SUFFIX}`;

/** How the database names the record at a key once it is applied. */
export const appliedRecordId = (key: string) =>
  key.slice(DELETION_RECORDS_PREFIX.length, -RECORD_SUFFIX.length);

/**
 * Null for an object this release cannot apply: another `v` or `kind`, or no
 * record at all. It must not be marked applied, so that a release that can
 * read it still does.
 */
export function parseDeletionRecord(
  key: string,
  body: string,
): DeletionRecord | null {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return null;
  }
  const parsed = deletionRecordSchema.safeParse(value);
  return parsed.success && deletionRecordKey(parsed.data) === key
    ? parsed.data
    : null;
}

export interface DeletionRecordStore {
  /**
   * Answers `stored` once the record is; storing it again changes nothing.
   * `refused` when it is known not to be stored. Throws when neither is
   * known, within a time a transaction may wait.
   */
  write(record: DeletionRecord): Promise<"stored" | "refused">;
  /** Every key under `DELETION_RECORDS_PREFIX`. */
  list(): Promise<string[]>;
  read(key: string): Promise<string>;
}

/** `disabled` where the installation keeps no object store. */
export type DeletionRecords = DeletionRecordStore | "disabled";
