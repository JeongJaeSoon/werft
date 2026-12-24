import type {
  DeletionRecords,
  SurfaceInstallPurgeRecord,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { transactionWithBindingRetry } from "../control-shared.ts";
import {
  deleteChannelSummary,
  dropBufferedInputs,
} from "../conversations/index.ts";
import { dbNow } from "../db-clock.ts";
import {
  claimDeletionRecord,
  deletionRecordNotWritten,
  madeBy,
  recordDeletion,
} from "../deletion-records.ts";
import type { Database } from "../queries.ts";
import {
  closeSessionRow,
  INSTALLATION_STORAGE_SCOPE,
  leaveToPurge,
  lockSessionForControl,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { revokeUnlessVerifiedSince } from "./slack-install-states.ts";

const BOOKINGS_PER_RUN = 20;

/** Rows removed or emptied, per kind of record; a booking sums its passes. */
export type SlackUninstallPurgeCounts = Record<string, number>;

export type SlackUninstallPurgeRun = {
  /** Bookings with nothing left to delete. */
  finished: number;
  /** Bookings a later pass has to come back to. */
  waiting: number;
  failed: number;
};

type Install = {
  installation_id: string;
  workspace_id: string;
  app_id: string;
  team_id: string;
};

type Booking = Install & { id: string; counts: SlackUninstallPurgeCounts };

/** A workspace's bookings past their deadline and not finished, oldest first. */
export async function overdueSlackUninstallsOf(
  db: Database,
  workspaceId: string,
  now: Date,
) {
  return rowsOf<{
    installationId: string;
    teamId: string;
    agentName: string | null;
    dueAt: string;
  }>(
    await db.execute(sql`
      SELECT p.installation_id AS "installationId", i.team_id AS "teamId",
        p.due_at AS "dueAt",
        (SELECT g.name FROM agents g
          WHERE g.workspace_id = p.workspace_id AND g.id IN (
            SELECT a.agent_id FROM slack_apps a
            WHERE a.workspace_id = p.workspace_id AND a.app_id = i.app_id
            UNION
            SELECT n.agent_id FROM agent_identities n
            WHERE n.installation_id = p.installation_id)
          ORDER BY g.id LIMIT 1) AS "agentName"
      FROM slack_uninstall_purges p
      JOIN slack_installations i ON i.id = p.installation_id
      WHERE p.workspace_id = ${workspaceId}::uuid
        AND p.cancelled_at IS NULL AND p.finished_at IS NULL
        AND p.due_at < ${now.toISOString()}::timestamptz
      ORDER BY p.due_at LIMIT 100`),
  ).map((row) => ({ ...row, dueAt: new Date(row.dueAt) }));
}

const dueBookings = (now: Date, only: SQL) => sql`
  SELECT p.id, p.installation_id, p.workspace_id, i.app_id, i.team_id, p.counts
  FROM slack_uninstall_purges p
  JOIN slack_installations i ON i.id = p.installation_id
  WHERE p.cancelled_at IS NULL AND p.finished_at IS NULL
    AND p.purge_after <= ${now.toISOString()}::timestamptz
    AND i.status <> 'verified' AND ${only}
  ORDER BY p.purge_after`;

/**
 * The records an app's conversations keep from the install's team: held
 * messages, engagements, judgments, channel summaries and the sealed input of
 * unanswered turns. An agent that already has another verified install in the
 * team keeps them, as after a reinstall. With `upTo`, those made by then, and
 * a summary whole.
 */
async function purgeConversationRecords(
  tx: Database,
  b: Install,
  upTo?: string,
): Promise<{ counts: SlackUninstallPurgeCounts; waiting: boolean }> {
  const agents = sql`(
    SELECT owned.agent_id FROM (
      SELECT agent_id FROM slack_apps
      WHERE workspace_id = ${b.workspace_id}::uuid AND app_id = ${b.app_id}
      UNION
      SELECT agent_id FROM agent_identities
      WHERE installation_id = ${b.installation_id}::uuid
    ) owned
    WHERE owned.agent_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM slack_apps a
      JOIN slack_installations l
        ON l.workspace_id = a.workspace_id AND l.app_id = a.app_id
      WHERE a.agent_id = owned.agent_id AND l.team_id = ${b.team_id}
        AND l.status = 'verified'))`;

  const held = rowsOf<{ id: string }>(
    await tx.execute(sql`
      SELECT id FROM conversation_inputs
      WHERE workspace_id = ${b.workspace_id}::uuid AND agent_id IN ${agents}
        AND slack_team_id = ${b.team_id} AND buffer_expires_at IS NOT NULL
        ${madeBy("received_at", upTo)}`),
  ).map((row) => row.id);

  // A summary is one per channel for every agent in it, so it stays while
  // another installed agent talks there.
  const channels = rowsOf<{ channel_id: string }>(
    await tx.execute(sql`
      SELECT s.channel_id FROM channel_summaries s
      WHERE s.workspace_id = ${b.workspace_id}::uuid AND s.team_id = ${b.team_id}
        AND EXISTS (SELECT 1 FROM conversations c
          WHERE (c.workspace_id, c.team_id, c.channel_id) =
              (s.workspace_id, s.team_id, s.channel_id)
            AND c.agent_id IN ${agents})
        AND NOT EXISTS (SELECT 1 FROM conversations c
          JOIN slack_apps a
            ON a.workspace_id = c.workspace_id AND a.agent_id = c.agent_id
          JOIN slack_installations l
            ON l.workspace_id = a.workspace_id AND l.app_id = a.app_id
              AND l.team_id = c.team_id
          WHERE (c.workspace_id, c.team_id, c.channel_id) =
              (s.workspace_id, s.team_id, s.channel_id)
            AND l.status = 'verified')`),
  );
  let summaryLines = 0;
  for (const { channel_id } of channels) {
    const summary = await deleteChannelSummary(tx, {
      workspaceId: b.workspace_id,
      teamId: b.team_id,
      channelId: channel_id,
    });
    summaryLines += summary.lines;
  }

  // Who wrote a channel's posts is one for every agent in it too, and is of
  // DMs as well, which only their topics name.
  const channelsOf = (of: SQL) => sql`(
    SELECT COALESCE(t.slack_channel_id, c.channel_id) AS channel_id
    FROM conversations c
    LEFT JOIN conversation_topics t ON t.conversation_id = c.id
    WHERE c.workspace_id = ${b.workspace_id}::uuid AND c.agent_id IN ${of}
      AND COALESCE(t.slack_team_id, c.team_id) = ${b.team_id})`;
  await tx.execute(sql`
    DELETE FROM slack_post_authors
    WHERE workspace_id = ${b.workspace_id}::uuid AND team_id = ${b.team_id}
      ${madeBy("checked_at", upTo)}
      AND channel_id IN (
        SELECT channel_id FROM ${channelsOf(agents)} theirs
        EXCEPT
        SELECT channel_id FROM ${channelsOf(sql`(
          SELECT a.agent_id FROM slack_apps a
          JOIN slack_installations l
            ON l.workspace_id = a.workspace_id AND l.app_id = a.app_id
          WHERE a.workspace_id = ${b.workspace_id}::uuid
            AND l.team_id = ${b.team_id} AND l.status = 'verified')`)} others)`);

  const engagements = rowsOf(
    await tx.execute(sql`
      DELETE FROM conversation_engagements
      WHERE workspace_id = ${b.workspace_id}::uuid AND team_id = ${b.team_id}
        AND agent_id IN ${agents} ${madeBy("created_at", upTo)}
      RETURNING ts`),
  ).length;
  const buffered = await dropBufferedInputs(tx, held);
  const judgments = rowsOf(
    await tx.execute(sql`
      DELETE FROM conversation_judgments
      WHERE workspace_id = ${b.workspace_id}::uuid
        AND slack_team_id = ${b.team_id} AND agent_id IN ${agents}
        ${madeBy("created_at", upTo)}
      RETURNING id`),
  ).length;

  // Whatever a row's state: nothing of a revoked install is sent.
  const outbox = rowsOf(
    await tx.execute(sql`
      UPDATE slack_outbox
      SET body = (body - 'blocks') || '{"text": ""}'::jsonb
      WHERE installation_id = ${b.installation_id}::uuid
        ${madeBy("created_at", upTo)}
        AND body IS DISTINCT FROM (body - 'blocks') || '{"text": ""}'::jsonb
      RETURNING id`),
  ).length;

  const installTurns = sql`
    SELECT id FROM conversation_turns
    WHERE slack_installation_id = ${b.installation_id}::uuid
      ${madeBy("created_at", upTo)}`;
  const sealedInputs = rowsOf(
    await tx.execute(sql`
      UPDATE conversation_turn_queue
      SET search_pass = NULL, turn_nonce = NULL, turn_ciphertext = NULL,
        input_kept_until = NULL, input_unanswered_at = NULL
      WHERE turn_id IN (${installTurns}) AND state <> 'queued'
        AND turn_nonce IS NOT NULL
      RETURNING turn_id`),
  ).length;
  // A queued turn may not be emptied; the queue ends it on its own.
  const queued = rowsOf(
    await tx.execute(sql`
      SELECT 1 FROM conversation_turn_queue
      WHERE turn_id IN (${installTurns}) AND state = 'queued' LIMIT 1`),
  ).length;

  return {
    counts: {
      buffered,
      engagements,
      judgments,
      channel_summaries: channels.length,
      summary_lines: summaryLines,
      sealed_inputs: sealedInputs,
      outbox,
    },
    waiting: queued > 0,
  };
}

/** Sessions a mention or DM through the install opened, not yet handed over. */
const startedSessions = (b: Install) => sql`
  SELECT DISTINCT s.id FROM session_links l
  JOIN sessions s ON s.id = l.session_id
  WHERE l.installation_id = ${b.installation_id}::uuid
    AND s.workspace_id = ${b.workspace_id}::uuid
    AND s.channel = 'slack'
    AND l.installation_id = (SELECT f.installation_id FROM session_links f
      WHERE f.session_id = s.id ORDER BY f.created_at, f.id LIMIT 1)
    AND NOT EXISTS (SELECT 1 FROM session_cleanups c
      WHERE c.session_id = s.id AND c.state IN ('purging', 'purged'))`;

/**
 * Closes the session as an operator's close does and, once nothing runs for
 * it and its workspace is given up, leaves it to the session purge job, which
 * also removes its stored objects and records the deletion.
 */
function handOver(
  db: Database,
  now: Date,
  bookingId: string,
  sessionId: string,
) {
  return transactionWithBindingRetry(db, async (tx, attempt) => {
    const session = await lockSessionForControl(tx, { sessionId, attempt });
    if (!session) return undefined;
    await tx.execute(sql`
      SELECT 1 FROM slack_installations i
      JOIN slack_uninstall_purges p ON p.installation_id = i.id
      WHERE p.id = ${bookingId}::uuid
      FOR SHARE OF i`);
    const [booking] = rowsOf<Booking>(
      await tx.execute(dueBookings(now, sql`p.id = ${bookingId}::uuid`)),
    );
    if (!booking) return undefined;
    if (session.admissionState !== "closed") {
      await closeSessionRow(
        tx,
        session,
        now,
        "superseded by a removed Slack install",
      );
    }
    const busy = rowsOf(
      await tx.execute(sql`
        SELECT 1 FROM sessions s WHERE s.id = ${sessionId}::uuid AND (
          s.workspace_retained_until > now()
          OR s.workspace_reclaim_id IS NOT NULL
          OR EXISTS (SELECT 1 FROM worker_launches wl
            WHERE (wl.session_id = s.id OR wl.execution_id = s.execution_id)
              AND wl.slot_released_at IS NULL))`),
    );
    if (busy.length > 0) return "waiting" as const;
    await leaveToPurge(tx, sessionId);
    await tx.execute(sql`
      UPDATE slack_uninstall_purges
      SET session_ids = array_append(session_ids, ${sessionId}::uuid)
      WHERE id = ${bookingId}::uuid`);
    return "handed" as const;
  });
}

/**
 * The install's Slack messages taken into sessions it did not start: a web
 * session whose thread it joined keeps what was written on the web and what
 * the agent answered, without them. A turn yet to run keeps its message.
 */
async function emptyJoinedTurns(tx: Database, b: Install, upTo?: string) {
  const [row] = rowsOf<{ emptied: number; unrun: number }>(
    await tx.execute(sql`
      WITH held AS (
        SELECT t.id, t.status, octet_length(t.message) AS bytes FROM turns t
        WHERE t.channel = 'slack' AND t.message <> ''
          AND t.slack_message ->> 'team_id' = ${b.team_id}
          ${madeBy("t.created_at", upTo)}
          AND t.session_id IN (
            SELECT l.session_id FROM session_links l
            JOIN sessions s ON s.id = l.session_id
            WHERE l.installation_id = ${b.installation_id}::uuid
              AND s.workspace_id = ${b.workspace_id}::uuid
              AND NOT (s.channel IS NOT DISTINCT FROM 'slack'
                AND l.installation_id = (SELECT f.installation_id
                  FROM session_links f WHERE f.session_id = s.id
                  ORDER BY f.created_at, f.id LIMIT 1)))
        FOR UPDATE OF t),
      emptied AS (
        UPDATE turns SET message = '' FROM held
        WHERE turns.id = held.id AND held.status NOT IN ('queued', 'running')
        RETURNING held.bytes),
      freed AS (
        UPDATE storage_usage
        SET bytes = greatest(storage_usage.bytes
          - (SELECT coalesce(sum(bytes), 0) FROM emptied), 0),
          updated_at = now()
        WHERE scope = ${INSTALLATION_STORAGE_SCOPE}
          AND (SELECT coalesce(sum(bytes), 0) FROM emptied) > 0
        RETURNING 1)
      SELECT (SELECT count(*) FROM emptied)::int AS emptied,
        (SELECT count(*) FROM held
          WHERE status IN ('queued', 'running'))::int AS unrun`),
  );
  return { emptied: row?.emptied ?? 0, waiting: (row?.unrun ?? 0) > 0 };
}

const sum = (a: SlackUninstallPurgeCounts, b: SlackUninstallPurgeCounts) => {
  const total = { ...a };
  for (const [kind, n] of Object.entries(b)) {
    total[kind] = (total[kind] ?? 0) + n;
  }
  return total;
};

/**
 * Deletes, from the booked day on, what a removed Slack install brought in.
 * The booking row stays as the record of what went and when. Each pass that
 * deletes anything, and the last one, writes a deletion record, or deletes
 * nothing: one that waits on a running turn has deleted most of it already.
 */
export function createPostgresSlackUninstallPurge(
  db: Database,
  deletions: DeletionRecords,
) {
  const purgeRecords = (now: Date, bookingId: string, busy: number) =>
    db.transaction(async (tx) => {
      // A reinstall verifies under this lock, so it either cancels the booking
      // first or waits until this pass is over.
      await tx.execute(sql`
        SELECT 1 FROM slack_installations i
        JOIN slack_uninstall_purges p ON p.installation_id = i.id
        WHERE p.id = ${bookingId}::uuid
        FOR NO KEY UPDATE OF i`);
      const [booking] = rowsOf<Booking>(
        await tx.execute(dueBookings(now, sql`p.id = ${bookingId}::uuid`)),
      );
      if (!booking) return undefined;
      const records = await purgeConversationRecords(tx, booking);
      const turns = await emptyJoinedTurns(tx, booking);
      const counts = { ...records.counts, joined_turns: turns.emptied };
      const waiting = records.waiting || turns.waiting || busy > 0;
      await tx.execute(sql`
        UPDATE slack_uninstall_purges
        SET counts = ${JSON.stringify(sum(booking.counts, counts))}::jsonb,
          finished_at = ${waiting ? sql`NULL` : sql`now()`}
        WHERE id = ${bookingId}::uuid`);
      // The last pass has a record even with nothing left to delete: what the
      // app held may have gone when its channels closed, and a backup has it.
      if (!waiting || Object.values(counts).some((n) => n > 0)) {
        await recordDeletion(tx, deletions, {
          workspace_id: booking.workspace_id,
          kind: "slack_install_purged",
          at: await dbNow(tx),
          installation_id: booking.installation_id,
        });
      }
      return waiting ? ("waiting" as const) : ("finished" as const);
    });

  const purge = async (now: Date, booking: Booking) => {
    const sessions = rowsOf<{ id: string }>(
      await db.execute(startedSessions(booking)),
    );
    let busy = 0;
    for (const { id } of sessions) {
      if ((await handOver(db, now, booking.id, id)) === "waiting") busy += 1;
    }
    return purgeRecords(now, booking.id, busy);
  };

  return {
    /** Bookings past their 14th business day that are neither done nor cancelled. */
    async overdue(now: Date, limit = BOOKINGS_PER_RUN) {
      return rowsOf<{ installationId: string; dueAt: string }>(
        await db.execute(sql`
          SELECT installation_id AS "installationId", due_at AS "dueAt"
          FROM slack_uninstall_purges
          WHERE cancelled_at IS NULL AND finished_at IS NULL
            AND due_at < ${now.toISOString()}::timestamptz
          ORDER BY due_at LIMIT ${limit}`),
      ).map((row) => ({
        installationId: row.installationId,
        dueAt: new Date(row.dueAt),
      }));
    },

    async run(
      now: Date,
      onFailure: (error: unknown) => void,
    ): Promise<SlackUninstallPurgeRun> {
      const due = rowsOf<Booking>(
        await db.execute(
          sql`${dueBookings(now, sql`TRUE`)} LIMIT ${BOOKINGS_PER_RUN}`,
        ),
      );
      const run = { finished: 0, waiting: 0, failed: 0 };
      for (const booking of due) {
        try {
          const outcome = await purge(now, booking);
          if (outcome) run[outcome] += 1;
        } catch (error) {
          run.failed += 1;
          onFailure(error);
          // The store would keep each of the rest waiting as long.
          if (deletionRecordNotWritten(error)) break;
        }
      }
      return run;
    },
  };
}

/**
 * Carries out a recorded pass in a restored database: the install is revoked
 * again, and what it had brought in by the record's time goes. Its sessions
 * have records of their own. False when it was already.
 *
 * An install verified after the record keeps its connection and everything:
 * the pass did not commit, and a reinstall keeps what is not yet deleted.
 */
export function purgeSlackInstallAgain(
  db: Database,
  record: SurfaceInstallPurgeRecord,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    if (!(await claimDeletionRecord(tx, record))) return false;
    const [install] = rowsOf<Install>(
      await tx.execute(sql`
        SELECT id AS installation_id, workspace_id, app_id, team_id
        FROM slack_installations WHERE id = ${record.installation_id}::uuid`),
    );
    if (!install) return true;
    const revoked = await revokeUnlessVerifiedSince(
      tx,
      { appId: install.app_id, teamId: install.team_id },
      { sentAt: new Date(record.at), records: "disabled", restored: true },
    );
    if (revoked !== "revoked") return true;
    const records = await purgeConversationRecords(tx, install, record.at);
    const turns = await emptyJoinedTurns(tx, install, record.at);
    const sessions = rowsOf(await tx.execute(startedSessions(install)));
    // Whatever a pass would still have to come back for keeps its booking,
    // and so does a removal made after the pass.
    if (!records.waiting && !turns.waiting && sessions.length === 0) {
      await tx.execute(sql`
        UPDATE slack_uninstall_purges SET finished_at = now()
        WHERE installation_id = ${install.installation_id}::uuid
          AND revoked_at <= ${record.at}::timestamptz
          AND cancelled_at IS NULL AND finished_at IS NULL`);
    }
    return true;
  });
}
