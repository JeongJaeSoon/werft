import { randomUUID } from "node:crypto";
import {
  CarriedInboundChanged,
  InboundPostTaken,
  type SurfaceInboundClaim,
  type SurfaceInboundEventStore,
  type SurfaceInboundFence,
} from "@werft-ai/platform";
import { and, eq, gt, inArray, sql } from "drizzle-orm";
import { workspaceStopHolds } from "../access-control/index.ts";
import {
  dropBufferedInputs,
  holdBufferedInput,
  takeSlackTurnInput,
} from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { slackInboundEvents, slackInstallations } from "../schema.ts";
import { wakeSlack } from "../slack-wake.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  applyEditedText,
  type EditedPlace,
  type EditedTexts,
  releaseEditedTexts,
  releaseUnawaited,
} from "./edited-texts.ts";
import { m1GateOpenForWrite } from "./m1-judgments.ts";
import { released } from "./slack-shared.ts";

const t = slackInboundEvents;

/**
 * Whether a payload is a bot's post: the one test intake and the session
 * handler make (slack-events-service.ts, slack-session-handler.ts), a bot_id
 * on the event, which the redaction of a pending channel's event keeps.
 */
function fromBot(payload: Record<string, unknown>): boolean {
  const event = payload.event as { bot_id?: unknown } | undefined;
  return event?.bot_id !== undefined;
}

/** Who wrote the message, or null for an event that names no one. */
function authorOf(payload: Record<string, unknown>): string | null {
  const event = payload.event as { user?: unknown } | undefined;
  return typeof event?.user === "string" ? event.user : null;
}

// Every lease judgment below is `now()` in the database, the clock the
// uninstall's superseded check also reads; no app clock enters it.
const leaseHeld = (fence: SurfaceInboundFence) =>
  and(
    eq(t.id, fence.id),
    eq(t.claimToken, fence.claimToken),
    gt(t.leaseExpiresAt, sql`now()`),
  );

const installationStatusOf = sql<SurfaceInboundClaim["installationStatus"]>`(
  SELECT i.status FROM ${slackInstallations} i
  WHERE i.app_id = slack_inbound_events.app_id
    AND i.team_id = slack_inbound_events.team_id
)`;

// A Slack message's own time, to the microsecond.
const MESSAGE_TS = /^[0-9]+[.][0-9]+$/;

// Channel order, the claim's ORDER BY and its head-of-lane test alike.
// event_time is Slack's, in whole seconds: within one, messages go as they
// were written, whichever Slack delivered first; an event with no message
// goes by when it arrived.
const order = (alias: string) =>
  sql.raw(
    `(COALESCE(${alias}.event_time, ${alias}.received_at),
      COALESCE(CASE WHEN ${alias}.payload->'event'->>'ts' ~ '${MESSAGE_TS.source}'
        THEN (${alias}.payload->'event'->>'ts')::numeric END,
        EXTRACT(EPOCH FROM ${alias}.received_at)),
      ${alias}.received_at, ${alias}.id)`,
  );

/** `order`'s second key, for the rows a claim hands out. */
function writtenAt(row: { payload: unknown; receivedAt: Date }): number {
  const ts = (row.payload as { event?: { ts?: unknown } } | null)?.event?.ts;
  return typeof ts === "string" && MESSAGE_TS.test(ts)
    ? Number(ts)
    : row.receivedAt.getTime() / 1000;
}

/**
 * The channel an event's row takes its turn in, `<slack_app_id>:<channel>`:
 * a DM is a channel too, and a channel event (a member, a rename, an
 * archive) waits in the line of the messages it changes the rules for, and an
 * emoji names the channel of the message it is on. Read from the payload,
 * which a received row keeps, so rows stored with a thread's conversation_key
 * line up with the rest of their channel. Null for an event that names no
 * channel. A Home tab is drawn in a line of its person's own: each drawing
 * replaces the last, so one begun earlier must not end later.
 */
const lane = (alias: string) =>
  sql.raw(
    `(${alias}.slack_app_id::text || ':' || NULLIF(CASE
      WHEN ${alias}.event_type = 'app_home_opened'
        THEN 'home:' || (${alias}.payload->'event'->>'user')
      WHEN jsonb_typeof(${alias}.payload->'event'->'channel') = 'string'
        THEN ${alias}.payload->'event'->>'channel'
      WHEN jsonb_typeof(${alias}.payload->'event'->'channel') = 'object'
        THEN ${alias}.payload->'event'->'channel'->>'id'
      ELSE ${alias}.payload->'event'->'item'->>'channel'
    END, ''))`,
  );

// Row `r` waits out a backoff, unclaimed.
const waiting = sql.raw(`((r.claim_token IS NULL OR r.lease_expires_at <= now())
  AND r.next_attempt_at IS NOT NULL
  AND r.next_attempt_at > now())`);

/** The message a row is of; its channel and ts null for any other event. */
const messageOf = {
  workspaceId: t.workspaceId,
  teamId: t.teamId,
  channelId: sql<string | null>`${t.payload}->'event'->>'channel'`,
  ts: sql<string | null>`${t.payload}->'event'->>'ts'`,
};
type MessageOf = { [K in keyof EditedPlace]: string | null };

/** `messageOf` for a statement that ends its rows: read before, as `alias`. */
const messageBefore = (alias: string) =>
  sql.raw(`${alias}.workspace_id AS "workspaceId", ${alias}.team_id AS "teamId",
    ${alias}.payload->'event'->>'channel' AS "channelId",
    ${alias}.payload->'event'->>'ts' AS ts`);

const messagesAmong = (rows: readonly MessageOf[]): EditedPlace[] =>
  rows.flatMap(({ workspaceId, teamId, channelId, ts }) =>
    workspaceId === null || teamId === null || channelId === null || ts === null
      ? []
      : [{ workspaceId, teamId, channelId, ts }],
  );

export function createPostgresSlackInboundEventStore(
  db: Database,
  options: {
    logger?: {
      info(message: string, fields?: Record<string, unknown>): void;
    };
    /** None: an edit that came before its message leaves its text unused. */
    editedTexts?: EditedTexts;
  } = {},
): SurfaceInboundEventStore {
  const { editedTexts } = options;
  const applyEdit = async (message: MessageOf): Promise<void> => {
    if (editedTexts === undefined) return;
    for (const place of messagesAmong([message])) {
      await applyEditedText(db, editedTexts, place);
    }
  };
  // Every end of a row lets its message's edited text go, once committed and
  // by itself: a stop between the two leaves it to its time.
  const letGo = (ended: readonly MessageOf[]) =>
    releaseEditedTexts(db, messagesAmong(ended));
  /** The message of a row about to end, which clears its payload. */
  const messageOfRow = (fence: SurfaceInboundFence) =>
    db.select(messageOf).from(t).where(leaseHeld(fence));
  /** The row due again at once, its claim not counted, with its edited text. */
  const giveBackEdited = async (fence: SurfaceInboundFence) => {
    const [row] = await db
      .update(t)
      .set({
        nextAttemptAt: null,
        attempts: sql`GREATEST(${t.attempts} - 1, 0)`,
        ...released,
      })
      .where(leaseHeld(fence))
      .returning(messageOf);
    if (row !== undefined) await applyEdit(row);
  };
  return {
    async seen(appId, eventId) {
      const [row] = await db
        .select({ id: t.id })
        .from(t)
        .where(and(eq(t.appId, appId), eq(t.eventId, eventId)))
        .limit(1);
      return row !== undefined;
    },

    async record(event) {
      const [row] = await db
        .insert(t)
        .values({
          id: randomUUID(),
          workspaceId: event.workspaceId,
          agentId: event.agentId,
          slackAppId: event.slackAppId,
          teamId: event.teamId,
          appId: event.appId,
          eventId: event.eventId,
          eventType: event.eventType,
          eventSubtype: event.eventSubtype,
          eventTime: event.eventTime,
          status: event.status,
          dropReason: event.status === "dropped" ? event.dropReason : null,
          dropFields: event.status === "dropped" ? event.dropFields : null,
          payload: event.status === "dropped" ? null : event.payload,
          conversationKey:
            event.status === "dropped" ? null : event.conversationKey,
          fromBot:
            event.status === "dropped" || event.payload === null
              ? null
              : fromBot(event.payload),
          authorUserId:
            event.status === "dropped" || event.payload === null
              ? null
              : authorOf(event.payload),
          stopWord:
            event.status === "dropped" || event.payload === null
              ? null
              : (event.stopWord ?? null),
          traceContext: event.traceContext ?? null,
        })
        .onConflictDoNothing({ target: [t.appId, t.eventId] })
        .returning(messageOf);
      if (!row) return "duplicate";
      if (event.status === "received") await applyEdit(row);
      // After the insert, which has committed unless the caller's
      // transaction holds it: a pass woken now sees the row either way.
      if (event.status === "received") await wakeSlack(db, "inbound");
      return "recorded";
    },

    async claim({ limit, leaseMs, maxAttempts }) {
      let spent: MessageOf[] = [];
      const claims = await db.transaction(async (tx) => {
        // One claimer at a time: the channel rule reads other rows' leases,
        // and a lease another claimer has not committed yet is invisible.
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtext('slack_inbound_events.claim'))`,
        );
        // A lease that ran out on its last attempt: crashed every time.
        spent = await tx
          .update(t)
          .set({ status: "failed", ...released })
          .where(
            and(
              eq(t.status, "received"),
              sql`${t.leaseExpiresAt} <= now()`,
              sql`${t.attempts} >= ${maxAttempts}`,
            ),
          )
          .returning(messageOf);
        const rows = await tx
          .update(t)
          .set({
            claimToken: sql`gen_random_uuid()`,
            leaseExpiresAt: sql`now() + make_interval(secs => ${leaseMs / 1000})`,
            attempts: sql`${t.attempts} + 1`,
          })
          .where(
            sql`${t.id} IN (
              SELECT c.id FROM slack_inbound_events c
              WHERE c.status = 'received'
                AND c.id IN (
                  -- Computed once, and only the heads kept: estimated at a
                  -- row, the lanes would be recomputed, or every received row
                  -- read again, for each received row the join tries.
                  WITH heads AS MATERIALIZED (
                  SELECT q.id FROM (
                    SELECT s.id, s.attempts, s.claim_token, s.lease_expires_at,
                      s.next_attempt_at, s.lane, s.conversation_key, s.aside,
                      -- A channel event does not wait for a thread set aside:
                      -- what waits there is judged again with what it changed.
                      row_number() OVER (PARTITION BY s.lane, s.aside ORDER BY ${order("s")}) AS place,
                      -- A late retry of an older event must not run beside
                      -- the one its channel already has in flight.
                      bool_or(s.claim_token IS NOT NULL AND s.lease_expires_at > now())
                        OVER (PARTITION BY s.lane) AS busy
                    FROM (
                      -- A row waiting out its backoff sets its thread aside
                      -- from there on; the rest of its channel goes on. A
                      -- stop word behind nothing but replies waiting for
                      -- their By The Way turn's end goes on too: the stop
                      -- does not wait for an answer to a question. A Home
                      -- tab's drawing sets aside itself alone: a later one
                      -- shows all it would have.
                      SELECT r.*, COALESCE(CASE
                        WHEN r.event_type = 'app_home_opened' THEN ${waiting}
                        WHEN r.conversation_key IS NULL THEN false
                        WHEN r.stop_word IS TRUE AND NOT ${waiting}
                          AND COALESCE(bool_and(${waiting}
                            AND COALESCE(r.next_attempt_at = r.answer_wait_until, false))
                            OVER (thread ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), true)
                        THEN false
                        ELSE bool_or(${waiting}) OVER (thread ROWS UNBOUNDED PRECEDING)
                      END, false) AS aside
                      FROM (
                        SELECT e.*, ${lane("e")} AS lane
                        FROM slack_inbound_events e
                        WHERE e.status = 'received'
                      ) r
                      WINDOW thread AS (
                        PARTITION BY r.lane, r.conversation_key ORDER BY ${order("r")}
                      )
                    ) s
                  ) q
                  WHERE q.attempts < ${maxAttempts}
                    AND (q.claim_token IS NULL OR q.lease_expires_at <= now())
                    AND (q.next_attempt_at IS NULL OR q.next_attempt_at <= now())
                    AND (q.lane IS NULL OR (
                      q.place = 1 AND NOT q.busy AND NOT q.aside
                    ))
                  )
                  SELECT heads.id FROM heads
                )
              ORDER BY ${order("c")}
              LIMIT ${limit}
              FOR UPDATE OF c SKIP LOCKED
            )`,
          )
          .returning({
            id: t.id,
            claimToken: t.claimToken,
            attempts: t.attempts,
            workspaceId: t.workspaceId,
            agentId: t.agentId,
            slackAppId: t.slackAppId,
            teamId: t.teamId,
            appId: t.appId,
            eventId: t.eventId,
            eventType: t.eventType,
            eventSubtype: t.eventSubtype,
            eventTime: t.eventTime,
            receivedAt: t.receivedAt,
            conversationKey: t.conversationKey,
            payload: t.payload,
            installationStatus: installationStatusOf,
            traceContext: t.traceContext,
          });
        // RETURNING keeps no order; hand them out in channel order.
        return rows
          .sort(
            (a, b) =>
              (a.eventTime ?? a.receivedAt).getTime() -
                (b.eventTime ?? b.receivedAt).getTime() ||
              writtenAt(a) - writtenAt(b) ||
              a.receivedAt.getTime() - b.receivedAt.getTime() ||
              a.id.localeCompare(b.id),
          )
          .map(({ claimToken, payload, ...row }) => ({
            ...row,
            // Set by this very update, and received rows keep their payload
            // (slack_inbound_events_payload_check).
            claimToken: claimToken as string,
            payload: payload as Record<string, unknown>,
          }));
      });
      await letGo(spent);
      return claims;
    },

    async renew(fence, leaseMs) {
      const [row] = await db
        .update(t)
        .set({
          leaseExpiresAt: sql`now() + make_interval(secs => ${leaseMs / 1000})`,
        })
        .where(leaseHeld(fence))
        .returning({ installationStatus: installationStatusOf });
      return row ?? null;
    },

    async complete(fence, input) {
      const own = await messageOfRow(fence);
      let undelivered: MessageOf[] = [];
      // A buffered message was edited after its pass read it.
      let editedMeanwhile = false;
      const completed = db.transaction(async (tx) => {
        // What a person who leaves wrote and still waits is not delivered.
        // Before the leave's own end, which clears its payload.
        const left = await tx.execute(sql`
          UPDATE slack_inbound_events f
          SET status = 'processed', payload = NULL, next_attempt_at = NULL,
            claim_token = NULL, lease_expires_at = NULL
          FROM slack_inbound_events h, slack_inbound_events w
          WHERE w.id = f.id AND h.id = ${fence.id}::uuid
            AND h.claim_token = ${fence.claimToken}::uuid
            AND h.lease_expires_at > now()
            AND h.event_type = 'member_left_channel'
            AND f.status = 'received' AND f.id <> h.id
            AND f.conversation_key IS NOT NULL
            AND ${lane("f")} = ${lane("h")}
            AND f.payload -> 'event' ->> 'user' = h.payload -> 'event' ->> 'user'
            AND ${order("f")} < ${order("h")}
            AND (f.claim_token IS NULL OR f.lease_expires_at <= now())
          RETURNING ${messageBefore("w")}`);
        undelivered = rowsOf<MessageOf>(left);
        const [row] = await tx
          .update(t)
          .set({ status: "processed", payload: null, ...released })
          .where(leaseHeld(fence))
          .returning({
            workspaceId: t.workspaceId,
            agentId: t.agentId,
            teamId: t.teamId,
          });
        if (row === undefined) return false;
        if (input === undefined) return true;
        // With the row's end: a pass after this finds it ended, so the post
        // is let go once and its line is said once.
        if ("stopped" in input) {
          await dropBufferedInputs(tx, [input.stopped.heldInputId]);
          // Loaded when used: the outbox reads the sessions domain as it
          // loads, and this module is on that domain's own load path.
          const { createPostgresSlackOutboxStore } = await import(
            "./slack-outbox.ts"
          );
          const told = await createPostgresSlackOutboxStore(tx).enqueue(
            input.stopped.line,
          );
          if (told === "enqueued") await wakeSlack(tx, "outbox");
          return true;
        }
        // Before the agent's row, as every holder of both: the hold below
        // reads the workspace's stop under this share.
        if ("buffered" in input) {
          await workspaceStopHolds(tx, row.workspaceId, "share");
        }
        // First, under the agent's lock: a judgment asked for while the gate
        // is closed writes nothing, and a reply held for it is not held.
        let received = input;
        if (
          input.judgment !== undefined &&
          !(await m1GateOpenForWrite(tx, {
            ...row,
            channelId: input.channelId,
          }))
        ) {
          if ("buffered" in input) return true;
          const { judgment: _closed, ...rest } = input;
          received = rest;
        }
        if ("buffered" in received) {
          const input = received;
          // One taker per topic at a time, so the topic's highest number plus
          // one is free. The topic before the post's mark (in the hold), the
          // order an unasked turn's issue and a mention's try again take.
          const topic = await tx.execute(sql`
            SELECT id FROM conversation_topics
            WHERE id = ${input.topicId}::uuid
              AND workspace_id = ${row.workspaceId}::uuid
              AND agent_id = ${row.agentId}::uuid
            FOR NO KEY UPDATE`);
          if (rowsOf(topic).length === 0) {
            throw new Error(
              `topic ${input.topicId} is no topic of the event's agent`,
            );
          }
          const { outcome } = await holdBufferedInput(tx, row, input);
          if (outcome === "edited" && editedTexts !== undefined) {
            editedMeanwhile = true;
            tx.rollback();
          }
          return true;
        }
        // In a savepoint: a post another turn took already (an older
        // image's receipt, or a pass back after its lease) leaves its row
        // ended with nothing written, not a pass that throws each time.
        try {
          await tx.transaction((inner) =>
            takeSlackTurnInput(inner, row, received),
          );
        } catch (error) {
          if (!(error instanceof InboundPostTaken)) throw error;
          options.logger?.info("Slack post taken by another turn", {
            workspace_id: row.workspaceId,
            agent_id: row.agentId,
            channel_id: received.channelId,
          });
        }
        return true;
      });
      try {
        await completed;
      } catch (error) {
        if (!editedMeanwhile) throw error;
        await giveBackEdited(fence);
        return false;
      }
      const ended = await completed;
      if (ended) await letGo([...own, ...undelivered]);
      return ended;
    },

    async expire(fence, { olderThanMs, line }) {
      let gone: ({ id: string; writer: string | null } & MessageOf)[] = [];
      const ended = await db.transaction(async (tx) => {
        gone = rowsOf(
          await tx.execute(sql`
            SELECT f.id, CASE WHEN f.from_bot IS TRUE THEN NULL
              ELSE f.payload -> 'event' ->> 'user' END AS writer,
              ${messageBefore("f")}
            FROM slack_inbound_events h
            JOIN slack_inbound_events f ON f.id = h.id OR (
              f.status = 'received' AND f.conversation_key = h.conversation_key
              AND ${lane("f")} = ${lane("h")}
              AND f.received_at <= now()
                - ${olderThanMs} * interval '1 millisecond'
              AND (f.claim_token IS NULL OR f.lease_expires_at <= now()))
            WHERE h.id = ${fence.id}::uuid
              AND h.claim_token = ${fence.claimToken}::uuid
              AND h.lease_expires_at > now()
            ORDER BY ${order("f")}
            FOR UPDATE OF f`),
        );
        if (gone.length === 0) return false;
        await tx
          .update(t)
          .set({
            status: "processed",
            payload: null,
            nextAttemptAt: null,
            ...released,
          })
          .where(
            inArray(
              t.id,
              gone.map((row) => row.id),
            ),
          );
        const writers = [
          ...new Set(gone.flatMap((row) => (row.writer ? [row.writer] : []))),
        ];
        if (writers.length === 0) return true;
        const { createPostgresSlackOutboxStore } = await import(
          "./slack-outbox.ts"
        );
        const told = await createPostgresSlackOutboxStore(tx).enqueue(
          line(writers),
        );
        if (told === "enqueued") await wakeSlack(tx, "outbox");
        return true;
      });
      if (ended) await letGo(gone);
      return ended;
    },

    async drop(fence, reason) {
      const own = await messageOfRow(fence);
      const rows = await db
        .update(t)
        .set({
          status: "dropped",
          dropReason: reason,
          payload: null,
          conversationKey: null,
          ...released,
        })
        .where(leaseHeld(fence))
        .returning({ id: t.id });
      if (rows.length === 0) return false;
      await letGo(own);
      return true;
    },

    async fail(fence, { retryInMs, maxAttempts }) {
      const spent = sql`${t.attempts} >= ${maxAttempts}`;
      const [row] = await db
        .update(t)
        .set({
          status: sql`CASE WHEN ${spent} THEN 'failed' ELSE 'received' END`,
          nextAttemptAt: sql`CASE WHEN ${spent} THEN NULL ELSE now() + make_interval(secs => ${retryInMs / 1000}) END`,
          answerWaitUntil: null,
          ...released,
        })
        .where(leaseHeld(fence))
        .returning({ status: t.status, ...messageOf });
      if (row === undefined) return "lost";
      if (row.status === "failed") {
        await letGo([row]);
        return "failed";
      }
      await applyEdit(row);
      return "retry";
    },

    async followers(fence, limit) {
      const rows = rowsOf<{
        id: string;
        event_id: string;
        conversation_key: string | null;
        payload: Record<string, unknown>;
        deleted: boolean;
      }>(
        await db.execute(sql`
          SELECT f.id, f.event_id, f.conversation_key, f.payload,
            -- A post Slack deleted since: its own event ends it unsaid.
            EXISTS (SELECT 1 FROM deleted_sources d
              WHERE d.workspace_id = f.workspace_id AND d.team_id = f.team_id
                AND d.channel_id = f.payload -> 'event' ->> 'channel'
                AND d.ts = f.payload -> 'event' ->> 'ts') AS deleted
          FROM slack_inbound_events h
          JOIN slack_inbound_events f
            ON f.status = 'received' AND f.id <> h.id
            AND ${lane("f")} = ${lane("h")}
            AND (f.conversation_key = h.conversation_key
              OR f.conversation_key IS NULL)
            AND ${order("f")} > ${order("h")}
          WHERE h.id = ${fence.id}::uuid
            AND h.claim_token = ${fence.claimToken}::uuid
            AND h.lease_expires_at > now()
            AND h.conversation_key IS NOT NULL
          ORDER BY ${order("f")}
          LIMIT ${limit}`),
      );
      return rows.map((row) => ({
        id: row.id,
        eventId: row.event_id,
        conversationKey: row.conversation_key,
        payload: row.payload,
        deleted: row.deleted,
      }));
    },

    async defer(fence, { retryInMs, answering }) {
      const due = sql`now() + make_interval(secs => ${retryInMs / 1000})`;
      // The mark holds while it equals next_attempt_at: any other backoff,
      // an older image's too, writes another next_attempt_at.
      const [row] = await db
        .update(t)
        .set({
          nextAttemptAt: due,
          answerWaitUntil: answering === true ? due : null,
          // The claim that found it waiting is given back.
          attempts: sql`GREATEST(${t.attempts} - 1, 0)`,
          ...released,
        })
        .where(leaseHeld(fence))
        .returning(messageOf);
      if (row === undefined) return false;
      await applyEdit(row);
      return true;
    },
  };
}

/** How long a failed row keeps its payload, counted from its receipt. */
export const SLACK_INBOUND_FAILED_PAYLOAD_RETENTION_MS = 7 * 24 * 60 * 60_000;

/**
 * Clears the payload of failed rows received more than `retentionMs` ago;
 * a row fails within minutes of its receipt (five claims, backoff capped at
 * five minutes). Returns how many rows it changed; a dry run counts them, rows
 * another transaction holds included. The reconciler runs it every pass.
 */
export async function purgeFailedSlackInboundPayloads(
  db: Database,
  options: { limit: number; dryRun: boolean; retentionMs?: number },
): Promise<number> {
  const retentionMs =
    options.retentionMs ?? SLACK_INBOUND_FAILED_PAYLOAD_RETENTION_MS;
  // The first two conditions repeat the predicate of
  // slack_inbound_events_failed_payload_idx. Change one and the other follows.
  const expired = sql`
    SELECT id FROM slack_inbound_events
    WHERE status = 'failed'
      AND payload IS NOT NULL
      AND received_at < now() - make_interval(secs => ${retentionMs / 1000})
    ORDER BY received_at
    LIMIT ${options.limit}`;
  const result = await db.execute(
    options.dryRun
      ? expired
      : sql`
    UPDATE slack_inbound_events SET payload = NULL
    WHERE id IN (${expired} FOR UPDATE SKIP LOCKED)
    RETURNING id`,
  );
  return rowsOf<{ id: string }>(result).length;
}

/**
 * Clears the payload of processed rows that still hold one: rows a slack role
 * completed before it cleared payloads itself. Received and failed rows are
 * left alone. No index finds such rows, so it walks the table in primary key
 * order, `pageSize` rows a statement, each its own transaction: a page locks
 * at most that many settled rows. One call takes pages for `budgetMs` and the
 * next goes on after its last; at the end it rests for `restMs`, then walks
 * again, for a row an older release still running completed meanwhile. Each
 * call returns how many it cleared.
 */
export function processedSlackInboundPayloadPurge(options: {
  pageSize: number;
  budgetMs: number;
  restMs: number;
  now?: () => number;
}): (db: Database) => Promise<number> {
  const now = options.now ?? Date.now;
  let after: string | null = null;
  let restsUntil = 0;
  return async (db) => {
    const started = now();
    let cleared = 0;
    if (started < restsUntil) return cleared;
    do {
      const [page]: { last: string | null; cleared: number }[] = rowsOf(
        await db.execute(sql`
          WITH page AS (
            SELECT id FROM slack_inbound_events
            WHERE ${after}::uuid IS NULL OR id > ${after}::uuid
            ORDER BY id
            LIMIT ${options.pageSize}
          ), done AS (
            UPDATE slack_inbound_events e SET payload = NULL
            FROM page
            WHERE e.id = page.id
              AND e.status = 'processed'
              AND e.payload IS NOT NULL
            RETURNING e.id
          )
          SELECT
            (SELECT id FROM page ORDER BY id DESC LIMIT 1)::text AS last,
            (SELECT count(*) FROM done)::int AS cleared`),
      );
      cleared += page?.cleared ?? 0;
      after = page?.last ?? null;
      if (after === null) {
        restsUntil = started + options.restMs;
        return cleared;
      }
    } while (now() - started < options.budgetMs);
    return cleared;
  };
}

/**
 * Ends the inbox row of a post a turn carries, in the turn's transaction:
 * throws when the row is no longer waiting, unleased, so the turn is undone.
 * The turn holds the mark lock of every post it takes: its check that none was
 * deleted took them.
 */
export async function endCarriedEvent(
  tx: Database,
  place: { agentId: string },
  id: string,
): Promise<void> {
  const ended = rowsOf<MessageOf>(
    await tx.execute(sql`
      UPDATE slack_inbound_events e
      SET status = 'processed', payload = NULL,
        claim_token = NULL, lease_expires_at = NULL
      FROM slack_inbound_events w
      WHERE w.id = e.id
        AND e.id = ${id}::uuid AND e.agent_id = ${place.agentId}::uuid
        AND e.status = 'received'
        AND (e.claim_token IS NULL OR e.lease_expires_at <= now())
      RETURNING ${messageBefore("w")}`),
  );
  for (const message of messagesAmong(ended)) {
    await releaseUnawaited(tx, message);
  }
  if (ended.length === 0) {
    throw new CarriedInboundChanged(
      `Slack inbox row ${id} a turn carries is no longer waiting`,
    );
  }
}
