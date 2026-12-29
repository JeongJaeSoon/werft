import { randomUUID } from "node:crypto";
import {
  SENT_FILES_MAX,
  type SessionId,
  SLACK_FEATURES,
  SLACK_NOTICE_VERSIONS,
  type TurnSentFile,
  UNFINISHED_TURN_STATUSES,
} from "@werft-ai/contracts";
import {
  type FileSender,
  type HandedFileReader,
  type SentFile,
  type SentFilesDue,
  type SentFilesOf,
  type SentFilesStore,
  type SentFilesTurn,
  type SurfaceToldPlace,
  sentFilesPostKey,
  type TurnRecord,
  type WorkerSentFilesStore,
} from "@werft-ai/platform";
import { and, asc, eq, isNotNull, type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sessionSentFiles as f, slackOutbox } from "../schema.ts";
import {
  attemptChecksFiles,
  checkpointRevisionOfTurn,
  fromSessions,
  fromTurns,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { linkDetached, toldPlaceOf } from "./detached-threads.ts";
import { reportsTurns } from "./link-posting.ts";
import { sentFilesHeld } from "./sent-files-hold.ts";
import { slackAppCanSql } from "./slack-app-features.ts";
import { addressed } from "./slack-outbox.ts";
import { entry } from "./slack-outbox-entry.ts";
import { ms } from "./slack-shared.ts";

/** How soon a pick is looked at first: its turn may be long still. */
const PICKED_LOOK_MS = 60_000;

/**
 * A session no thread is told of, its answers read in the console alone. Work
 * another agent handed it is none: its result goes back to that agent.
 */
const consoleOnly = (sessionId: SQL) => sql`EXISTS (
  SELECT 1 ${fromSessions("s")}
  WHERE s.id = ${sessionId} AND s.handed_by_agent_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM session_links l
      WHERE l.session_id = s.id AND l.closed_at IS NULL))`;

/**
 * The link an answer of the session goes to now, in a thread whose app may
 * post files: null for a session with none.
 */
const takesFiles = (sessionId: SQL) => sql`(
  SELECT l.id FROM session_links l
  JOIN slack_installations i ON i.id = l.installation_id
  JOIN slack_apps a ON a.app_id = i.app_id
  WHERE l.session_id = ${sessionId} AND l.closed_at IS NULL
    AND NOT l.muted AND l.thread_id <> '' AND i.status <> 'revoked'
    AND ${slackAppCanSql(sql`a.bot_scopes`, SLACK_FEATURES.send_files)}
    AND ${reportsTurns(sql.raw("l"))} AND NOT ${linkDetached()}
  ORDER BY l.role = 'primary' DESC, l.created_at DESC LIMIT 1)`;

const filesOf = ({ sessionId, turn }: SentFilesOf) =>
  and(eq(f.sessionId, sessionId), eq(f.turnSequence, turn));

const fileOf = (row: typeof f.$inferSelect): SentFile => ({
  id: row.id,
  path: row.path,
  state: row.state,
  kept: row.kept,
  object:
    row.objectKey === null || row.sha256 === null
      ? null
      : {
          key: row.objectKey,
          version: row.objectVersion,
          sha256: row.sha256,
        },
  uploadId: row.slackFileId,
});

type SentFilesPlace = {
  /**
   * Where the session's files go now: a link's thread, or under the answer in
   * the console alone (null). Null itself where picks would go nowhere.
   */
  goesTo(
    call: Parameters<FileSender["pick"]>[0],
  ): Promise<{ linkId: string | null } | null>;
};

export function createPostgresSentFiles(
  db: Database,
): FileSender & SentFilesPlace & WorkerSentFilesStore & SentFilesStore {
  /** A file its worker has yet to tell of, of a turn the attempt ran. */
  const unlooked = (turn: SentFilesTurn) =>
    and(filesOf(turn), eq(f.attemptId, turn.attemptId), eq(f.state, "picked"));
  const due = async (of: SentFilesOf): Promise<SentFilesDue | null> => {
    const files = await db
      .select()
      .from(f)
      .where(filesOf(of))
      .orderBy(asc(f.position));
    const [first] = files;
    const [turn] = rowsOf<{ status: string; ended_ms: number }>(
      await db.execute(sql`
        SELECT t.status, coalesce(
          extract(epoch FROM now() - t.ended_at) * 1000, 0)::float8 AS ended_ms
        ${fromTurns("t")}
        WHERE t.session_id = ${of.sessionId}::uuid AND t.sequence = ${of.turn}`),
    );
    if (first === undefined || turn === undefined) return null;
    const { linkId } = first;
    if (linkId === null) return null;
    // Work moved to another place since answers under that place's link.
    const [answer] = await db
      .select({
        id: slackOutbox.id,
        status: slackOutbox.status,
        ...entry,
        told: sql<SurfaceToldPlace | null>`${toldPlaceOf('"slack_outbox"')}`,
        stands: sql<boolean>`${addressed(db, '"slack_outbox"', SLACK_NOTICE_VERSIONS)}`,
      })
      .from(slackOutbox)
      .where(
        sql`${slackOutbox.dedupeKey} IN (
          SELECT 'reply:' || l.id || ':' || ${of.turn}::int FROM session_links l
          WHERE l.session_id = ${of.sessionId}::uuid)`,
      )
      .orderBy(sql`${slackOutbox.sessionLinkId} = ${linkId}::uuid DESC`)
      .limit(1);
    const [post] =
      answer?.sessionLinkId == null
        ? []
        : await db
            .select({
              status: slackOutbox.status,
              errorCode: slackOutbox.errorCode,
            })
            .from(slackOutbox)
            .where(
              eq(
                slackOutbox.dedupeKey,
                sentFilesPostKey(answer.sessionLinkId, of.turn),
              ),
            );
    return {
      ...of,
      files: files.map(fileOf),
      held: await sentFilesHeld(db, { ...of, linkId }),
      turnState: (UNFINISHED_TURN_STATUSES as readonly string[]).includes(
        turn.status,
      )
        ? "running"
        : turn.status === "completed"
          ? "completed"
          : "ended",
      endedForMs: turn.ended_ms,
      tries: first.tries,
      linkId,
      answer: answer ?? null,
      post: post ?? null,
    };
  };

  const goesTo: SentFilesPlace["goesTo"] = async ({ sessionId, attemptId }) => {
    const [row] = rowsOf<{ link: string | null; console: boolean }>(
      await db.execute(sql`
        SELECT ${takesFiles(sql`${sessionId}::uuid`)} AS link,
          ${consoleOnly(sql`${sessionId}::uuid`)} AS console
        WHERE ${attemptChecksFiles(sql`${attemptId}`)}`),
    );
    return row && (row.link !== null || row.console)
      ? { linkId: row.link }
      : null;
  };

  return {
    goesTo,
    availableTo: async (call) => (await goesTo(call)) !== null,

    pick({ sessionId, attemptId }, paths) {
      return db.transaction(async (tx) => {
        // Locked, so the turn's end and another pick wait for this one.
        const [turn] = rowsOf<{
          sequence: number;
          link: string | null;
          console: boolean;
        }>(
          await tx.execute(sql`
            SELECT t.sequence, ${takesFiles(sql`t.session_id`)} AS link,
              ${consoleOnly(sql`t.session_id`)} AS console
            ${fromTurns("t")}
            WHERE t.session_id = ${sessionId}::uuid
              AND t.attempt_id = ${attemptId} AND t.status = 'running'
              AND ${attemptChecksFiles(sql`${attemptId}`)}
            FOR UPDATE OF t`),
        );
        if (turn === undefined || (turn.link === null && !turn.console)) {
          return "no_turn";
        }
        const of = { sessionId: sessionId as SessionId, turn: turn.sequence };
        const picked = await tx
          .select({ path: f.path })
          .from(f)
          .where(filesOf(of));
        const before = new Set(picked.map(({ path }) => path));
        const more = paths.filter((path) => !before.has(path));
        const room = SENT_FILES_MAX - before.size;
        if (more.length > room) return { room };
        if (more.length === 0) return "picked";
        const linkId = turn.link;
        await tx.insert(f).values(
          more.map((path, at) => ({
            id: randomUUID(),
            sessionId,
            turnSequence: turn.sequence,
            attemptId,
            linkId,
            position: before.size + at,
            path,
          })),
        );
        // Nothing is left to do for those the console alone shows.
        await tx
          .update(f)
          .set({ nextAt: sql`now() + ${ms(PICKED_LOOK_MS)}` })
          .where(and(filesOf(of), isNotNull(f.linkId)));
        return "picked";
      });
    },

    async unchecked(turn) {
      const [ran] = rowsOf<{ revision: number | null }>(
        await db.execute(sql`
          SELECT ${checkpointRevisionOfTurn} AS revision ${fromTurns("t")}
          WHERE t.session_id = ${turn.sessionId}::uuid
            AND t.sequence = ${turn.turn} AND t.attempt_id = ${turn.attemptId}
            AND t.status = 'completed'`),
      );
      if (ran === undefined) return { files: [], revision: null };
      const files = await db
        .select({ id: f.id, path: f.path })
        .from(f)
        .where(unlooked(turn))
        .orderBy(asc(f.position));
      return { files, revision: ran.revision };
    },

    async located(turn, files) {
      await db.transaction(async (tx) => {
        for (const { id, at } of files) {
          await tx
            .update(f)
            .set(
              typeof at === "string"
                ? { state: "kept", kept: at }
                : {
                    objectKey: at.key,
                    objectVersion: at.version ?? null,
                    sha256: at.sha256,
                    bytes: at.bytes,
                  },
            )
            .where(and(eq(f.id, id), unlooked(turn)));
        }
        await lookNow(tx, turn);
      });
    },

    async checked(turn, found) {
      await db.transaction(async (tx) => {
        for (const one of found) {
          await tx
            .update(f)
            .set(
              one.found === "clear"
                ? { state: "clear" }
                : { state: "kept", kept: one.found },
            )
            .where(
              and(
                eq(f.id, one.id),
                unlooked(turn),
                sql`${f.objectKey} IS NOT NULL`,
              ),
            );
        }
        await lookNow(tx, turn);
      });
    },

    async claim({ limit, leaseMs }) {
      const claimed = rowsOf<{ session_id: string; turn_sequence: number }>(
        await db.execute(sql`
          UPDATE session_sent_files s
          SET next_at = now() + ${ms(leaseMs)}
          FROM (
            SELECT session_id, turn_sequence FROM session_sent_files
            WHERE next_at <= now()
            GROUP BY 1, 2 ORDER BY min(next_at) LIMIT ${limit}
          ) one
          WHERE (s.session_id, s.turn_sequence)
              = (one.session_id, one.turn_sequence)
            AND s.next_at <= now()
          RETURNING s.session_id, s.turn_sequence`),
      );
      const turns = new Map(
        claimed.map((row) => [
          `${row.session_id}:${row.turn_sequence}`,
          { sessionId: row.session_id as SessionId, turn: row.turn_sequence },
        ]),
      );
      const found: SentFilesDue[] = [];
      for (const of of turns.values()) {
        const one = await due(of);
        if (one !== null) found.push(one);
      }
      return found;
    },

    held: (of) => sentFilesHeld(db, of),

    async change(of, changes) {
      await db.transaction(async (tx) => {
        for (const change of changes) {
          await tx
            .update(f)
            .set(
              "kept" in change
                ? { state: "kept", kept: change.kept }
                : "uploadId" in change
                  ? { state: "uploaded", slackFileId: change.uploadId }
                  : { state: "posted" },
            )
            .where(and(eq(f.id, change.id), filesOf(of)));
        }
      });
    },

    async putOff(of, inMs, failed) {
      await db
        .update(f)
        .set({
          nextAt: sql`now() + ${ms(inMs)}`,
          tries: failed ? sql`${f.tries} + 1` : 0,
        })
        // One its worker told of since the claim is due already.
        .where(and(filesOf(of), sql`${f.nextAt} > now()`));
    },

    async over(of) {
      await db.update(f).set({ nextAt: null }).where(filesOf(of));
    },
  };
}

// Once none of the turn's files waits for its worker, the rest goes at once.
async function lookNow(tx: Database, of: SentFilesOf): Promise<void> {
  const left = await tx
    .select({ id: f.id })
    .from(f)
    .where(and(filesOf(of), eq(f.state, "picked")))
    .limit(1);
  if (left.length > 0) return;
  await tx
    .update(f)
    .set({ nextAt: sql`now()` })
    .where(and(filesOf(of), sql`${f.nextAt} IS NOT NULL`));
}

/** Past this after its turn, a file its worker never told of will not come. */
const UNTOLD_MS = 10 * 60_000;

/**
 * The completed turns with the files their agent handed over. One that went
 * to a thread is here once the session has it: what became of the rest is in
 * `unsent_files`.
 */
export async function withSentFiles<T extends TurnRecord>(
  db: Database,
  sessionId: string,
  records: T[],
): Promise<T[]> {
  const rows = rowsOf<TurnSentFile & { sequence: number }>(
    await db.execute(sql`
      SELECT f.turn_sequence AS sequence, replace(f.id::text, '-', '') AS id,
        f.path, f.bytes::float8 AS bytes,
        CASE WHEN f.object_key IS NOT NULL THEN 'ready'
          WHEN f.kept = 'too_large' THEN 'too_large'
          WHEN f.kept IS NOT NULL
            OR t.ended_at < now() - ${ms(UNTOLD_MS)} THEN 'missing'
          ELSE 'preparing' END AS state
      FROM session_sent_files f
      JOIN turns t ON t.session_id = f.session_id
        AND t.sequence = f.turn_sequence AND t.status = 'completed'
      WHERE f.session_id = ${sessionId}::uuid
        AND (f.link_id IS NULL OR f.object_key IS NOT NULL)
      ORDER BY f.position`),
  );
  if (rows.length === 0) return records;
  return records.map((turn) => {
    const sent_files = rows
      .filter(({ sequence }) => sequence === Number(turn.turn_id))
      .map(({ id, path, bytes, state }) => ({ id, path, bytes, state }));
    return sent_files.length === 0 || turn.source_deleted_at !== null
      ? turn
      : { ...turn, sent_files };
  });
}

export const createPostgresHandedFiles = (
  db: Database,
): HandedFileReader & {
  /** The copies of the files the session's agent ever handed over. */
  objects(
    sessionId: string,
  ): Promise<{ key: string; version: string | null }[]>;
} => ({
  async objects(sessionId) {
    const rows = await db
      .select({ key: f.objectKey, version: f.objectVersion })
      .from(f)
      .where(eq(f.sessionId, sessionId));
    return rows.flatMap(({ key, version }) =>
      key === null ? [] : [{ key, version }],
    );
  },

  async handed(sessionId, fileId) {
    const [row] = rowsOf<{
      turn: number;
      path: string;
      bytes: number;
      key: string;
      version: string | null;
    }>(
      await db.execute(sql`
        SELECT f.turn_sequence AS turn, f.path, f.bytes::float8 AS bytes, f.object_key AS key,
          f.object_version AS version
        FROM session_sent_files f
        JOIN turns t ON t.session_id = f.session_id
          AND t.sequence = f.turn_sequence AND t.status = 'completed'
        WHERE f.session_id = ${sessionId}::uuid
          AND replace(f.id::text, '-', '') = ${fileId}
          AND f.object_key IS NOT NULL AND f.bytes IS NOT NULL`),
    );
    return row === undefined
      ? null
      : {
          turn: row.turn,
          path: row.path,
          bytes: row.bytes,
          object: { key: row.key, version: row.version },
        };
  },
});

/** The turns with the files their agent picked that are not in Slack. */
export async function withUnsentFiles<T extends TurnRecord>(
  db: Database,
  sessionId: string,
  records: T[],
): Promise<T[]> {
  const rows = await db
    .select({ turn: f.turnSequence, path: f.path, reason: f.kept })
    .from(f)
    .where(
      and(eq(f.sessionId, sessionId), eq(f.state, "kept"), isNotNull(f.linkId)),
    )
    .orderBy(asc(f.position));
  if (rows.length === 0) return records;
  return records.map((record) => {
    const unsent_files = rows.flatMap(({ turn, path, reason }) =>
      turn !== Number(record.turn_id) || reason === null
        ? []
        : [{ path, reason }],
    );
    return unsent_files.length === 0 || record.source_deleted_at !== null
      ? record
      : { ...record, unsent_files };
  });
}
