import {
  type AuditAuthorKind,
  BUILTIN_MCP_SERVER_NAMES,
} from "@werft-ai/contracts";
import type { AuditMcpAccounts, SessionReader } from "@werft-ai/platform";
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { workspaces } from "../schema.ts";
import type { PersonKind } from "../schema-shared.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";
import { agentsNamedIn } from "./agent-names.ts";
import { requesterSlackKindOf } from "./attempt-requesters.ts";
import {
  events,
  pendingRequests,
  receipts,
  sessionEventArchives,
  sessions,
  toolCallAudits,
  turnContinuations,
  turns,
} from "./schema.ts";
import { wordsFrom } from "./words-from.ts";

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
      requesterAuth: turns.requesterAuth,
      terminalReason: turns.terminalReason,
      // Archiving moves a session's events up to a point in time, so a turn
      // that ran before it has events there.
      answerArchived: sql<boolean>`${turns.startedAt} IS NOT NULL AND EXISTS (
        SELECT 1 FROM ${sessionEventArchives}
        WHERE ${sessionEventArchives.sessionId} = ${turns.sessionId}
          AND ${sessionEventArchives.lastCreatedAt} >= ${turns.createdAt})`,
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
  // The engine's end of a turn holds no text: the answer is what the agent
  // wrote in it, subagents aside. Events moved to the archive are not read.
  const written = await db
    .select({
      sequence: turns.sequence,
      answer: sql<
        string | null
      >`string_agg(nullif(${events.neutral} ->> 'text', ''), CASE WHEN ${events.payload} ->> 'continues' = 'true' THEN '' ELSE E'\n\n' END ORDER BY ${events.id})`,
    })
    .from(events)
    .innerJoin(turns, eq(turns.id, events.turnId))
    .where(
      and(
        eq(events.sessionId, sessionId),
        eq(events.type, "assistant"),
        sql`${events.payload} ->> 'parent_tool_use_id' IS NULL`,
        inArray(turns.sequence, turnIds.map(Number)),
      ),
    )
    .groupBy(turns.sequence);
  const answers = new Map(written.map((row) => [row.sequence, row.answer]));
  const carried = await carriedAuthorKinds(db, sessionId, turnIds);
  const messages = rows.map((row) => row.message);
  const named = await agentsNamedIn(db, sessionId, messages);
  return new Map(
    rows.map((row) => [
      String(row.sequence),
      {
        message: named(row.message),
        author_kind: carried.has(row.sequence)
          ? (carried.get(row.sequence) ?? null)
          : slackAuthorKindOf(row.requesterAuth),
        terminal_reason: row.terminalReason,
        answer: answers.get(row.sequence) ?? null,
        answer_archived: row.answerArchived,
      },
    ]),
  );
}

/** Who sent a turn's instruction in Slack; null when no person did, there. */
function slackAuthorKindOf(requesterAuth: unknown): AuditAuthorKind | null {
  const auth = requesterAuth as { method?: unknown } | null;
  if (auth?.method !== "slack_link") return null;
  const kind = requesterSlackKindOf(auth);
  return kind === "unknown" ? "unconfirmed" : kind;
}

type CarriedAnswer = {
  by: unknown;
  kind: PersonKind | null;
  surface: string | null;
};

/**
 * Who wrote the text of each turn that carries a parked one on, by turn
 * sequence. Such a turn keeps the parked turn's requester, and its text is
 * what people answered.
 */
async function carriedAuthorKinds(
  db: Database,
  sessionId: string,
  turnIds: readonly string[],
): Promise<Map<number, AuditAuthorKind | null>> {
  const rows = await db
    .select({
      sequence: turns.sequence,
      answered: isNotNull(pendingRequests.answer).mapWith(Boolean),
      by: pendingRequests.answeredBy,
      kind: pendingRequests.answeredByKind,
      surface: pendingRequests.answerSurface,
    })
    .from(turns)
    .innerJoin(turnContinuations, eq(turnContinuations.turnId, turns.id))
    .leftJoin(
      pendingRequests,
      eq(pendingRequests.turnId, turnContinuations.parkedTurnId),
    )
    .where(
      and(
        eq(turns.sessionId, sessionId),
        inArray(turns.sequence, turnIds.map(Number)),
      ),
    );
  const answers = new Map<number, CarriedAnswer[]>();
  for (const { sequence, answered, ...answer } of rows) {
    const given = answers.get(sequence) ?? [];
    answers.set(sequence, answered ? [...given, answer] : given);
  }
  return new Map(
    [...answers].map(([sequence, given]) => [sequence, answererKindOf(given)]),
  );
}

/**
 * What the one person who answered was to the workspace then; null when
 * nobody answered in Slack, and `unconfirmed` when the answers are not known
 * to be one person's.
 */
function answererKindOf(
  answers: readonly CarriedAnswer[],
): AuditAuthorKind | null {
  const [first] = answers;
  if (
    !first ||
    answers.every(({ surface }) => surface !== null && surface !== "slack")
  ) {
    return null;
  }
  // Slack people without an account here share the installation's principal,
  // so two answers are one person's only when both name the same account.
  const accountOf = ({ by }: CarriedAnswer) =>
    (by as { actor_user_id?: unknown } | null)?.actor_user_id ?? null;
  const onePerson =
    answers.length === 1 ||
    (accountOf(first) !== null &&
      answers.every(
        (answer) =>
          accountOf(answer) === accountOf(first) && answer.kind === first.kind,
      ));
  return !onePerson || first.kind === null || first.kind === "unknown"
    ? "unconfirmed"
    : first.kind;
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

/**
 * How often each tool was called in the turns named, by turn id, from the
 * tool-call audit: names and counts only, no input or result.
 */
async function auditToolCalls(
  db: Database,
  ownerId: string,
  sessionId: string,
  turnIds: readonly string[],
) {
  const calls = new Map<string, { name: string; count: number }[]>();
  if (turnIds.length === 0) return calls;
  const rows = await db
    .select({
      turnId: toolCallAudits.turnId,
      name: toolCallAudits.toolName,
      // A call that was asked about has two rows.
      count: sql<number>`count(DISTINCT (${toolCallAudits.attemptId}, ${toolCallAudits.callKey}))::int`,
    })
    .from(toolCallAudits)
    .where(
      and(
        eq(toolCallAudits.ownerId, ownerId),
        eq(toolCallAudits.sessionId, sessionId),
        inArray(toolCallAudits.turnId, turnIds.map(Number)),
      ),
    )
    .groupBy(toolCallAudits.turnId, toolCallAudits.toolName)
    .orderBy(toolCallAudits.turnId, toolCallAudits.toolName);
  for (const { turnId, name, count } of rows) {
    const id = String(turnId);
    calls.set(id, [...(calls.get(id) ?? []), { name, count }]);
  }
  return calls;
}

/** From the `call_mcp` receipts of the registered servers' calls. */
async function auditMcpAccounts(
  db: Database,
  ownerId: string,
  sessionId: string,
  turnId: string,
): Promise<AuditMcpAccounts> {
  // `ran`: the session until a later turn starts, and those whose words it
  // holds, each up to when they were taken. What runs on after the turn ends is
  // stored on it until then, and its calls name no turn. receipts has no
  // index on its session; the owner's, over those times, keeps the read to
  // those rows. A refused call may name no owner: nothing was asked on
  // anyone's.
  const rows = rowsOf<{
    sequence: string | null;
    server: string;
    tool: string;
    personal: boolean;
    unrecorded: boolean;
  }>(
    await db.execute(sql`
      WITH RECURSIVE later(sequence, started_at) AS (
        SELECT n.sequence, n.started_at
        FROM ${turns} t JOIN ${turns} n ON n.session_id = t.session_id
          AND n.sequence > t.sequence AND n.started_at > t.started_at
        WHERE t.session_id = ${sessionId} AND t.sequence = ${Number(turnId)}
      ), ran(id, since, until, own, began) AS (
        SELECT s.id, s.created_at,
          coalesce((SELECT min(started_at) FROM later), now())
            + interval '1 minute', true, t.started_at
        FROM ${turns} t JOIN ${sessions} s ON s.id = t.session_id
        WHERE s.owner_id = ${ownerId} AND t.session_id = ${sessionId}
          AND t.sequence = ${Number(turnId)}
        UNION ALL
        SELECT s.id, s.created_at, ran.since, false, NULL
        FROM ran JOIN ${wordsFrom} w ON w.session_id = ran.id
        JOIN ${sessions} s ON s.id = w.source_id
        WHERE s.owner_id = ${ownerId}
      )
      SELECT CASE WHEN ran.own THEN coalesce(r.target_ref ->> 'turn_id',
          CASE WHEN r.created_at >= ran.began THEN ${turnId}::text END)
        END AS sequence,
        r.result ->> 'server_id' AS server, r.result ->> 'tool' AS tool,
        bool_or(r.result ->> 'connection_owner' = 'user') IS TRUE AS personal,
        bool_or(r.result ->> 'connection_owner' IS NULL
          AND r.status = 'accepted') AS unrecorded
      FROM ran JOIN ${receipts} r ON r.owner_id = ${ownerId}
        AND r.created_at >= ran.since AND r.created_at <= ran.until
        AND r.operation = 'call_mcp'
        AND r.target_ref ->> 'session_id' = ran.id::text
        AND (ran.own AND r.target_ref ->> 'turn_id' IN (
          SELECT sequence::text FROM later)) IS NOT TRUE
      WHERE r.result ->> 'tool' IS NOT NULL
        AND r.result ->> 'server_id' NOT IN (${sqlLiterals(BUILTIN_MCP_SERVER_NAMES)})
      GROUP BY 1, 2, 3 ORDER BY 2, 3`),
  );
  return {
    tools: rows.flatMap((row) =>
      row.sequence === turnId
        ? [
            {
              server: row.server,
              tool: row.tool,
              account: row.personal
                ? ("personal" as const)
                : row.unrecorded
                  ? ("unrecorded" as const)
                  : ("shared" as const),
            },
          ]
        : [],
    ),
    beforeOrIn: rows.some((row) => row.personal || row.unrecorded),
  };
}

/** The session reader's reads that only an audit read makes. */
export const auditReads = (
  db: Database,
): Pick<
  SessionReader,
  | "auditHiddenTitles"
  | "auditStoredTexts"
  | "auditToolCalls"
  | "auditMcpAccounts"
  | "auditAnsweredInSlack"
> => ({
  auditMcpAccounts: (ownerId, sessionId, turnId) =>
    auditMcpAccounts(db, ownerId, sessionId, turnId),
  auditToolCalls: (ownerId, sessionId, turnIds) =>
    auditToolCalls(db, ownerId, sessionId, turnIds),
  auditAnsweredInSlack: (ownerId, sessionId, turnIds) =>
    auditAnsweredInSlack(db, ownerId, sessionId, turnIds),
  auditHiddenTitles: (ownerId, sessionIds) =>
    auditHiddenTitles(db, ownerId, sessionIds),
  auditStoredTexts: (ownerId, sessionId, turnIds) =>
    auditStoredTexts(db, ownerId, sessionId, turnIds),
});
