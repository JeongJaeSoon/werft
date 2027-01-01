import {
  fitsMessage,
  MESSAGE_FILES_MAX,
  type MessageFile,
  textWithFileNames,
  UPLOAD_KEPT_HOURS,
} from "@werft-ai/contracts";
import type {
  AppendMessageInput,
  FileUnavailableRefusal,
  InputFiles,
  MessageFileStore,
  MessageTooLargeRefusal,
  StoredMessageFile,
  TurnRecord,
} from "@werft-ai/platform";
import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { messageFiles as f } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { collectObjectsOfSessionsAgain } from "./turn-source-commands.ts";
import { keepCallersOfTalk } from "./unknown-callers.ts";

/**
 * Whether file `m` is from an earlier thread that is hidden now, and with it
 * whatever it handed on.
 */
export const fromHiddenThread = (m: ReturnType<typeof sql>) =>
  sql`(${m}.from_session_ids IS NOT NULL AND EXISTS (
    SELECT 1 FROM hidden_sessions hs
    WHERE hs.session_id = ANY(${m}.from_session_ids)))`;

/**
 * Deletes the files of a session's messages as its content goes; the rows it
 * deleted. Of one an earlier thread handed on, what was in it and which
 * threads had it stay: whoever goes on from the session may have it still, and
 * it is hidden and deleted there with any of those.
 */
export async function purgeMessageFiles(
  db: Database,
  sessionId: string,
): Promise<number> {
  await db.execute(sql`
    UPDATE message_files SET name = '', from_key = NULL, from_version = NULL,
      input_id = NULL
    WHERE session_id = ${sessionId}::uuid AND from_session_ids IS NOT NULL`);
  const [row] = rowsOf<{ n: number }>(
    await db.execute(sql`
      WITH gone AS (
        DELETE FROM message_files
        WHERE session_id = ${sessionId}::uuid AND from_session_ids IS NULL
        RETURNING 1)
      SELECT count(*)::int AS n FROM gone`),
  );
  return Number(row?.n ?? 0);
}

type Owner = { workspaceId: string; userId: string };

// What a person may still send: their own upload, in the workspace they made
// it in, that no message took.
const ownUnsent = ({ workspaceId, userId }: Owner) =>
  and(
    eq(f.workspaceId, workspaceId),
    eq(f.userId, userId),
    isNull(f.sessionId),
  );

/**
 * Holds the files a message takes and gives their names in its order; null
 * when one is not its sender's to send, or a message has it already. With
 * `ofInputs`, the files wait with DM messages of theirs, or are copies of
 * ones that did.
 */
export async function lockMessageFiles(
  tx: Database,
  owner: Owner,
  ids: readonly string[],
  { ofInputs }: Pick<InputFiles, "ofInputs"> = {},
): Promise<string[] | null> {
  if (ids.length === 0) return [];
  const rows = await tx
    .select({ id: f.id, name: f.name })
    .from(f)
    .where(
      and(
        inArray(f.id, [...ids]),
        ownUnsent(owner),
        ofInputs ? undefined : isNull(f.inputId),
      ),
    )
    // In id order, so two messages naming the same files wait, not deadlock.
    .orderBy(asc(f.id))
    .for("update");
  const names = new Map(rows.map(({ id, name }) => [id, name]));
  const found = ids.flatMap((id) => names.get(id) ?? []);
  return found.length === ids.length ? found : null;
}

/** Gives files `lockMessageFiles` holds to the session turn, or DM message. */
export async function attachMessageFiles(
  tx: Database,
  ids: readonly string[],
  to: { inputId: string } | { sessionId: string; turnSequence: number },
): Promise<void> {
  for (const [at, id] of ids.entries()) {
    await tx
      .update(f)
      .set({ ...to, position: at + 1 })
      .where(eq(f.id, id));
  }
}

/**
 * An input's message as its turn takes it, its files' names under it, and
 * how the files are given to that turn; or why the input is refused. Before
 * the first write of an acceptance, as a refusal commits.
 */
export async function messageWithFiles(
  tx: Database,
  input: Pick<AppendMessageInput, "files" | "message" | "principal">,
): Promise<
  | {
      message: string;
      attach(to: { sessionId: string; turnSequence: number }): Promise<void>;
    }
  | FileUnavailableRefusal
  | MessageTooLargeRefusal
> {
  const { files, message } = input;
  if (files === undefined || files.ids.length === 0) {
    return { message, attach: async () => {} };
  }
  const { userId, workspaceId } = input.principal.actor ?? {};
  const names =
    userId && workspaceId
      ? await lockMessageFiles(tx, { userId, workspaceId }, files.ids, files)
      : null;
  if (names === null) return { outcome: "file_unavailable" };
  const named = files.ofInputs ? message : textWithFileNames(message, names);
  if (!fitsMessage(named)) return { outcome: "message_too_large" };
  return {
    message: named,
    attach: (to) => attachMessageFiles(tx, files.ids, to),
  };
}

// A message deleted in Slack gives its files to nobody, and to no work.
const ofStandingInput = sql`NOT EXISTS (SELECT 1 FROM conversation_inputs i
  JOIN deleted_sources d ON d.workspace_id = i.workspace_id
    AND d.team_id = i.slack_team_id AND d.channel_id = i.slack_channel_id
    AND d.ts = i.slack_ts
  WHERE i.id = ${f.inputId})`;

/** The files of DM messages, by the input that brought them. */
export async function filesOfInputs(
  db: Database,
  inputIds: readonly string[],
): Promise<ReadonlyMap<string, MessageFile[]>> {
  const files = new Map<string, MessageFile[]>();
  if (inputIds.length === 0) return files;
  const rows = await db
    .select({ inputId: f.inputId, id: f.id, name: f.name, bytes: f.bytes })
    .from(f)
    .where(and(inArray(f.inputId, [...inputIds]), ofStandingInput))
    .orderBy(asc(f.position));
  for (const { inputId, ...file } of rows) {
    if (inputId === null) continue;
    files.set(inputId, [...(files.get(inputId) ?? []), file]);
  }
  return files;
}

/**
 * The files of these DM messages that no session has yet, in the messages'
 * order: the newest a session's message can take.
 */
export async function untakenFilesOf(
  db: Database,
  inputIds: readonly string[],
): Promise<{ id: string; inputId: string }[]> {
  if (inputIds.length === 0) return [];
  const rows = await db
    .select({ id: f.id, inputId: f.inputId })
    .from(f)
    .where(
      and(
        inArray(f.inputId, [...inputIds]),
        isNull(f.sessionId),
        ofStandingInput,
      ),
    )
    .orderBy(asc(f.position));
  return inputIds
    .flatMap((inputId) =>
      rows
        .filter((row) => row.inputId === inputId)
        .map(({ id }) => ({ id, inputId })),
    )
    .slice(-MESSAGE_FILES_MAX);
}

/** Lets go of the files of DM messages being deleted that no session has. */
export async function forgetFilesOfInputs(
  tx: Database,
  inputIds: ReturnType<typeof sql>,
): Promise<void> {
  await tx
    .delete(f)
    .where(and(isNull(f.sessionId), sql`${f.inputId} IN ${inputIds}`));
}

/**
 * Lets go of what sessions that go on took from the threads of these, which
 * are being deleted: the words of what each came to, and its files as it
 * handed them on, with their names, through however many threads. What they were asked by stays named, as `emptyTalkTold` has
 * it. `conversationIds` are those the threads are of. Answers what was in the
 * files, by the session that had them.
 */
export async function forgetEarlierThreads(
  tx: Database,
  sessionIds: readonly string[],
  conversationIds: readonly string[],
): Promise<{ sessionId: string; sha256: string }[]> {
  if (sessionIds.length === 0) return [];
  const gone = `{${sessionIds.join(",")}}`;
  // Of the session `s`, by its first turn `t`.
  const toldOfThem = sql`t.sequence = 1
      AND s.parent_conversation_id IN (
        SELECT unnest(${`{${conversationIds.join(",")}}`}::uuid[])
        UNION SELECT a.parent_conversation_id FROM sessions a
        WHERE a.id = ANY(${gone}::uuid[]))
      AND EXISTS (SELECT 1
        FROM jsonb_array_elements(t.talk_before -> 'earlier') e
        WHERE (e.value ->> 'session_id')::uuid = ANY(${gone}::uuid[])
          OR EXISTS (SELECT 1 FROM jsonb_array_elements(e.value -> 'files') file
            WHERE file.value -> 'from_session_ids' ?| ${gone}::text[]))`;
  const told = rowsOf<{ id: string }>(
    await tx.execute(sql`
      SELECT s.id::text AS id FROM turns t JOIN sessions s ON s.id = t.session_id
      WHERE ${toldOfThem}`),
  );
  await keepCallersOfTalk(
    tx,
    told.map(({ id }) => id),
  );
  await tx.execute(sql`
    UPDATE turns t SET talk_before = (t.talk_before - 'earlier')
      || CASE WHEN kept.earlier IS NULL THEN '{}'::jsonb
        ELSE jsonb_build_object('earlier', kept.earlier) END
    FROM sessions s, turns told CROSS JOIN LATERAL (
      SELECT jsonb_agg((e.value - 'files') || CASE WHEN named.files IS NULL
          THEN '{}'::jsonb ELSE jsonb_build_object('files', named.files) END
        ORDER BY e.at) AS earlier
      FROM jsonb_array_elements(told.talk_before -> 'earlier')
        WITH ORDINALITY AS e (value, at)
      CROSS JOIN LATERAL (
        SELECT jsonb_agg(file.value ORDER BY file.at) AS files
        FROM jsonb_array_elements(e.value -> 'files')
          WITH ORDINALITY AS file (value, at)
        WHERE NOT file.value -> 'from_session_ids' ?| ${gone}::text[]) named
      WHERE (e.value ->> 'session_id')::uuid <> ALL(${gone}::uuid[])) kept
    WHERE told.id = t.id AND t.session_id = s.id AND ${toldOfThem}`);
  const files = rowsOf<{
    session_id: string | null;
    sha256: string;
    bytes: number;
  }>(
    await tx.execute(sql`
      DELETE FROM message_files WHERE from_session_ids && ${gone}::uuid[]
      RETURNING session_id::text, sha256, bytes::float8 AS bytes`),
  );
  const had = files.flatMap(({ session_id, sha256, bytes }) =>
    session_id === null ? [] : [{ sessionId: session_id, sha256, bytes }],
  );
  await collectObjectsOfSessionsAgain(
    tx,
    had.map(({ sessionId }) => sessionId),
  );
  // An empty file is like any other empty one: it tells nothing of either.
  return had.flatMap(({ bytes, ...of }) => (bytes > 0 ? [of] : []));
}

/**
 * Of the turn `t`, the one whose message it runs: its own, or the lost turn's
 * whose input it took over.
 */
export const messageTurnIs = (
  t: ReturnType<typeof sql>,
  sequence: ReturnType<typeof sql>,
) => sql`(${t}.sequence = ${sequence} OR (${t}.prepended_turn = ${sequence}
  AND ${t}.prepend_skip_reason IN ('continuation', 'retry')))`;

/** The turns with the files their message was sent with. */
export async function withMessageFiles<T extends TurnRecord>(
  db: Database,
  sessionId: string,
  records: T[],
): Promise<T[]> {
  const rows = rowsOf<{
    sequence: number;
    id: string;
    name: string;
    bytes: number;
  }>(
    await db.execute(sql`
      SELECT t.sequence, m.id, m.name, m.bytes::float8 AS bytes
      FROM message_files m
      JOIN turns t ON t.session_id = m.session_id
        AND ${messageTurnIs(sql`t`, sql`m.turn_sequence`)}
      WHERE m.session_id = ${sessionId}::uuid
      ORDER BY m.position`),
  );
  if (rows.length === 0) return records;
  return records.map((turn) => {
    const files = rows
      .filter(({ sequence }) => sequence === Number(turn.turn_id))
      .map(({ id, name, bytes }) => ({ id, name, bytes }));
    return files.length === 0 || turn.source_deleted_at !== null
      ? turn
      : { ...turn, files };
  });
}

const storedFileOf = (
  row: typeof f.$inferSelect,
): Omit<StoredMessageFile, "turn"> => ({
  id: row.id,
  workspaceId: row.workspaceId,
  name: row.name,
  bytes: row.bytes,
  sha256: row.sha256,
  from:
    row.fromKey === null
      ? null
      : { key: row.fromKey, version: row.fromVersion },
  stored: row.storedAt !== null,
  ...(row.fromSessionIds && { fromSessionIds: row.fromSessionIds }),
});

export function createPostgresMessageFiles(db: Database): MessageFileStore {
  return {
    async add({ from, ...file }) {
      await db
        .insert(f)
        .values({ ...file, fromKey: from?.key, fromVersion: from?.version });
    },

    async namesOf({ workspaceId, userId }, ids) {
      const rows = await db
        .select({ id: f.id, name: f.name })
        .from(f)
        .where(
          and(
            inArray(f.id, [...ids]),
            eq(f.workspaceId, workspaceId),
            eq(f.userId, userId),
          ),
        );
      const names = new Map(rows.map(({ id, name }) => [id, name]));
      const found = ids.flatMap((id) => names.get(id) ?? []);
      return found.length === ids.length ? found : null;
    },

    async ofOwner({ workspaceId, userId }, ids) {
      const rows = await db
        .select()
        .from(f)
        .where(
          and(
            inArray(f.id, [...ids]),
            eq(f.workspaceId, workspaceId),
            eq(f.userId, userId),
            sql`NOT ${fromHiddenThread(sql`${f}`)}`,
          ),
        );
      return ids.flatMap((id) =>
        rows
          .filter((row) => row.id === id)
          .map((row) => ({ ...storedFileOf(row), sessionId: row.sessionId })),
      );
    },

    async ofSession(sessionId, fileId): Promise<StoredMessageFile | null> {
      const [row] = await db
        .select()
        .from(f)
        .where(and(eq(f.id, fileId), eq(f.sessionId, sessionId)));
      // A session's file always names its turn (`message_files_turn_check`).
      return row?.turnSequence == null
        ? null
        : { ...storedFileOf(row), turn: row.turnSequence };
    },

    async markStored(fileId) {
      await db
        .update(f)
        .set({ storedAt: sql`now()` })
        .where(and(eq(f.id, fileId), isNotNull(f.sessionId)));
    },

    async dropUnheld({ dryRun, deletedOnly = false }) {
      let dropped = 0;
      // A statement each: one that waited for a message being sent reads its
      // file again with the message's id, but not the message, not there yet
      // as the statement began.
      for (const unheld of [
        ...(deletedOnly
          ? []
          : [
              and(
                isNull(f.sessionId),
                isNull(f.inputId),
                sql`${f.createdAt} < now() - make_interval(hours => ${UPLOAD_KEPT_HOURS})`,
              ),
            ]),
        and(
          isNull(f.sessionId),
          isNotNull(f.inputId),
          sql`NOT EXISTS (SELECT 1 FROM conversation_inputs i
            WHERE i.id = ${f.inputId})`,
        ),
        sql`EXISTS (SELECT 1 FROM session_cleanups c
          WHERE c.session_id = ${f.sessionId} AND c.state = 'purged')`,
      ]) {
        dropped += dryRun
          ? // The upload of one its session had copied is counted without it.
            await db.$count(f, and(unheld, isNull(f.storedAt)))
          : (await db.delete(f).where(unheld).returning({ id: f.id })).length;
      }
      return dropped;
    },

    async waiting(ids, { deletedOnly = false } = {}) {
      if (ids.length === 0) return new Set();
      const rows = await db
        .select({ id: f.id })
        .from(f)
        .where(
          and(
            inArray(f.id, [...ids]),
            deletedOnly ? undefined : isNull(f.storedAt),
          ),
        );
      return new Set(rows.map(({ id }) => id));
    },
  };
}
