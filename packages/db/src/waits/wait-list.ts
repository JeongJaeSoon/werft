import type {
  AgentId,
  ConversationId,
  WaitHeldCause,
  WaitId,
  WorkspaceId,
} from "@werft-ai/contracts";
import type {
  PageRow,
  WaitListed,
  WaitListScope,
  WaitListStore,
} from "@werft-ai/platform";
import { and, eq, type SQL, sql } from "drizzle-orm";
import {
  agentNamedInSession,
  conversationVisibleTo,
  sessionVisibleTo,
} from "../access-control/index.ts";
import { agentIdOfRelease } from "../agents/index.ts";
import { topicIdHidden } from "../conversations/index.ts";
import {
  decodeCreatedAtCursor,
  encodeCreatedAtCursor,
  rethrowCursorCastError,
} from "../cursors.ts";
import { dbNow } from "../db-clock.ts";
import { createPostgresInboundEventStore } from "../inbound/index.ts";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";
import {
  cancelTurnsOfWait,
  sessionCleanedUp,
  timeWaitsForWord,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";
import { heldCauseOfWait } from "./held-cause.ts";
import { nextCallRefused } from "./next-call.ts";
import { stopWokenTry, waitOfSession } from "./wait-ends.ts";
import {
  cancelWait,
  dropOpenEvent,
  getWait,
  isSessionWait,
  isTopicWait,
  recordOf,
  type WaitRow,
} from "./wait-store.ts";
import { canTurnOn, type TurnOnParts, turnOnWait } from "./wait-turn-on.ts";
import { askerBehindChannels, lockOpenWait } from "./wait-wakes.ts";
import { workWentOn } from "./woken-turn.ts";

/** How many of the things that came in a row shows. */
const EVENTS_SHOWN = 50;

type ListedRow = WaitRow & {
  conversation_id: ConversationId | null;
  at: string;
  cursor_at: string;
  repository: string | null;
  repository_url: string | null;
  team_id: string | null;
  channel_id: string | null;
  thread_ts: string | null;
  connection_refused: boolean;
  held_cause: WaitHeldCause | null;
  waits_for_word: boolean;
  can_turn_on: boolean;
};

const listedRows = (db: Database, where: SQL, tail: SQL = sql``) => sql`
  SELECT w.*, w.created_at::text AS cursor_at,
    extract(epoch FROM w.created_at)::text AS at,
    r.owner || '/' || r.name AS repository, r.url AS repository_url,
    tp.conversation_id,
    coalesce(th.team_id, tp.slack_team_id) AS team_id,
    coalesce(th.channel_id, tp.slack_channel_id) AS channel_id,
    coalesce(th.thread_id, tp.slack_thread_ts) AS thread_ts,
    -- Only once its thing happened (nothing more to check): it says why the
    -- agent has not gone on.
    (w.state = 'waiting' AND w.next_check_at IS NULL
      AND ${nextCallRefused(sql`w.session_id`)}) AS connection_refused,
    ${heldCauseOfWait} AS held_cause,
    -- A time stopped with its session, come or not yet.
    (w.state IN ('waiting', 'waking')
      AND ${timeWaitsForWord(db, sql`w.id`)}) AS waits_for_word,
    ${canTurnOn} AS can_turn_on
  FROM agent_waits w
  LEFT JOIN catalog_repositories r ON r.id = w.repository_id
  LEFT JOIN conversation_topics tp ON tp.id = w.topic_id
  LEFT JOIN LATERAL (
    SELECT i.team_id, l.channel_id, l.thread_id
    FROM session_links l
    JOIN slack_installations i ON i.id = l.installation_id
    WHERE l.session_id = w.session_id AND l.role = 'primary'
      AND l.thread_id <> ''
    ORDER BY l.created_at LIMIT 1) th ON true
  WHERE ${where}
  ${tail}`;

function inScope(db: Database, scope: WaitListScope): SQL {
  return sql.join(
    [
      sql`w.workspace_id = ${scope.workspaceId}::uuid`,
      sql`(EXISTS (SELECT 1 FROM ${sessions} WHERE ${sessions.id} = w.session_id AND ${sessionVisibleTo(db, scope.viewer)} AND NOT ${sessionCleanedUp(sessions.id)})
        OR (NOT ${topicIdHidden(sql`w.topic_id`)} AND w.topic_id IN (SELECT st.id FROM conversation_topics st
          WHERE st.conversation_id IN (SELECT place.id FROM conversations place
            WHERE place.workspace_id = ${scope.workspaceId}::uuid
              AND ${conversationVisibleTo(scope.viewer, sql`place.id`)}))))`,
      ...(scope.agentId === null
        ? []
        : [sql`w.agent_id = ${scope.agentId}::uuid`]),
      // A filter by an agent the reader is not told of finds what one by no
      // agent does. A session's own waits are read with the session.
      ...(scope.agentId === null || scope.sessionId !== null
        ? []
        : [
            agentNamedInSession(
              db,
              scope.workspaceId,
              scope.viewer,
              scope.agentId,
            ),
          ]),
      ...(scope.askedBy === null
        ? []
        : [sql`w.asked_by_kind = 'user' AND w.asked_by_id = ${scope.askedBy}`]),
      ...(scope.sessionId === null ? [] : [waitOfSession(scope.sessionId)]),
    ],
    sql` AND `,
  );
}

export const targetNames = (
  row: Pick<WaitRow, "due_at" | "pull_request_number" | "repository_id"> & {
    repository: string | null;
  },
) =>
  row.due_at === null
    ? {
        repository: row.repository ?? row.repository_id,
        // 0 is a commit with no pull request (schema.ts).
        pullRequestNumber: row.pull_request_number || null,
      }
    : { repository: null, pullRequestNumber: null };

function targetUrl(row: ListedRow): string | null {
  const page = row.pull_request_number
    ? `pull/${row.pull_request_number}`
    : row.commit_sha && `commit/${row.commit_sha}`;
  return row.repository_url && page
    ? `${row.repository_url.replace(/\.git$/, "")}/${page}`
    : null;
}

function listedPlace(row: ListedRow): WaitListed["place"] {
  if (row.session_id !== null) return { sessionId: row.session_id };
  if (row.conversation_id === null) throw new Error("the wait has no place");
  return { conversationId: row.conversation_id };
}

/** The rows as the list shows them, with the events of all read at once. */
async function listedOf(
  db: Database,
  workspaceId: WorkspaceId,
  rows: readonly ListedRow[],
): Promise<PageRow<WaitListed>[]> {
  const events = await createPostgresInboundEventStore(db).listOfWaits(
    workspaceId,
    rows.map(({ id }) => id),
    EVENTS_SHOWN,
  );
  return rows.map((row) => ({
    at: row.at,
    cursor: encodeCreatedAtCursor({ created_at: row.cursor_at, id: row.id }),
    row: {
      ...recordOf(row),
      ...(row.waits_for_word &&
        ({ state: "held", heldReason: "work_stopped" } as const)),
      place: listedPlace(row),
      connectionRefused: row.connection_refused,
      heldCause: row.held_cause,
      canTurnOn: row.can_turn_on,
      target: {
        kind: row.due_at === null ? row.target_kind : "time",
        ...targetNames(row),
        dueAt: row.due_at === null ? null : new Date(row.due_at),
        commitSha: row.commit_sha,
        url: targetUrl(row),
      },
      // The three come of one joined row; a DM's own talk is in no thread.
      thread:
        row.team_id === null || row.thread_ts === null
          ? null
          : {
              teamId: row.team_id,
              channelId: row.channel_id ?? "",
              ts: row.thread_ts,
            },
      events: events
        .filter(({ target }) => target.kind === "wait" && target.id === row.id)
        // Set aside for the next words: no turn has it yet.
        .map((event) =>
          row.waits_for_word && event.state === "delivered"
            ? { ...event, state: "received" as const, turn: null }
            : event,
        )
        .reverse(),
    },
  }));
}

async function findListed(
  db: Database,
  workspaceId: WorkspaceId,
  id: WaitId,
): Promise<WaitListed | null> {
  const rows = rowsOf<ListedRow>(
    await db.execute(
      listedRows(
        db,
        sql`w.workspace_id = ${workspaceId}::uuid AND w.id = ${id}::uuid`,
      ),
    ),
  );
  const [listed] = await listedOf(db, workspaceId, rows);
  return listed?.row ?? null;
}

/**
 * Ends the wait a person turned off, the event it had not carried on from,
 * and the turn it woke that has not started. One at work is left to finish.
 * The session before its wait, as whoever arms or judges one locks them.
 */
async function cancelOpen(
  tx: Database,
  { workspaceId, id, place }: WaitListed,
): Promise<boolean> {
  const sessionId = "sessionId" in place ? place.sessionId : null;
  if (sessionId !== null) {
    await tx
      .select({ id: sessions.id })
      .from(sessions)
      .where(eq(sessions.id, sessionId))
      .for("update");
  }
  const wait = await lockOpenWait(tx, workspaceId, id);
  if (wait === null) return false;
  const now = await dbNow(tx);
  if (sessionId !== null) {
    await cancelTurnsOfWait(tx, { sessionId, waitId: id, now });
  }
  if (isTopicWait(wait)) await stopWokenTry(tx, id, wait.place.topicId);
  await cancelWait(tx, workspaceId, id, "person", now);
  await dropOpenEvent(tx, workspaceId, id, "target_ended", now);
  return true;
}

export function createPostgresWaitListStore(
  db: Database,
  parts: TurnOnParts,
): WaitListStore {
  return {
    async page(input) {
      const cursor = input.cursor ? decodeCreatedAtCursor(input.cursor) : null;
      const rows = rowsOf<ListedRow>(
        await db
          .execute(
            listedRows(
              db,
              sql`${inScope(db, input)}
                AND ${input.state === "open" ? sql`w.state <> 'ended'` : sql`w.state = 'ended'`}
                ${
                  cursor === null
                    ? sql``
                    : sql`AND (w.created_at, w.id) < (${cursor.created_at}::timestamptz, ${cursor.id}::uuid)`
                }`,
              sql`ORDER BY w.created_at DESC, w.id DESC LIMIT ${input.limit}`,
            ),
          )
          .catch(rethrowCursorCastError),
      );
      return listedOf(db, input.workspaceId, rows);
    },

    async counts(scope) {
      const [row] = rowsOf<{ open: string | number; ended: string | number }>(
        await db.execute(sql`
          SELECT count(*) FILTER (WHERE w.state <> 'ended') AS open,
            count(*) FILTER (WHERE w.state = 'ended') AS ended
          FROM agent_waits w
          WHERE ${inScope(db, scope)}`),
      );
      return { open: Number(row?.open ?? 0), ended: Number(row?.ended ?? 0) };
    },

    async agentOfSession(workspaceId, sessionId) {
      const [row] = await db
        .select({ agentId: agentIdOfRelease(sessions.agentReleaseId) })
        .from(sessions)
        .where(
          and(
            eq(sessions.workspaceId, workspaceId),
            eq(sessions.id, sessionId),
          ),
        );
      return (row?.agentId ?? null) as AgentId | null;
    },

    find: (workspaceId, id) => findListed(db, workspaceId, id),

    cancelAudited: ({ workspaceId, id }, audit) =>
      db.transaction(async (tx) => {
        const before = await findListed(tx, workspaceId, id);
        if (before === null) return null;
        if (!(await cancelOpen(tx, before))) {
          return { wait: before, receiptId: null, turnGoesOn: false };
        }
        const wait = await findListed(tx, workspaceId, id);
        if (wait === null) throw new Error("the cancelled wait is not there");
        const receiptId = await writeSucceededReceipt(tx, audit.principal, {
          id: audit.receiptId,
          operation: "cancel_wait",
          resource: { kind: "agent", id: wait.agentId },
          workspaceId,
          result: {
            wait_id: wait.id,
            ...("sessionId" in wait.place
              ? { session_id: wait.place.sessionId }
              : { conversation_id: wait.place.conversationId }),
            state_before: before.state,
          },
        });
        return { wait, receiptId, turnGoesOn: await workWentOn(tx, id) };
      }),

    async askerOf({ workspaceId, id }) {
      const wait = await getWait(db, workspaceId, id);
      return wait !== null && isSessionWait(wait)
        ? askerBehindChannels(db, wait)
        : null;
    },

    turnOnAudited: ({ workspaceId, id }, audit) =>
      db.transaction(async (tx) => {
        const off = await findListed(tx, workspaceId, id);
        if (off === null) return null;
        const on =
          "sessionId" in off.place
            ? await turnOnWait(tx, { id, ...off.place }, parts)
            : null;
        if (on === null) return { wait: off, receiptId: null };
        const wait = await findListed(tx, workspaceId, on);
        if (wait === null) throw new Error("the wait turned on is not there");
        const receiptId = await writeSucceededReceipt(tx, audit.principal, {
          id: audit.receiptId,
          operation: "turn_on_wait",
          resource: { kind: "agent", id: wait.agentId },
          workspaceId,
          result: { wait_id: id, turned_on_as: on, ...off.place },
        });
        return { wait, receiptId };
      }),
  };
}
