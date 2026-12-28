import type { TimelineEventKind, TimelineOutcome } from "@werft-ai/contracts";
import type {
  SessionViewer,
  TimelineEvent,
  TimelineStore,
  TimelineWindow,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import {
  agentNamedInSession,
  agentsNamedInSessions,
  behindPrivateChannel,
  sessionVisibleTo,
} from "../access-control/index.ts";
import { agentIdOfRelease, agentNameOfRelease } from "../agents/index.ts";
import {
  decodeTimelineCursor,
  encodeTimelineCursor,
  microsecondText,
  rethrowCursorCastError,
  type TimelineCursor,
  timelineBound,
} from "../cursors.ts";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { pendingRequests, sessions, turns } from "../schema.ts";
import { rowsOf, withoutJit } from "../statement-rows.ts";
import { sessionCleanedUp } from "./cleanup-hidden.ts";
import type { SessionSourceParticipation } from "./source-participation.ts";

type EventRow = {
  kind: TimelineEventKind;
  id: string;
  at_text: string;
  session_id: string;
  agent_id: string | null;
  agent_name: string | null;
  outcome: TimelineOutcome | null;
  request_kind: "permission" | "question" | null;
  session_title: string | null;
};

/** What the Slack and conversation folders tell the timeline, given at index.ts. */
export type TimelinePlaces = {
  /** True where the session is linked to a Slack place other than a public channel. */
  linkedOutsidePublicChannel: (sessionId: SQL) => SQL;
  conversationIsDm: (conversationId: SQL) => SQL;
  servedTitle: SessionSourceParticipation["servedTitle"];
  replies: (
    db: Database,
    window: Parameters<TimelineStore["conversationReplies"]>[0],
  ) => Promise<TimelineEvent[]>;
};

export function createTimelineStoreWith(
  db: Database,
  places: TimelinePlaces,
): TimelineStore {
  return {
    now: () => dbNow(db),
    sessionEvents: (window) => timelineSessionEvents(db, places, window),
    conversationReplies: (window) => places.replies(db, window),
    cursorOf: encodeTimelineCursor,
  };
}

// How a turn's own end reads on the timeline.
const turnOutcome = sql`CASE t.status WHEN 'completed' THEN 'succeeded' WHEN 'interrupted' THEN 'stopped' WHEN 'cancelled' THEN 'stopped' ELSE 'failed' END`;

/**
 * The sessions an event may come from: the reader sees the session as the
 * session list shows it, it is no preview, and it was not asked for in a
 * private channel or a DM, and the cleanup of unused sessions did not hide it.
 * Those are left out for every reader, a member of the channel and an admin
 * too: the home timeline shows none of them.
 */
function sessionsShown(
  db: Database,
  places: TimelinePlaces,
  window: TimelineWindow & { viewer: SessionViewer },
): SQL {
  return sql`${sessions.workspaceId} = ${window.workspaceId}::uuid
    AND NOT ${sessions.preview}
    AND ${sessionVisibleTo(db, window.viewer)}
    AND NOT ${sessionCleanedUp(sessions.id)}
    AND NOT ${behindPrivateChannel}
    AND NOT ${places.linkedOutsidePublicChannel(sql`${sessions.id}`)}
    AND NOT ${places.conversationIsDm(sql`${sessions.parentConversationId}`)}
    ${
      window.agentId === null
        ? sql``
        : sql`AND ${agentIdOfRelease(sql`${sessions.agentReleaseId}`)} = ${window.agentId}::uuid
    AND ${agentNamedInSession(db, window.workspaceId, window.viewer, sql`${window.agentId}::uuid`)}`
    }`;
}

function branches(
  db: Database,
  places: TimelinePlaces,
  window: TimelineWindow & { viewer: SessionViewer },
  cursor: TimelineCursor | null,
): SQL[] {
  const shown = sessionsShown(db, places, window);
  const bound = { ...window, cursor };
  const ended = sql`
    SELECT 'turn_ended'::text AS kind, t.id::text AS id, t.ended_at AS at,
      ${sessions.id} AS session_id, ${sessions.agentReleaseId} AS release_id,
      ${turnOutcome} AS outcome, NULL::text AS request_kind
    FROM ${turns} t JOIN ${sessions} ON ${sessions.id} = t.session_id
    WHERE t.ended_at IS NOT NULL
      AND ${timelineBound(bound, "turn_ended", sql`t.ended_at`, sql`t.id::text`)}
      ${window.outcome === null ? sql`` : sql`AND ${turnOutcome} = ${window.outcome}`}
      AND ${shown}`;
  if (window.outcome !== null) return [ended];
  return [
    sql`
    SELECT 'session_started'::text AS kind, ${sessions.id}::text AS id, ${sessions.createdAt} AS at,
      ${sessions.id} AS session_id, ${sessions.agentReleaseId} AS release_id,
      NULL::text AS outcome, NULL::text AS request_kind
    FROM ${sessions}
    WHERE ${timelineBound(bound, "session_started", sql`${sessions.createdAt}`, sql`${sessions.id}::text`)}
      AND ${shown}`,
    ended,
    sql`
    SELECT 'input_requested'::text AS kind, p.request_id AS id, p.created_at AS at,
      ${sessions.id} AS session_id, ${sessions.agentReleaseId} AS release_id,
      NULL::text AS outcome, p.kind AS request_kind
    FROM ${pendingRequests} p JOIN ${sessions} ON ${sessions.id} = p.session_id
    WHERE ${timelineBound(bound, "input_requested", sql`p.created_at`, sql`p.request_id`)}
      AND ${shown}`,
  ];
}

/** Sessions started, turns ended and input asked for, newest first. */
async function timelineSessionEvents(
  db: Database,
  places: TimelinePlaces,
  window: TimelineWindow & { viewer: SessionViewer },
): Promise<TimelineEvent[]> {
  const cursor =
    window.cursor === undefined ? null : decodeTimelineCursor(window.cursor);
  const rows = rowsOf<EventRow>(
    await withoutJit(db, (tx) =>
      tx.execute(sql`
      SELECT e.kind, e.id, ${microsecondText(sql`e.at`)} AS at_text,
        e.session_id::text AS session_id,
        ${agentIdOfRelease(sql`e.release_id`)}::text AS agent_id,
        ${agentNameOfRelease(sql`e.release_id`)} AS agent_name,
        e.outcome, e.request_kind,
        (SELECT ${places.servedTitle("s", { db, viewer: window.viewer })} FROM sessions s WHERE s.id = e.session_id) AS session_title
      FROM (${sql.join(branches(db, places, window, cursor), sql` UNION ALL `)}) e
      ORDER BY e.at DESC, e.kind COLLATE "C" DESC, e.id COLLATE "C" DESC
      LIMIT ${window.limit}`),
    ).catch(rethrowCursorCastError),
  );
  const named = await agentsNamedInSessions(
    db,
    window.viewer,
    rows.map((row) => row.agent_id),
  );
  return rows.map((row) => ({
    position: { at: row.at_text, kind: row.kind, id: row.id },
    item: {
      id: row.id,
      kind: row.kind,
      at: new Date(row.at_text).toISOString(),
      agent:
        row.agent_id === null || !named.has(row.agent_id)
          ? null
          : { id: row.agent_id, name: row.agent_name ?? "" },
      session_id: row.session_id,
      session_title: row.session_title,
      outcome: row.outcome,
      request_kind: row.request_kind,
    },
  }));
}
