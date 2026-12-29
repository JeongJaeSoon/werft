import { randomUUID } from "node:crypto";
import type { SessionShareScope } from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import { scopeOfShare } from "../access-control/index.ts";
import { notifyAfterCommit } from "../commit-notices.ts";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { insertReceipt, systemReceipt } from "./receipt-writes.ts";
import { type Condition, held } from "./session-fragments.ts";

/** A session as its scope is read now (no share row: workspace). */
export type SessionScopeRow = {
  sessionId: string;
  ownerId: string;
  workspaceId: string | null;
  scope: SessionShareScope;
  parentConversationId: string | null;
};

/**
 * The session, aliased `s`, `guard` picks narrowed to `private_channel`:
 * from any scope but a private one, save that the people or team chosen are
 * kept. A missing guard narrows none. Once narrowed, open streams are woken
 * with `sessionId`, spelled as the caller names the session.
 */
export async function narrowSessionToChannel(
  tx: Database,
  guard: Condition,
  sessionId: string,
): Promise<void> {
  const narrowed = rowsOf<{ session_id: string }>(
    await tx.execute(sql`
    INSERT INTO session_shares (session_id, owner_id, workspace_id, scope,
      updated_by, updated_at, revision)
    SELECT s.id, s.owner_id, s.workspace_id, 'private_channel', NULL,
      ${DB_NOW}, 1
    FROM sessions s
    WHERE s.workspace_id IS NOT NULL AND ${held(guard)}
    ON CONFLICT (session_id) DO UPDATE
      SET scope = EXCLUDED.scope, updated_by = NULL,
        updated_at = EXCLUDED.updated_at,
        revision = session_shares.revision + 1
      WHERE session_shares.scope = 'workspace'
    RETURNING session_id`),
  );
  // Open streams re-read on this wakeup and end if they no longer see it.
  if (narrowed.length > 0) {
    await notifyAfterCommit(tx, "session_events", sessionId);
  }
  await keepChosenShares(tx, guard, "private_channel", null);
}

/**
 * The people or team chosen for the sessions, aliased `s`, that `guard` picks
 * stay chosen as their channel becomes `kind`: a share moves to `chosen_scope`
 * while the channel is private and back once it is public, so `readScope`
 * says the same throughout. An empty parent is filled with
 * `parentConversationId` first, so the channel's door holds the session. The
 * open streams of each one written are woken: who passes the door changed.
 */
export async function keepChosenShares(
  tx: Database,
  guard: Condition,
  kind: "public_channel" | "private_channel",
  parentConversationId: string | null,
): Promise<void> {
  if (parentConversationId !== null) {
    await tx.execute(sql`
      UPDATE sessions s SET parent_conversation_id = ${parentConversationId}::uuid
      WHERE s.parent_conversation_id IS NULL AND ${held(guard)}`);
  }
  const written = rowsOf<{ session_id: string }>(
    await tx.execute(
      kind === "private_channel"
        ? sql`
          UPDATE session_shares sh SET chosen_scope = sh.scope, scope = 'private'
          FROM sessions s
          WHERE s.id = sh.session_id AND sh.scope IN ('people', 'team')
            AND ${held(guard)}
          RETURNING sh.session_id`
        : sql`
          UPDATE session_shares sh SET scope = sh.chosen_scope, chosen_scope = NULL
          FROM sessions s
          WHERE s.id = sh.session_id AND sh.chosen_scope IS NOT NULL
            AND ${held(guard)}
          RETURNING sh.session_id`,
    ),
  );
  for (const { session_id } of written) {
    await notifyAfterCommit(tx, "session_events", session_id);
  }
}

/**
 * Locks the sessions `guard` holds of, the row unaliased (`sessions`), in
 * id order. The session row comes before its share, as a share change takes
 * them (setShare), so scopes read after this see any change that held them.
 * A missing guard locks none.
 */
export async function lockSessionsOf(
  tx: Database,
  guard: Condition,
): Promise<ReadonlySet<string>> {
  const rows = rowsOf<{ id: string }>(
    await tx.execute(sql`
      SELECT id FROM sessions WHERE ${held(guard)}
      ORDER BY id FOR UPDATE`),
  );
  return new Set(rows.map((row) => row.id));
}

/** The sessions, aliased `s`, `guard` holds of, each once, in id order. */
export async function sessionScopes(
  db: Database,
  guard: Condition,
): Promise<SessionScopeRow[]> {
  const rows = rowsOf<{
    session_id: string;
    owner_id: string;
    workspace_id: string | null;
    scope: SessionShareScope;
    parent_conversation_id: string | null;
  }>(
    await db.execute(sql`
      SELECT s.id AS session_id, s.owner_id, s.workspace_id,
        coalesce(${scopeOfShare(sql`sh`)}, 'workspace') AS scope,
        s.parent_conversation_id
      FROM sessions s
      LEFT JOIN session_shares sh ON sh.session_id = s.id
      WHERE ${held(guard)}
      ORDER BY s.id`),
  );
  return rows.map((row) => ({
    sessionId: row.session_id,
    ownerId: row.owner_id,
    workspaceId: row.workspace_id,
    scope: row.scope,
    parentConversationId: row.parent_conversation_id,
  }));
}

/**
 * Moves one session's share `from` the scope a plan read `to` another, in
 * the caller's transaction, which holds the session. Into
 * `private_channel`, an empty parent is filled with `parentConversationId`
 * first, so the channel's members find the session. Only from the scope the
 * plan read: a share changed meanwhile wins, and nothing more is written.
 * Given a `receipt`, the owner's `share_session` receipt is written with
 * the result it makes once the share is, so a failed receipt rolls the move
 * back with it. Whether it was written.
 */
export async function moveSessionShare(
  tx: Database,
  session: { sessionId: string; ownerId: string; workspaceId: string },
  move: { from: SessionShareScope; to: SessionShareScope },
  options: {
    parentConversationId: string | null;
    receipt: (() => Record<string, unknown>) | null;
  },
): Promise<boolean> {
  if (move.to === "private_channel") {
    await tx.execute(sql`
        UPDATE sessions SET parent_conversation_id = ${options.parentConversationId}::uuid
        WHERE id = ${session.sessionId}::uuid AND parent_conversation_id IS NULL`);
  }
  const written = rowsOf<{ session_id: string }>(
    await tx.execute(sql`
      INSERT INTO session_shares (session_id, owner_id, workspace_id, scope,
        updated_by, updated_at, revision)
      VALUES (${session.sessionId}::uuid, ${session.ownerId},
        ${session.workspaceId}::uuid, ${move.to}, NULL, ${DB_NOW}, 1)
      ON CONFLICT (session_id) DO UPDATE
        SET scope = EXCLUDED.scope, updated_by = NULL,
          updated_at = EXCLUDED.updated_at,
          revision = session_shares.revision + 1
        WHERE session_shares.scope = ${move.from}
      RETURNING session_id`),
  );
  if (written.length === 0) return false;
  if (options.receipt !== null) {
    // On the owner's receipt list, as an owner's own share change is.
    await insertReceipt(
      tx,
      systemReceipt({
        id: randomUUID(),
        ownerId: session.ownerId,
        requestId: null,
        operation: "share_session",
        targetRef: {
          session_id: session.sessionId,
          turn_id: null,
          request_id: null,
        },
        status: "succeeded",
        result: options.receipt(),
      }),
    );
  }
  // Open streams re-read on this wakeup and end if they no longer see it.
  await notifyAfterCommit(tx, "session_events", session.sessionId);
  return true;
}
