import { createHash } from "node:crypto";
import {
  CONVERSATION_DELETE_REASON_VALUES,
  HIDDEN_CONVERSATION_REASON_VALUES,
  HIDDEN_SESSION_RELATION_VALUES,
} from "@werft-ai/contracts";
import { z } from "zod";

/**
 * Where a deletion is written down outside the database, in the checkpoint
 * bucket, so that a database restored from an older backup is told of it. No
 * record is ever removed: one gone before the oldest backup is a deletion
 * that backup undoes.
 */
export const DELETION_RECORDS_PREFIX = "deletions/";
const RECORD_SUFFIX = ".json";

const envelope = { v: z.literal(1), id: z.string().min(1) };
const dated = {
  ...envelope,
  workspace_id: z.guid(),
  at: z.iso.datetime(),
};

/**
 * Deletions of agent memory, and how `up_to_revision` is read for each:
 * - `file_deleted`: an agent deleted the file. It is taken out of the folder
 *   if its current revision is no later than `up_to_revision`.
 * - `file_purged`: the file went with every revision, `up_to_revision` its
 *   last. It goes again if it has no later one.
 * - `revision_erased`: a person erased the text of the one revision
 *   `up_to_revision` names. The revisions before it keep theirs.
 */
const memoryDeletion = z.strictObject({
  ...dated,
  kind: z.enum(["file_deleted", "file_purged", "revision_erased"]),
  items: z
    .array(
      z.strictObject({
        document_id: z.guid(),
        up_to_revision: z.int().min(1),
      }),
    )
    .min(1),
});
export type MemoryDeletionRecord = z.infer<typeof memoryDeletion>;

/** An agent was deleted, and at `at` all it had in its memory went with it. */
const agentMemoryPurge = z.strictObject({
  ...dated,
  kind: z.literal("agent_memory_purged"),
  agent_id: z.guid(),
});
export type AgentMemoryPurgeRecord = z.infer<typeof agentMemoryPurge>;

/** At `at` all that one folder of an agent's memory held was deleted. */
const memoryFolderPurge = z.strictObject({
  ...dated,
  kind: z.literal("memory_folder_purged"),
  agent_id: z.guid(),
  folder_id: z.guid(),
});
export type MemoryFolderPurgeRecord = z.infer<typeof memoryFolderPurge>;

/**
 * A session's purge has begun, from which there is no way back. It has no
 * time, and its id is the session's: every run that takes the purge up
 * writes the same object.
 */
const sessionPurge = z.strictObject({
  ...envelope,
  kind: z.literal("session_purged"),
  session_id: z.guid(),
});
export type SessionPurgeRecord = z.infer<typeof sessionPurge>;

/** A message was deleted in Slack at `at`, while Werft held something of it. */
const messageDeletion = z.strictObject({
  ...dated,
  kind: z.literal("slack_message_deleted"),
  team_id: z.string().min(1),
  channel_id: z.string().min(1),
  ts: z.string().min(1),
});
export type SurfaceMessageDeletionRecord = z.infer<typeof messageDeletion>;

/** An owner deleted what a conversation had collected by `at`. */
const conversationRecordsDeletion = z.strictObject({
  ...dated,
  kind: z.literal("conversation_records_deleted"),
  conversation_id: z.guid(),
});
export type ConversationRecordsDeletionRecord = z.infer<
  typeof conversationRecordsDeletion
>;

/**
 * A Slack install was removed at `at`. What it brought in is deleted some
 * days later, unless it is installed again before.
 */
const installRemoval = z.strictObject({
  ...envelope,
  kind: z.literal("slack_install_removed"),
  at: z.iso.datetime(),
  installation_id: z.guid(),
});
export type SurfaceInstallRemovalRecord = z.infer<typeof installRemoval>;

/**
 * One pass deleted what a removed Slack install had brought in by `at`. Each
 * pass that deleted anything has its own, and so has the last.
 */
const installPurge = z.strictObject({
  ...dated,
  kind: z.literal("slack_install_purged"),
  installation_id: z.guid(),
});
export type SurfaceInstallPurgeRecord = z.infer<typeof installPurge>;

/**
 * An owner hid a conversation at `at`, or its deletion for good began then:
 * where it is, and the sessions that went with it.
 */
const conversationWithdrawal = z.strictObject({
  ...dated,
  kind: z.enum(["conversation_hidden", "conversation_deleted"]),
  hidden_id: z.guid(),
  reason: z.enum(HIDDEN_CONVERSATION_REASON_VALUES),
  /** Why it is deleted; null while it is hidden alone. */
  delete_reason: z.enum(CONVERSATION_DELETE_REASON_VALUES).nullable(),
  /** What its sessions wrote in memory goes with it; absent: that stays. */
  delete_memory: z.literal(true).optional(),
  session_id: z.guid().nullable(),
  topic_id: z.guid().nullable(),
  thread: z
    .strictObject({
      team_id: z.string().min(1),
      channel_id: z.string().min(1),
      thread_ts: z.string().min(1),
    })
    .nullable(),
  sessions: z.array(
    z.strictObject({
      session_id: z.guid(),
      relation: z.enum(HIDDEN_SESSION_RELATION_VALUES),
    }),
  ),
  /** The hidings of the same place whose deletion had been carried out. */
  deleted_before: z.array(z.guid()),
});
export type ConversationWithdrawalRecord = z.infer<
  typeof conversationWithdrawal
>;

/**
 * A hidden conversation was brought back at `at`, or its deletion called off
 * then, which leaves it hidden.
 */
const conversationReturn = z.strictObject({
  ...dated,
  kind: z.enum(["conversation_restored", "conversation_deletion_cancelled"]),
  hidden_id: z.guid(),
});
export type ConversationReturnRecord = z.infer<typeof conversationReturn>;

/**
 * One transaction's deletions. It names ids and times alone, no title, path,
 * text, hash of a text or person: it outlives what was deleted.
 */
const deletionRecordSchema = z.discriminatedUnion("kind", [
  memoryDeletion,
  agentMemoryPurge,
  memoryFolderPurge,
  sessionPurge,
  messageDeletion,
  conversationRecordsDeletion,
  installRemoval,
  installPurge,
  conversationWithdrawal,
  conversationReturn,
]);
export type DeletionRecord = z.infer<typeof deletionRecordSchema>;

type DeletionOf<R> = R extends { at: string }
  ? Omit<R, "v" | "id" | "at"> & { at: Date }
  : Omit<R, "v" | "id">;
export type Deletion = DeletionOf<DeletionRecord>;

const KEY_FOLDERS = {
  file_deleted: "memory",
  file_purged: "memory",
  revision_erased: "memory",
  agent_memory_purged: "memory",
  memory_folder_purged: "memory",
  session_purged: "session",
  slack_message_deleted: "slack",
  conversation_records_deleted: "conversation",
  slack_install_removed: "slack-install",
  slack_install_purged: "slack-install",
  // One folder, so they are applied in the order they were made.
  conversation_hidden: "hidden-conversation",
  conversation_restored: "hidden-conversation",
  conversation_deleted: "hidden-conversation",
  conversation_deletion_cancelled: "hidden-conversation",
} as const satisfies Record<DeletionRecord["kind"], string>;

const timeId = (at: Date) => at.toISOString().replace(/[-:.]/g, "");

/**
 * The record of a deletion. The id of one with a time starts with it, so
 * that keys list in the order things were deleted, and ends with a hash of
 * the rest, so that the same deletion tried again is the same object.
 */
export function deletionRecord(deletion: Deletion): DeletionRecord {
  if (deletion.kind === "session_purged") {
    return { v: 1, id: deletion.session_id, ...deletion };
  }
  const { kind, at: time, ...rest } = deletion;
  const { workspace_id, ...what } = rest as { workspace_id?: string };
  const at = time.toISOString();
  const hash = createHash("sha256")
    .update(JSON.stringify([workspace_id, kind, at, ...Object.values(what)]))
    .digest("hex");
  return {
    v: 1,
    id: `${timeId(time)}-${hash.slice(0, 32)}`,
    ...(workspace_id === undefined ? {} : { workspace_id }),
    kind,
    at,
    ...what,
  } as DeletionRecord;
}

/**
 * What the key of a record that a conversation was hidden at `at` starts with.
 */
export const hidingRecordPrefix = (at: Date) =>
  `${DELETION_RECORDS_PREFIX}${KEY_FOLDERS.conversation_hidden}/${timeId(at)}-`;

export const deletionRecordKey = (record: DeletionRecord) =>
  `${DELETION_RECORDS_PREFIX}${KEY_FOLDERS[record.kind]}/${record.id}${RECORD_SUFFIX}`;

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
