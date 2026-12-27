import { randomUUID } from "node:crypto";
import {
  SENT_FILES_MAX,
  type SessionId,
  SLACK_FEATURES,
  SLACK_NOTICE_VERSIONS,
  UNFINISHED_TURN_STATUSES,
} from "@werft-ai/contracts";
import {
  type FileSender,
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
import { and, asc, eq, type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sessionSentFiles as f, slackOutbox } from "../schema.ts";
import {
  attemptChecksFiles,
  checkpointRevisionOfTurn,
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
 * The link an answer of the session goes to now, in a thread whose app may
 * post files: null for a session with none, whose picks would go nowhere.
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

type SentFilesLink = {
  /** The link whose thread the session's files go to now, if any. */
  linkOf(call: Parameters<FileSender["pick"]>[0]): Promise<string | null>;
};

export function createPostgresSentFiles(
  db: Database,
): FileSender & SentFilesLink & WorkerSentFilesStore & SentFilesStore {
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
      held: await sentFilesHeld(db, { linkId, turn: of.turn }),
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

  const linkOf: SentFilesLink["linkOf"] = async ({ sessionId, attemptId }) => {
    const [row] = rowsOf<{ link: string | null }>(
      await db.execute(sql`
        SELECT CASE WHEN ${attemptChecksFiles(sql`${attemptId}`)}
          THEN ${takesFiles(sql`${sessionId}::uuid`)} END AS link`),
    );
    return row?.link ?? null;
  };

  return {
    linkOf,
    availableTo: async (call) => (await linkOf(call)) !== null,

    pick({ sessionId, attemptId }, paths) {
      return db.transaction(async (tx) => {
        // Locked, so the turn's end and another pick wait for this one.
        const [turn] = rowsOf<{ sequence: number; link: string | null }>(
          await tx.execute(sql`
            SELECT t.sequence, ${takesFiles(sql`t.session_id`)} AS link
            ${fromTurns("t")}
            WHERE t.session_id = ${sessionId}::uuid
              AND t.attempt_id = ${attemptId} AND t.status = 'running'
              AND ${attemptChecksFiles(sql`${attemptId}`)}
            FOR UPDATE OF t`),
        );
        if (turn === undefined || turn.link === null) return "no_turn";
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
        await tx
          .update(f)
          .set({ nextAt: sql`now() + ${ms(PICKED_LOOK_MS)}` })
          .where(filesOf(of));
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

/** The turns with the files their agent picked that are not in Slack. */
export async function withUnsentFiles<T extends TurnRecord>(
  db: Database,
  sessionId: string,
  records: T[],
): Promise<T[]> {
  const rows = await db
    .select({ turn: f.turnSequence, path: f.path, reason: f.kept })
    .from(f)
    .where(and(eq(f.sessionId, sessionId), eq(f.state, "kept")))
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
