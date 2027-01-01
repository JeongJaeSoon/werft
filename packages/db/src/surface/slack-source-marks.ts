import type {
  DeletionRecords,
  SurfaceMessageDeletionRecord,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import {
  createPostgresTaskProposalStore,
  dropBufferedMessage,
  dropChannelSummaryLinesOf,
  dropFollowUpsOfSource,
  dropTopicSummariesOfSource,
  dropUnansweredInputsOf,
  editBufferedMessage,
  JUDGMENT_BUFFER_TTL_MS,
  lockSlackChannelMarks,
  lockSlackSourceMark,
  sourceSetHoldsMark,
  tellTalksOfSource,
} from "../conversations/index.ts";
import {
  claimDeletionRecord,
  holdDeletionRecord,
  storePendingRecord,
} from "../deletion-records.ts";
import { emptyHandoffWordsOfSource } from "../handoffs/index.ts";
import type { Database } from "../queries.ts";
import { draftCameOf } from "../routines/index.ts";
import {
  type Expression,
  expression,
  keepEditedMessage,
  stopSessionsOnDeletedSource,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { endWaitsOfSource } from "../waits/index.ts";
import {
  dropRoutineDraftsOf,
  dropSessionAddressesOfDeleted,
  dropTopicAddressesOfDeleted,
} from "./assistant-deletions.ts";
import {
  applyEditedText,
  type EditedOriginal,
  type EditedTexts,
  editedTextKey,
  messageEnded,
  sealEditedText,
} from "./edited-texts.ts";
import { dropSlackFile } from "./session-files.ts";
import { dropSlackPostAuthors } from "./slack-post-authors.ts";
import { slackSourceDeletionParticipation } from "./source-deletion-participation.ts";

/**
 * How long a mark of a message nothing points at is kept: the judgment
 * buffer's lifetime and an hour's grace, in which the message itself may
 * still arrive after its delete or edit.
 */
export const SLACK_SOURCE_MARK_UNKNOWN_RETENTION_MS =
  JUDGMENT_BUFFER_TTL_MS + 60 * 60_000;

/** A Slack message in one workspace and the time Slack gives its change. */
export type SlackSourceMark = {
  workspaceId: string;
  teamId: string;
  channelId: string;
  ts: string;
  at: Date;
};

/** The columns of one mark row, for a judgment over it. */
export type SlackSourceMarkColumns = {
  workspaceId: Expression;
  teamId: Expression;
  channelId: Expression;
  ts: Expression;
};

/**
 * Whether Werft keeps something that points at the marked message, so its
 * mark stays: something said from it, a routine's draft made from it, or a
 * session whose files came of it.
 */
export const knownSlackSource = (mark: SlackSourceMarkColumns): SQL =>
  sql`(${saidFromSlackSource(mark)} OR ${draftCameOf(mark)}
    OR EXISTS (
    SELECT 1 FROM session_file_origins o
    WHERE o.workspace_id = ${mark.workspaceId}
      AND o.team_id = ${mark.teamId}
      AND o.channel_id = ${mark.channelId}
      AND o.ts = ${mark.ts}))`;

/**
 * An input or engagement row of any agent in the workspace, or a turn, Slack
 * outbox row or channel summary line with the message among its sources.
 */
export function saidFromSlackSource(mark: SlackSourceMarkColumns): SQL {
  return sql`(EXISTS (
    SELECT 1 FROM conversation_inputs i
    WHERE i.workspace_id = ${mark.workspaceId}
      AND i.slack_team_id = ${mark.teamId}
      AND i.slack_channel_id = ${mark.channelId}
      AND i.slack_ts = ${mark.ts})
    OR EXISTS (
    SELECT 1 FROM conversation_engagements e
    WHERE e.workspace_id = ${mark.workspaceId}
      AND e.team_id = ${mark.teamId}
      AND e.channel_id = ${mark.channelId}
      AND e.ts = ${mark.ts})
    OR ${sourceSetHoldsMark(mark)}
    OR EXISTS (
    SELECT 1 FROM channel_summary_line_sources s
    WHERE s.workspace_id = ${mark.workspaceId}
      AND s.team_id = ${mark.teamId}
      AND s.channel_id = ${mark.channelId}
      AND s.ts = ${mark.ts}))`;
}

/**
 * Whether the marked message is a post of an agent's. Its delete mark stays as
 * long as the record of the post, and no reader of what the agent said reads
 * it again (POST_DELETED). An edit mark does not: the agent edits its own.
 */
const ownPost = (mark: SlackSourceMarkColumns): SQL => sql`EXISTS (
  SELECT 1 FROM slack_outbox own
  WHERE own.workspace_id = ${mark.workspaceId}
    AND own.channel_id = ${mark.channelId}
    AND own.slack_ts = ${mark.ts})`;

export { lockSlackSourceMark };

const takenBy = async (
  tx: Database,
  agentId: string,
  mark: SlackSourceMark,
): Promise<boolean> =>
  rowsOf(
    await tx.execute(sql`
      SELECT 1 FROM conversation_inputs
      WHERE agent_id = ${agentId}::uuid AND slack_team_id = ${mark.teamId}
        AND slack_channel_id = ${mark.channelId} AND slack_ts = ${mark.ts}`),
  ).length > 0;

export function createPostgresSlackSourceMarkStore(
  db: Database,
  records: DeletionRecords = "disabled",
  editedTexts?: EditedTexts,
): {
  markDeleted(mark: SlackSourceMark): Promise<"recorded" | "duplicate">;
  /**
   * `body` is the edited text as the judgment buffer holds one; `original`
   * the text as Slack wrote it, given for an agent the message itself may
   * still come to; `input` the text as that agent's turn would have it, null
   * for one a turn takes none of, and `by` the Slack user who edited it.
   */
  markEdited(
    mark: SlackSourceMark,
    body?: string,
    original?: EditedOriginal,
    input?: { agentId: string; by: string | null; text: string | null },
  ): Promise<"recorded" | "deleted">;
  dropFile(file: Parameters<typeof dropSlackFile>[1]): Promise<void>;
} {
  const key = (mark: SlackSourceMark) =>
    sql`${mark.workspaceId}::uuid, ${mark.teamId}, ${mark.channelId}, ${mark.ts}`;
  // A judgment over the message compares this time with when it read its input,
  // so it is taken last before the commit, not at the transaction's start: a
  // mark that waited on a lock is not dated before a read that could not see
  // it.
  const stampedLast = (
    table: "deleted_sources" | "edited_sources",
    mark: SlackSourceMark,
  ) => sql`
    UPDATE ${sql.raw(table)} SET marked_at = clock_timestamp()
    WHERE (workspace_id, team_id, channel_id, ts) = (${key(mark)})`;
  /** Under the mark's lock, before the delete takes what it asks for. */
  const holdRecord = async (tx: Database, mark: SlackSourceMark) => {
    const columns = {
      workspaceId: expression(sql`${mark.workspaceId}::uuid`),
      teamId: expression(sql`${mark.teamId}::text`),
      channelId: expression(sql`${mark.channelId}::text`),
      ts: expression(sql`${mark.ts}::text`),
    };
    const [held] = rowsOf<{ known: boolean }>(
      await tx.execute(
        sql`SELECT ${ownPost(columns)} OR ${knownSlackSource(columns)} AS known`,
      ),
    );
    if (!held?.known) return null;
    return holdDeletionRecord(tx, records, {
      workspace_id: mark.workspaceId,
      kind: "slack_message_deleted",
      at: mark.at,
      team_id: mark.teamId,
      channel_id: mark.channelId,
      ts: mark.ts,
    });
  };
  return {
    // The queue's lock before any outbox or buffer row, as a channel's
    // emergency stop takes them.
    async markDeleted(mark) {
      const { recorded, held } = await db.transaction(async (tx) => {
        await tx.execute(lockSlackChannelMarks(mark, "shared"));
        await tx.execute(lockSlackSourceMark(mark));
        const held = records === "disabled" ? null : await holdRecord(tx, mark);
        const inserted = await tx.execute(sql`
          INSERT INTO deleted_sources (workspace_id, team_id, channel_id, ts, deleted_at)
          VALUES (${key(mark)}, ${mark.at.toISOString()}::timestamptz)
          ON CONFLICT (workspace_id, team_id, channel_id, ts) DO UPDATE
            SET reason = 'slack_deleted', deleted_at = EXCLUDED.deleted_at
            WHERE deleted_sources.reason = 'admin_deleted'
          RETURNING ts`);
        // Before the inputs go, which say where a web message was.
        await dropTopicAddressesOfDeleted(tx, mark);
        await dropRoutineDraftsOf(tx, mark);
        // A follow-up or a wait that rests on it wakes no turn, and keeps no
        // note. Its try takes the queue's lock: before any buffer or outbox row below.
        await dropFollowUpsOfSource(tx, mark);
        await endWaitsOfSource(tx, mark);
        await tx.execute(sql`
          DELETE FROM edited_sources
          WHERE (workspace_id, team_id, channel_id, ts) = (${key(mark)})`);
        await dropChannelSummaryLinesOf(tx, mark);
        await dropTopicSummariesOfSource(tx, mark);
        await dropSlackPostAuthors(tx, mark, [mark.ts]);
        // Ahead of its lifetime: a deleted message leaves no buffered row.
        await dropBufferedMessage(tx, mark);
        // Ahead of its days: a deleted message keeps no unanswered input.
        await dropUnansweredInputsOf(tx, mark);
        await emptyHandoffWordsOfSource(tx, mark);
        // A task proposed from it, still open, is no longer one to start.
        await createPostgresTaskProposalStore(tx).withdrawOfSource(mark);
        if (rowsOf(inserted).length === 0) {
          return { recorded: "duplicate" as const, held };
        }
        await tellTalksOfSource(tx, mark);
        await tx.execute(stampedLast("deleted_sources", mark));
        return { recorded: "recorded" as const, held };
      });
      // Not waited for: Slack wants its answer within 3 s, whatever the
      // object store does. The reconciler writes the ones left.
      if (records !== "disabled" && held !== null) {
        storePendingRecord(db, records, held).catch(() => {});
      }
      // After the mark commits, each session in its own transaction under
      // the control lock order (launch, then session), never inside the
      // mark lock. A redelivered delete reaches here as a duplicate and
      // stops whatever a failure left running.
      await stopSessionsOnDeletedSource(
        db,
        mark,
        slackSourceDeletionParticipation,
      );
      // Once they stopped, so that nothing they come upon is kept after.
      await dropSessionAddressesOfDeleted(db, mark);
      return recorded;
    },
    async markEdited(mark, body, original, input) {
      const textKey =
        editedTexts === undefined || original === undefined
          ? null
          : await editedTextKey(editedTexts.secretKey);
      const recorded = await db.transaction(async (tx) => {
        await tx.execute(lockSlackChannelMarks(mark, "shared"));
        await tx.execute(lockSlackSourceMark(mark));
        // Kept only for an agent that has not taken the message, whose edits
        // then follow its input, and whose inbox is not done with it.
        const sealed =
          textKey === null ||
          original === undefined ||
          (await takenBy(tx, original.agentId, mark)) ||
          (await messageEnded(tx, mark, original))
            ? null
            : sealEditedText(textKey, mark, mark.at, original.text);
        // The later edit's text, or none; the same edit, told to another
        // agent's app, takes away none.
        const kept = (column: "edited_nonce" | "edited_ciphertext") => {
          const name = sql.raw(column);
          return sql`${name} = CASE
            WHEN EXCLUDED.edited_at > edited_sources.edited_at THEN EXCLUDED.${name}
            WHEN EXCLUDED.edited_at = edited_sources.edited_at
              THEN CASE WHEN EXCLUDED.edited_ciphertext IS NULL
                THEN edited_sources.${name} ELSE EXCLUDED.${name} END
            ELSE edited_sources.${name} END`;
        };
        const written = await tx.execute(sql`
        INSERT INTO edited_sources (workspace_id, team_id, channel_id, ts, edited_at,
          edited_nonce, edited_ciphertext)
        SELECT ${key(mark)}, ${mark.at.toISOString()}::timestamptz,
          ${sealed?.nonce ?? null}::bytea, ${sealed?.ciphertext ?? null}::bytea
        WHERE NOT EXISTS (
          SELECT 1 FROM deleted_sources
          WHERE (workspace_id, team_id, channel_id, ts) = (${key(mark)})
        )
        ON CONFLICT (workspace_id, team_id, channel_id, ts) DO UPDATE
          SET edited_at = GREATEST(edited_sources.edited_at, EXCLUDED.edited_at),
              marked_at = CASE WHEN EXCLUDED.edited_at > edited_sources.edited_at
                THEN now() ELSE edited_sources.marked_at END,
              ${kept("edited_nonce")}, ${kept("edited_ciphertext")}
        RETURNING ts, edited_at, marked_at = now() AS changed,
          edited_at = ${mark.at.toISOString()}::timestamptz AS latest`);
        // A line made from the text before the edit goes, as a deleted
        // source's does; one made from the edited text stays.
        const [stored] = rowsOf<{
          edited_at: Date | string;
          changed: boolean;
          latest: boolean;
        }>(written);
        const editedAt =
          stored === undefined ? undefined : new Date(stored.edited_at);
        await dropChannelSummaryLinesOf(tx, mark, editedAt);
        await dropTopicSummariesOfSource(tx, mark, editedAt);
        // A buffered message is judged by its latest text, its own row's; an
        // edit Slack gave with no text leaves none to judge.
        if (stored !== undefined) {
          let { changed } = stored;
          if (body !== undefined) {
            const rows = await editBufferedMessage(tx, { ...mark, body });
            changed ||= rows > 0;
          } else if (stored.latest) {
            // Only when it is the latest edit: an older one arriving late
            // leaves the newer text held.
            await dropBufferedMessage(tx, mark);
          }
          // The same edit told again changed no text, so a judgment that read
          // the text it left is not void.
          if (changed) await tx.execute(stampedLast("edited_sources", mark));
        }
        return rowsOf(written).length > 0;
      });
      if (!recorded) return "deleted";
      // After the mark commits: a hand-over holds its session's turns and
      // waits for the mark.
      if (input !== undefined)
        await keepEditedMessage(db, { ...mark, ...input });
      if (editedTexts !== undefined && original !== undefined) {
        await applyEditedText(db, editedTexts, mark);
      }
      return "recorded";
    },
    dropFile: (file) => dropSlackFile(db, file),
  };
}

/**
 * Carries out a recorded Slack delete in a restored database. False when it
 * was already. Marked applied last, so that a start cut short before the
 * sessions stopped does it over.
 */
export async function deleteSlackMessageAgain(
  db: Database,
  record: SurfaceMessageDeletionRecord,
): Promise<boolean> {
  const [workspace] = rowsOf(
    await db.execute(
      sql`SELECT 1 FROM workspaces WHERE id = ${record.workspace_id}::uuid`,
    ),
  );
  if (workspace !== undefined) {
    await createPostgresSlackSourceMarkStore(db).markDeleted({
      workspaceId: record.workspace_id,
      teamId: record.team_id,
      channelId: record.channel_id,
      ts: record.ts,
      at: new Date(record.at),
    });
  }
  return claimDeletionRecord(db, record);
}

/**
 * Removes delete and edit marks made more than `retentionMs` ago whose
 * message nothing points at (`known`, knownSlackSource by default), but the
 * delete marks of an agent's own posts, up to
 * `limit` of each. Returns how many of each it removed; a dry run counts
 * them. The reconciler runs it every pass.
 *
 * An owner's delete mark stays whatever points at it: Slack still gives the
 * message, and the mark is what refuses it. Slack's own delete of it turns
 * the mark into one that goes.
 */
export async function purgeUnknownSlackSourceMarks(
  db: Database,
  options: {
    limit: number;
    dryRun: boolean;
    retentionMs?: number;
    known?: (mark: SlackSourceMarkColumns) => SQL;
  },
): Promise<{ deleted: number; edited: number }> {
  const retentionMs =
    options.retentionMs ?? SLACK_SOURCE_MARK_UNKNOWN_RETENTION_MS;
  const known = options.known ?? knownSlackSource;
  const purge = async (table: "deleted_sources" | "edited_sources") => {
    const name = sql.raw(table);
    const mark = {
      workspaceId: expression(sql`m.workspace_id`),
      teamId: expression(sql`m.team_id`),
      channelId: expression(sql`m.channel_id`),
      ts: expression(sql`m.ts`),
    };
    const expired = sql`
      SELECT m.workspace_id, m.team_id, m.channel_id, m.ts FROM ${name} m
      WHERE m.marked_at < now() - make_interval(secs => ${retentionMs / 1000})
        AND NOT (${known(mark)})
        ${
          table === "deleted_sources"
            ? sql`AND m.reason <> 'admin_deleted' AND NOT ${ownPost(mark)}`
            : sql``
        }
      ORDER BY m.marked_at
      LIMIT ${options.limit}`;
    const result = await db.execute(
      options.dryRun
        ? expired
        : sql`
      DELETE FROM ${name}
      WHERE (workspace_id, team_id, channel_id, ts) IN (${expired} FOR UPDATE OF m SKIP LOCKED)
      RETURNING ts`,
    );
    return rowsOf(result).length;
  };
  return {
    deleted: await purge("deleted_sources"),
    edited: await purge("edited_sources"),
  };
}
