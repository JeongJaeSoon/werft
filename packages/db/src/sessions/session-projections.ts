import type { AcceptSessionInput } from "@werft-ai/platform";
import { type Column, type GetColumnData, type SQL, sql } from "drizzle-orm";
import { readScope } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { sessions, type turns } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { CLOSE, RECOVERY_DECISION, RESUME, TERMINATE } from "./drain.ts";
import {
  condition,
  type SessionAlias,
  sessionAlias,
} from "./session-fragments.ts";

// What a session row says, as another domain's statement reads it: one
// statement, one snapshot. A builder statement over several tables names a
// table of this domain and its columns with the functions here, which give
// the text the table and the column give it there, each column read as its
// own values are read.

type StoredSourceSet = NonNullable<(typeof turns.$inferSelect)["sources"]>;

/** `c` as a builder statement over several tables writes it, read as `c` reads. */
export const columnAsJoined = <C extends Column>(c: C) =>
  sql`${c}`.mapWith(c) as SQL<GetColumnData<C>>;

/** The sessions table as a builder statement joins it, and its columns. */
export const sessionsJoined = () => ({
  table: sql`${sessions}`,
  id: columnAsJoined(sessions.id),
  admissionState: columnAsJoined(sessions.admissionState),
  status: columnAsJoined(sessions.status),
  ownerId: columnAsJoined(sessions.ownerId),
  createdByUserId: columnAsJoined(sessions.createdByUserId),
  parentConversationId: columnAsJoined(sessions.parentConversationId),
});

/**
 * Whether the session row of a statement over sessions alone had its
 * execution revoked: a column of its selection, which names it unqualified.
 */
export const sessionExecutionRevoked = () =>
  sql<boolean>`${sessions.executionRevokedAt} IS NOT NULL`;

/** The emergency stop of one session as the API tells it; the row says `admin` for an owner. */
export const executionRevocationOf = (
  row: Pick<
    typeof sessions.$inferSelect,
    | "executionRevokedAt"
    | "executionRevokedBy"
    | "executionRevokedReason"
    | "executionId"
  >,
) =>
  row.executionRevokedAt && {
    at: row.executionRevokedAt.toISOString(),
    by:
      row.executionRevokedBy === "admin"
        ? ("owner" as const)
        : (row.executionRevokedBy as "operator" | null),
    reason: row.executionRevokedReason ?? "",
    execution_gone: row.executionId === null,
  };

/** A sessions row as the outer statement names it: an alias, or the table's name. */
export type SessionRowName = "s" | "ss" | "sessions";

/**
 * The outer statement's sessions rows under `as`, as its FROM names them;
 * under the table's own name when `as` is it.
 */
export const fromSessions = (as: "s" | "sessions") =>
  as === "sessions"
    ? sql.raw("FROM sessions")
    : sql`FROM sessions ${sql.raw(as)}`;

/**
 * `session`'s row joined to the outer statement, under `as`; the table
 * spelled quoted when `quoted`, as a statement that interpolates it has it.
 */
export const joinSession = (
  as: "s" | "sessions",
  session: "l.session_id" | "l2.session_id" | "session_links.session_id",
  quoted = false,
) => {
  const at = sql.raw(as);
  const of = sql.raw(session);
  const table = quoted ? sql`${sessions}` : sql.raw("sessions");
  return as === "sessions"
    ? sql`JOIN ${table} ON ${at}.id = ${of}`
    : sql`JOIN ${table} ${at} ON ${at}.id = ${of}`;
};

/** The session the outer row's `session` names, if any, left-joined as `s`. */
export const leftJoinSession = (session: "e.session_id") =>
  sql`LEFT JOIN sessions s ON s.id = ${sql.raw(session)}`;

/** The share scope of the outer statement's `session` row. */
export const shareScopeOf = (session: "sessions") =>
  readScope(sql.raw(session));

/**
 * Whether `session` is shown to its person alone, the one kind a direct
 * message goes to. A declaration, for turn-projections.ts: it asks while this
 * file may still be loading.
 */
export function privateSession(session: SessionAlias) {
  return condition(sql`(${readScope(session)} = 'private')`);
}

// Shown to fewer people than a channel it was asked in: any scope but the
// workspace's and the channel's own.
const narrowed = (sessionId: SQL) =>
  condition(sql`EXISTS (SELECT 1 FROM sessions nss
    WHERE nss.id = ${sessionId}
      AND ${readScope(sql.raw("nss"))} NOT IN ('workspace', 'private_channel'))`);

/** The latest pull request of the session `session` names, as `pr`. */
export const joinLatestPullRequest = (session: "cc.session_id") =>
  sql`JOIN LATERAL (
    SELECT o.url, o.state FROM session_outcomes o
    WHERE o.session_id = ${sql.raw(session)} AND o.type = 'github_pull_request'
    ORDER BY o.created_at DESC, o.id LIMIT 1) pr ON true`;

/** Whether the session link `l` names is shown to fewer people than its channel. */
export const linkedSessionNarrowed = narrowed(sql`l.session_id`);

/** Whether `session` is shown to fewer people than a channel it was asked in. */
export const sessionNarrowed = (session: SessionAlias) =>
  narrowed(sql`${session}.id`);

/** The columns a new session keeps of the repository it works in, if any. */
export const repositoryColumns = (
  repository: NonNullable<AcceptSessionInput["repository"]>,
) =>
  repository === "none"
    ? {
        repositoryMode: "none" as const,
        repositoryId: null,
        repoUrl: null,
        branch: null,
      }
    : {
        repositoryMode: "repository" as const,
        repositoryId: repository.id,
        repoUrl: repository.url,
        branch: repository.branch,
      };

/** The columns a new session keeps of what it is told and may not tell on. */
export const toldColumns = ({
  closedToGuests: told,
  foundBySearch,
  staysPrivate,
}: Pick<
  AcceptSessionInput,
  "closedToGuests" | "foundBySearch" | "staysPrivate"
>) => ({
  closedToGuests: told !== undefined,
  toldChannelIds: told?.channels?.slice() ?? null,
  foundBySearch: foundBySearch ?? null,
  staysPrivate: staysPrivate === true,
});

/**
 * Whether the sessions row `session` was told of channels other than its own.
 * Which is in `told_channel_ids`, null when that is not known.
 */
export const toldSession = (session: SQL) =>
  condition(sql`${session}.closed_to_guests
    AND ${session}.told_channel_ids IS DISTINCT FROM '{}'`);

/** An outbox row as the statements that judge a send name it. */
export type OutboxRowName = "c" | "st" | '"slack_outbox"';

/**
 * FROM and WHERE of row `row`'s session, `ts`, while it was told of a channel
 * other than the one the row goes to: who reads there read what was said there.
 * `cc` is a row of `code_channels`, for what its channel is shown, and `l` a
 * session link, for what is to go to its thread.
 */
export const fromToldSession = (row: OutboxRowName | "cc" | "l") =>
  sql`FROM sessions ts WHERE ts.id = ${sql.raw(row)}.session_id AND ts.closed_to_guests
    AND (ts.told_channel_ids <@ ARRAY[${sql.raw(row)}.channel_id]) IS NOT TRUE`;

/** `privateSession` of one session; under its row's lock no share changes. */
export async function sessionIsPrivate(
  tx: Database,
  sessionId: string,
): Promise<boolean> {
  return (
    rowsOf(
      await tx.execute(sql`SELECT 1 FROM sessions s
        WHERE s.id = ${sessionId}::uuid AND ${privateSession(sessionAlias("s"))}`),
    ).length > 0
  );
}

/**
 * Whether what is said at `place` is a direct message and the session, its row
 * held, is one more than its person sees: such a session takes none.
 */
export const sharedToDm = async (
  tx: Database,
  sessionId: string,
  place: { channel_id?: string | undefined } | undefined,
) =>
  place?.channel_id?.startsWith("D") === true &&
  !(await sessionIsPrivate(tx, sessionId));

/** The workspace of the session `session` names: a query to put in parentheses. */
export const workspaceOfSession = (session: "s.id") =>
  sql`SELECT ss.workspace_id FROM sessions ss WHERE ss.id = ${sql.raw(session)}`;

/** The admission state of `sessionId`; none when no session has that id. */
export async function sessionAdmission(
  tx: Database,
  sessionId: string,
): Promise<string | undefined> {
  const [session] = rowsOf<{ admission_state: string }>(
    await tx.execute(sql`
        SELECT admission_state FROM sessions WHERE id = ${sessionId}::uuid`),
  );
  return session?.admission_state;
}

/**
 * The conversation of the session the outer row's `"session_id"` names, if
 * any: a scalar subquery.
 */
export const parentConversationOf = (session: '"session_id"') =>
  sql`(SELECT s.parent_conversation_id FROM sessions s
               WHERE s.id = ${sql.raw(session)})`;

/** The runtime kind `session`'s spec names, in a statement that joined its row. */
export const sessionRuntimeKind = (session: SessionAlias) =>
  sql`${session}.runtime_spec -> 'runtime' ->> 'kind'`;

/**
 * Why closed task `session` closed: its own close reason; else completed
 * when its owner closed it (an accepted or succeeded close receipt); else
 * abandoned.
 */
export const taskCloseReason = (session: SessionAlias) =>
  sql`CASE WHEN ${session}.task_closed_reason IS NOT NULL
            THEN ${session}.task_closed_reason
          WHEN EXISTS (
            SELECT 1 FROM idempotency_keys k
            JOIN receipts r ON r.id = k.receipt_id
            WHERE k.principal = ${session}.owner_id::text
              AND k.operation = ${CLOSE}
              AND k.resource = ${session}.id::text
              AND r.status IN ('accepted', 'succeeded')
          ) THEN 'completed' ELSE 'abandoned' END`;

/**
 * Whether a person ended closed session `session`: terminated it, or closed it
 * as a recovery decision. Not a terminate it was resumed after, which only
 * stopped it on an older image.
 */
export const endedByPerson = (session: SessionAlias) => endedBy(session, sql``);

const endedBy = (session: SessionAlias, who: SQL) =>
  sql`EXISTS (
        SELECT 1 FROM idempotency_keys k
        JOIN receipts r ON r.id = k.receipt_id
        WHERE k.principal = ${session}.owner_id::text
          AND k.resource = ${session}.id::text
          AND (k.operation = ${TERMINATE} AND r.status <> 'failed'
            OR k.operation = ${RECOVERY_DECISION}
              AND r.result ->> 'resulting_admission_state' = 'closed')
          ${who}AND NOT EXISTS (
            SELECT 1 FROM idempotency_keys k2
            JOIN receipts r2 ON r2.id = k2.receipt_id
            WHERE k2.principal = k.principal
              AND k2.operation = ${RESUME}
              AND k2.resource = k.resource
              AND r2.created_at > r.created_at))`;

/**
 * What `taskCloseReason` calls abandoned, told apart: `abandoned` for a task
 * its time rules closed, `ended_on_web` for a session a signed-in person
 * ended, and `completed` for any other, as nothing says why.
 */
export const leftReason = (session: SessionAlias) =>
  sql`CASE WHEN ${session}.task_closed_reason = 'abandoned' THEN 'abandoned'
          WHEN ${endedBy(
            session,
            sql`AND r.actor -> 'principal' ->> 'kind' = 'user' `,
          )} THEN 'ended_on_web' ELSE 'completed' END`;

/**
 * Why the task session `sessionId` names closed, as `taskCloseReason` reads
 * it; null while its work is open, and with no such session: a scalar
 * subquery.
 */
export const closedTaskReasonOf = (sessionId: SQL) =>
  sql`(SELECT CASE WHEN s.admission_state IN ('closing', 'closed')
          THEN ${taskCloseReason(sessionAlias("s"))} END
        FROM sessions s WHERE s.id = ${sessionId})`;

/**
 * The direct sources of `sessionId`'s first message, when its title was cut
 * or made from that message (derived or generated) and the message has a
 * list of them; none otherwise.
 */
export async function titleSources(
  tx: Database,
  sessionId: string,
): Promise<{ sources: StoredSourceSet } | undefined> {
  const [title] = rowsOf<{ sources: StoredSourceSet }>(
    await tx.execute(sql`
                  SELECT jsonb_build_object(
                    'direct', tt.sources -> 'direct', 'inherited', '[]'::jsonb
                  ) AS sources
                  FROM sessions s
                  JOIN turns tt ON tt.session_id = s.id AND tt.sequence = 1
                  WHERE s.id = ${sessionId}
                    AND s.title_source IN ('derived', 'generated')
                    AND jsonb_typeof(tt.sources -> 'direct') = 'array'`),
  );
  return title;
}
