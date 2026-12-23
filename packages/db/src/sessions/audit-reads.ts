import type { SessionReader } from "@werft-ai/platform";
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { workspaces } from "../schema.ts";
import { resultParts } from "./result-parts.ts";
import {
  pendingRequests,
  sessions,
  turnContinuations,
  turns,
} from "./schema.ts";

/** A title cut or made from a deleted first message reads as none. */
export function withheldTitle(
  row: Pick<typeof sessions.$inferSelect, "title" | "titleSource">,
  firstDeletedAt: Date | null,
): { title: string | null; title_deleted_at: string | null } {
  return firstDeletedAt !== null &&
    (row.titleSource === "derived" || row.titleSource === "generated")
    ? { title: null, title_deleted_at: firstDeletedAt.toISOString() }
    : { title: row.title, title_deleted_at: null };
}

/** Whether the workspace's audit reads leave out what people wrote in Slack. */
export async function auditSlackTextHidden(
  db: Database,
  workspaceId: string,
): Promise<boolean> {
  const [row] = await db
    .select({
      hidden: sql<boolean>`coalesce(${workspaces.settings} -> 'audit_slack_text_hidden' = 'true'::jsonb, false)`,
    })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));
  return row?.hidden === true;
}

/**
 * The sessions of `sessionIds` whose title an audit read leaves out, or null
 * when the workspace leaves nothing out. Those are the titles cut or made
 * from a first message written in Slack; a title a person gave stays.
 */
export async function auditHiddenTitles(
  db: Database,
  ownerId: string,
  sessionIds: readonly string[],
): Promise<Set<string> | null> {
  if (!(await auditSlackTextHidden(db, ownerId))) return null;
  const rows = await db
    .select({ id: sessions.id })
    .from(sessions)
    .innerJoin(
      turns,
      and(eq(turns.sessionId, sessions.id), eq(turns.sequence, 1)),
    )
    .where(
      and(
        eq(sessions.ownerId, ownerId),
        inArray(sessions.id, [...sessionIds]),
        eq(turns.channel, "slack"),
        sql`${sessions.titleSource} IS DISTINCT FROM 'user'`,
      ),
    );
  return new Set(rows.map((row) => row.id));
}

/**
 * The stored instruction, end reason and answer of the session's turns named,
 * by turn id. Every other read leaves them out once Slack deleted the
 * instruction; only an audit read asks here.
 */
async function auditStoredTexts(
  db: Database,
  ownerId: string,
  sessionId: string,
  turnIds: readonly string[],
) {
  if (turnIds.length === 0) return new Map();
  const rows = await db
    .select({
      sequence: turns.sequence,
      message: turns.message,
      terminalReason: turns.terminalReason,
      resultJson: turns.resultJson,
    })
    .from(turns)
    .innerJoin(sessions, eq(sessions.id, turns.sessionId))
    .where(
      and(
        eq(sessions.ownerId, ownerId),
        eq(sessions.id, sessionId),
        inArray(turns.sequence, turnIds.map(Number)),
      ),
    );
  return new Map(
    rows.map(({ sequence, message, terminalReason, resultJson }) => [
      String(sequence),
      {
        message,
        terminal_reason: terminalReason,
        result: resultParts(resultJson).result,
      },
    ]),
  );
}

/**
 * Whether the answers a turn carries on with were written in Slack, by turn
 * id: the channel of that turn says where its request came from, not where a
 * person answered. A turn that carries no answers is left out, and so is one
 * with an answer whose surface was never kept, unless another came from Slack.
 */
async function auditAnsweredInSlack(
  db: Database,
  ownerId: string,
  sessionId: string,
  turnIds: readonly string[],
): Promise<Map<string, boolean>> {
  if (turnIds.length === 0) return new Map();
  const rows = await db
    .select({
      sequence: turns.sequence,
      slack: sql<boolean>`bool_or(${pendingRequests.answerSurface} = 'slack') IS TRUE`,
      unknown: sql<boolean>`bool_or(${pendingRequests.answerSurface} IS NULL)`,
    })
    .from(turns)
    .innerJoin(sessions, eq(sessions.id, turns.sessionId))
    .innerJoin(turnContinuations, eq(turnContinuations.turnId, turns.id))
    .innerJoin(
      pendingRequests,
      and(
        eq(pendingRequests.turnId, turnContinuations.parkedTurnId),
        isNotNull(pendingRequests.answer),
      ),
    )
    .where(
      and(
        eq(sessions.ownerId, ownerId),
        eq(sessions.id, sessionId),
        inArray(turns.sequence, turnIds.map(Number)),
      ),
    )
    .groupBy(turns.sequence);
  return new Map(
    rows.flatMap(({ sequence, slack, unknown }) =>
      slack || !unknown ? [[String(sequence), slack]] : [],
    ),
  );
}

/** The session reader's reads that only an audit read makes. */
export const auditReads = (
  db: Database,
): Pick<
  SessionReader,
  "auditHiddenTitles" | "auditStoredTexts" | "auditAnsweredInSlack"
> => ({
  auditAnsweredInSlack: (ownerId, sessionId, turnIds) =>
    auditAnsweredInSlack(db, ownerId, sessionId, turnIds),
  auditHiddenTitles: (ownerId, sessionIds) =>
    auditHiddenTitles(db, ownerId, sessionIds),
  auditStoredTexts: (ownerId, sessionId, turnIds) =>
    auditStoredTexts(db, ownerId, sessionId, turnIds),
});
