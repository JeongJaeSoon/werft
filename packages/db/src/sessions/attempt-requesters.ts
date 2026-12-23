import {
  ROOTED_REQUESTER_METHODS,
  requesterAuthSchema,
  type SlackUserKind,
} from "@werft-ai/contracts";
import type { AttemptRequesters } from "@werft-ai/platform";
import { and, asc, eq, type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { turns } from "../schema.ts";

type TurnRequesterKind = SlackUserKind | "unknown" | null;

/**
 * Who a turn's Slack requester is to the workspace: its own credential's,
 * or for a push decision or a turn a wait woke the requester of the turn it
 * follows: a guest's wait wakes a guest's turn. Null when the requester is
 * no Slack person, as a routine, which comes in on no credential; `unknown`
 * when the turn did not keep it, and for a push decision that names no turn's
 * requester to follow.
 */
export function requesterSlackKindOf(value: unknown): TurnRequesterKind {
  const parsed = requesterAuthSchema.safeParse(value);
  const method = (value as { method?: unknown } | null)?.method;
  if (!parsed.success) return method === "slack_link" ? "unknown" : null;
  if (parsed.data.method === "push_decision" || parsed.data.method === "wait") {
    const root = parsed.data.root;
    if (root?.requester_auth != null) {
      return requesterSlackKindOf(root.requester_auth);
    }
    return root?.requester_kind === "routine" ? null : "unknown";
  }
  return parsed.data.method === "slack_link"
    ? (parsed.data.slack_user_kind ?? "unknown")
    : null;
}

/**
 * The kind of person who asked for a turn, for what its calls may carry: the
 * one place that says it. A way of asking that can be a guest's is told
 * apart here, and every credential path follows. Null for the workspace's
 * own people, its keys and routines, and the agent.
 */
function turnRequesterKindOf(
  turn: Pick<typeof turns.$inferSelect, "requesterAuth">,
): TurnRequesterKind {
  return requesterSlackKindOf(turn.requesterAuth);
}

const outside = (kind: TurnRequesterKind) =>
  kind === "guest" || kind === "external" || kind === "unknown";

const ROOTED = sql.join(
  [...ROOTED_REQUESTER_METHODS].map((method) => sql`${method}`),
  sql`, `,
);

/**
 * The turns of a session that `which` picks, by the name it is given for the
 * table, and every turn each of them counts (`attemptRequestersOf`).
 */
function turnsAndCauses(
  db: Database,
  sessionId: string,
  which: (turn: SQL) => SQL,
) {
  // `delivered`: the turn counts with what it was delivered with, not for its
  // own input alone. Each step goes to a lower sequence, so it ends.
  const counted = sql`${turns.sequence} IN (
    WITH RECURSIVE counted (sequence, delivered) AS (
      SELECT own.sequence, true FROM turns own
      WHERE own.session_id = ${sessionId}
        AND ${which(sql`own`)}
      UNION
      SELECT before.sequence, before.delivered
      FROM counted
      JOIN turns t ON t.session_id = ${sessionId}
        AND t.sequence = counted.sequence
      CROSS JOIN LATERAL (
        SELECT t.prepended_turn AS sequence, false AS delivered
        WHERE counted.delivered
          AND t.prepended_turn < t.sequence
          AND t.prepend_skip_reason IS NULL
        UNION ALL
        SELECT source.sequence, true FROM turns source
        WHERE t.requester_auth #>> '{carried_from,turn}' IS NOT NULL
          AND source.session_id = t.session_id
          AND source.sequence < t.sequence
          AND source.sequence::text = t.requester_auth #>> '{carried_from,turn}'
          AND lower(COALESCE(
            t.requester_auth #>> '{carried_from,session_id}',
            t.session_id::text)) = t.session_id::text
        UNION ALL
        SELECT (
          SELECT asked.sequence FROM turns asked
          WHERE asked.session_id = t.session_id
            AND asked.sequence < t.sequence
            AND asked.requester_kind IS DISTINCT FROM 'agent'
          ORDER BY asked.sequence DESC LIMIT 1), true
        WHERE t.requester_kind = 'agent'
          AND COALESCE(t.requester_auth->>'method', '') NOT IN (${ROOTED})
      ) before
    )
    SELECT counted.sequence FROM counted)`;
  return db
    .select({
      sequence: turns.sequence,
      status: turns.status,
      attemptId: turns.attemptId,
      requesterAuth: turns.requesterAuth,
    })
    .from(turns)
    .where(and(eq(turns.sessionId, sessionId), counted))
    .orderBy(asc(turns.sequence));
}

/**
 * Whether a turn, run or not yet, is asked for by someone whose attempt is
 * lent no credential: what `attemptRequesters: "outside"` says of it alone.
 */
export async function turnAskedFromOutside(
  db: Database,
  turn: { id: number; sessionId: string },
): Promise<boolean> {
  const rows = await turnsAndCauses(
    db,
    turn.sessionId,
    (named) => sql`${named}.id = ${turn.id}`,
  );
  return rows.some((row) => outside(turnRequesterKindOf(row)));
}

/**
 * Who asked for the turns an attempt has run, read in one statement: the
 * running one's requester, and all of them together. What a turn started may
 * outlive it, so a call is judged on every turn of its attempt. Three of them
 * count a turn that may be of an earlier attempt too: the agent's own counts
 * the last input before it that was not the agent's (`causeOfTurn`), one
 * that goes on from another (`carried_from`) counts that turn with all it was
 * delivered with, and one delivered with a cut-off turn's input first
 * (`cutOffInput`) counts that turn, whose own input it was given and not what
 * was put before it.
 */
export async function attemptRequestersOf(
  db: Database,
  input: { sessionId: string; attemptId: string },
): Promise<{
  /** The running turn's public id; null between turns. */
  turnId: string | null;
  /** The running turn's own requester; null between turns. */
  requesterSlackKind: TurnRequesterKind;
  attemptRequesters: AttemptRequesters;
}> {
  const rows = await turnsAndCauses(
    db,
    input.sessionId,
    (turn) => sql`${turn}.attempt_id = ${input.attemptId}`,
  );
  const own = rows.filter((turn) => turn.attemptId === input.attemptId);
  const running = own.find((turn) => turn.status === "running");
  return {
    turnId: running === undefined ? null : String(running.sequence),
    requesterSlackKind:
      running === undefined ? null : turnRequesterKindOf(running),
    attemptRequesters:
      own.length === 0
        ? "none"
        : rows.some((turn) => outside(turnRequesterKindOf(turn)))
          ? "outside"
          : "inside",
  };
}
