import {
  ENDED_ADMISSION_STATES,
  type SessionId,
  type TaskClosing,
} from "@werft-ai/contracts";
import { and, eq, isNull, type SQL, sql } from "drizzle-orm";
import { lockIdempotencyScope } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  APPEND_MESSAGE,
  conversationTurnInputScope,
} from "./postgres-unit-of-work.ts";
import {
  type Columns,
  type Condition,
  condition,
  type Expression,
  expression,
  held,
  type Join,
  missing,
  type Order,
  type SessionAlias,
} from "./session-fragments.ts";
import { privateSession } from "./session-projections.ts";
import { CLOSING_ADMISSION_STATES } from "./status-sets.ts";

const notEnded = (session: SQL) =>
  sql`${session}.admission_state NOT IN (${sqlLiterals(ENDED_ADMISSION_STATES)})`;

/** The turn's input is in its task: its own receipt, whoever wrote it. */
export const turnInputHanded = (input: {
  workspaceId: string;
  sessionId: SessionId;
  turnId: string;
}) =>
  condition(sql`
  EXISTS (SELECT 1 FROM idempotency_keys
    WHERE principal = ${input.workspaceId}
      AND operation = ${APPEND_MESSAGE}
      AND resource = ${conversationTurnInputScope(input.sessionId)}
      AND key = ${input.turnId})`);

/** The turn of its task that input became; null while it is not in it. */
export const turnInputHandedAs = (input: {
  workspaceId: string;
  sessionId: SessionId;
  turnId: string;
}) =>
  expression(sql`
  (SELECT (r.target_ref ->> 'turn_id')::integer
    FROM idempotency_keys k JOIN receipts r ON r.id = k.receipt_id
    WHERE k.principal = ${input.workspaceId}
      AND k.operation = ${APPEND_MESSAGE}
      AND k.resource = ${conversationTurnInputScope(input.sessionId)}
      AND k.key = ${input.turnId})`);

/**
 * Holds the lock a conversation turn's hand-off takes to write its input,
 * so what is read after it sees that input, or its absence, for good.
 */
export function lockConversationTurnInput(
  tx: Database,
  input: { workspaceId: string; sessionId: string; turnId: string },
) {
  return lockIdempotencyScope(tx, {
    principal: input.workspaceId,
    actor: null,
    requestId: null,
    operation: APPEND_MESSAGE,
    resource: conversationTurnInputScope(input.sessionId),
    key: input.turnId,
  });
}

/** A turn of `session` made at `since` or later. */
export const turnSince = (session: Expression, since: Expression) =>
  condition(sql`EXISTS (SELECT 1 FROM turns t
              WHERE t.session_id = ${session}
                AND t.created_at >= ${since})`);

/**
 * Whether `session` (a sessions row) is a thread of a team's talk: of
 * `conversation`, or of any. Its parent stays empty, as its own share says who
 * sees it, so what looks for the work of a conversation asks this too.
 */
export const threadOfTalk = (session: SessionAlias, conversation?: SQL) =>
  condition(sql`EXISTS (SELECT 1 FROM conversation_topics talk
    WHERE talk.session_id = ${session}.id AND talk.conversation_kind = 'team'
      ${conversation === undefined ? sql`` : sql`AND talk.conversation_id = ${conversation}`})`);

/**
 * Whether `session` (a sessions row) is the person's own standalone session:
 * made by them (never by a key) with no conversation, shown to them alone, not
 * a preview and not ended.
 */
export const standaloneSession = (
  session: SessionAlias,
  input: { workspaceId: string; personUserId: string },
) =>
  condition(sql`${session}.workspace_id = ${input.workspaceId}::uuid
  AND ${session}.parent_conversation_id IS NULL
  AND NOT ${threadOfTalk(session)}
  AND ${session}.created_by_user_id = ${input.personUserId}::uuid
  AND ${session}.created_by_api_key_id IS NULL
  AND NOT ${session}.preview
  AND ${privateSession(session)}
  AND ${notEnded(session)}`);

/**
 * Makes the conversation the session's parent while it has none: `set`
 * then, `kept` when it already was, `other` when another conversation is
 * its parent, which is never overwritten.
 */
export async function adoptParent(
  db: Database,
  sessionId: SessionId,
  conversationId: string,
): Promise<"set" | "kept" | "other"> {
  const filled = await db
    .update(sessions)
    .set({ parentConversationId: conversationId })
    .where(
      and(eq(sessions.id, sessionId), isNull(sessions.parentConversationId)),
    )
    .returning({ id: sessions.id });
  if (filled.length > 0) return "set";
  const [row] = await db
    .select({ parent: sessions.parentConversationId })
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  return row?.parent === conversationId ? "kept" : "other";
}

/** Whether the conversation is the session's parent now. */
export async function parentIs(
  tx: Database,
  sessionId: SessionId,
  conversationId: string,
): Promise<boolean> {
  const [parent] = rowsOf<{ ok: boolean }>(
    await tx.execute(sql`
              SELECT parent_conversation_id = ${conversationId}::uuid AS ok
              FROM sessions WHERE id = ${sessionId}::uuid`),
  );
  return parent?.ok === true;
}

/**
 * The rows `linked` reads of the session, aliased `s`, while it is an
 * open session of the conversation. `hold` keeps the session row against a
 * close until the transaction ends.
 */
export async function openSessionOfConversation<Row>(
  executor: Database,
  session: {
    sessionId: SessionId;
    workspaceId: string;
    conversationId: string;
  },
  linked: { columns: Columns; join: Join; order: Order },
  hold = false,
): Promise<Row[]> {
  // Without the caller's join or columns no row of it is read, nor held.
  if (missing(linked?.join) || missing(linked.columns)) return [];
  return rowsOf<Row>(
    await executor.execute(sql`
      SELECT ${linked.columns} FROM sessions s
      ${linked.join}
      WHERE s.id = ${session.sessionId}::uuid
        AND s.workspace_id = ${session.workspaceId}::uuid
        AND s.parent_conversation_id = ${session.conversationId}::uuid
        AND ${notEnded(sql`s`)}
      ${linked.order}
      ${hold ? sql`FOR SHARE OF s` : sql``}`),
  );
}

/** Whether the session, aliased `s`, is one `guard` holds of. */
export async function sessionMatches(
  executor: Database,
  sessionId: SessionId,
  guard: Condition,
): Promise<boolean> {
  const [row] = rowsOf<{ id: string }>(
    await executor.execute(sql`
          SELECT s.id FROM sessions s
          WHERE s.id = ${sessionId}::uuid
            AND ${held(guard)}`),
  );
  return row !== undefined;
}

/**
 * Holds the session, aliased `s`, for update while `guard` holds of it;
 * its release then, undefined when it does not.
 */
export async function lockSessionWhere(
  tx: Database,
  sessionId: SessionId,
  guard: Condition,
): Promise<{ agentReleaseId: string | null } | undefined> {
  const [session] = rowsOf<{ agent_release_id: string | null }>(
    await tx.execute(sql`
              SELECT s.agent_release_id FROM sessions s
              WHERE s.id = ${sessionId}::uuid
                AND ${held(guard)}
              FOR UPDATE OF s`),
  );
  return session === undefined
    ? undefined
    : { agentReleaseId: session.agent_release_id };
}

/**
 * Holds the session row against a stop, as a row naming it would: for a
 * writer that takes a conversation turn first and names the session after.
 */
export async function holdSessionKey(
  tx: Database,
  sessionId: SessionId,
): Promise<void> {
  await tx.execute(sql`
        SELECT 1 FROM sessions WHERE id = ${sessionId}::uuid
        FOR KEY SHARE`);
}

/** Holds the session row for update, or fails with lock_not_available. */
export async function holdSessionNowait(
  tx: Database,
  sessionId: SessionId,
): Promise<void> {
  await tx.execute(sql`
        SELECT 1 FROM sessions WHERE id = ${sessionId}::uuid
        FOR UPDATE NOWAIT`);
}

/** Writes the closing rules of a session that has none. */
export async function setTaskClosingIfNone(
  tx: Database,
  sessionId: SessionId,
  closing: TaskClosing,
): Promise<void> {
  await tx.execute(sql`
            UPDATE sessions
            SET task_closing = ${JSON.stringify(closing)}::jsonb
            WHERE id = ${sessionId}::uuid AND task_closing IS NULL`);
}

/**
 * Takes the conversation back as the session's parent while `guard` holds,
 * and the closing rules with it: a hand-off's session has no interpretation,
 * which a task opened as one always has.
 */
export async function releaseParent(
  tx: Database,
  session: { sessionId: SessionId; conversationId: string },
  guard: Condition,
): Promise<void> {
  await tx.execute(sql`
        UPDATE sessions SET parent_conversation_id = NULL,
          task_closing = CASE WHEN task_interpretation IS NULL THEN NULL
            ELSE task_closing END
        WHERE id = ${session.sessionId}::uuid
          AND parent_conversation_id = ${session.conversationId}::uuid
          AND ${held(guard)}`);
}

/**
 * The session, aliased `s`, of the conversation whose task request names
 * the input `input` joins and matches.
 */
export async function sessionOfRequestInput(
  executor: Database,
  conversationId: string,
  input: { join: (requestInputId: Expression) => Join; matches: Condition },
): Promise<string | null> {
  // Without the caller's join no session is read: the parent alone is no match.
  const join = input?.join?.(expression(sql`s.task_request->>'inputId'`));
  if (missing(join)) return null;
  const [made] = rowsOf<{ id: string }>(
    await executor.execute(sql`
          SELECT s.id FROM sessions s
          ${join}
          WHERE s.parent_conversation_id = ${conversationId}::uuid
            AND ${held(input.matches)}
          LIMIT 1`),
  );
  return made?.id ?? null;
}

/**
 * Brings the closing rules of hand-off sessions in line, at most `limit`
 * sessions each way, aliased `s`: `handed` ones without an
 * interpretation, still open, get `closing`; `unlinked` ones without
 * one or a parent lose theirs. A handed one keeps rules it already has.
 */
export async function syncTaskClosing(
  db: Database,
  options: { dryRun: boolean; limit: number },
  guards: { handed: Condition; unlinked: Condition; closing: TaskClosing },
): Promise<{ filled: number; cleared: number }> {
  const handed = sql`
    s.task_closing IS NULL
    AND s.task_interpretation IS NULL
    AND s.parent_conversation_id IS NOT NULL
    AND s.admission_state NOT IN (${sqlLiterals(CLOSING_ADMISSION_STATES)})
    AND ${held(guards.handed)}`;
  const takenBack = sql`
    s.task_closing IS NOT NULL
    AND s.task_interpretation IS NULL
    AND s.parent_conversation_id IS NULL
    AND ${held(guards.unlinked)}`;
  if (options.dryRun) {
    const [row] = rowsOf<{ filled: number; cleared: number }>(
      await db.execute(sql`
        SELECT
          (SELECT count(*)::int FROM (SELECT 1 FROM sessions s
            WHERE ${handed} LIMIT ${options.limit}) f) AS filled,
          (SELECT count(*)::int FROM (SELECT 1 FROM sessions s
            WHERE ${takenBack} LIMIT ${options.limit}) c) AS cleared`),
    );
    return { filled: row?.filled ?? 0, cleared: row?.cleared ?? 0 };
  }
  // A session another write holds is left to the next pass.
  const filled = rowsOf(
    await db.execute(sql`
      UPDATE sessions SET task_closing = ${JSON.stringify(guards.closing)}::jsonb
      WHERE id IN (SELECT s.id FROM sessions s WHERE ${handed}
        ORDER BY s.id LIMIT ${options.limit}
        FOR UPDATE OF s SKIP LOCKED)
        AND task_closing IS NULL
      RETURNING id`),
  );
  const cleared = rowsOf(
    await db.execute(sql`
      UPDATE sessions SET task_closing = NULL
      WHERE id IN (SELECT s.id FROM sessions s WHERE ${takenBack}
        ORDER BY s.id LIMIT ${options.limit}
        FOR UPDATE OF s SKIP LOCKED)
        AND task_interpretation IS NULL
        AND parent_conversation_id IS NULL
      RETURNING id`),
  );
  return { filled: filled.length, cleared: cleared.length };
}
