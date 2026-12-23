import {
  ROOTED_REQUESTER_METHODS,
  requesterAuthSchema,
  type SlackUserKind,
} from "@werft-ai/contracts";
import type { AttemptRequesters } from "@werft-ai/platform";
import { and, asc, eq, or, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { turns } from "../schema.ts";

type TurnRequesterKind = SlackUserKind | "unknown" | null;

/**
 * Who a turn's Slack requester is to the workspace: its own credential's,
 * or for a push decision or a turn a wait woke the requester of the turn it
 * follows: a guest's wait wakes a guest's turn. Null when the requester is
 * no Slack person; `unknown` when the turn did not keep it, and for a push
 * decision that names no turn's requester to follow.
 */
export function requesterSlackKindOf(value: unknown): TurnRequesterKind {
  const parsed = requesterAuthSchema.safeParse(value);
  const method = (value as { method?: unknown } | null)?.method;
  if (!parsed.success) return method === "slack_link" ? "unknown" : null;
  if (parsed.data.method === "push_decision" || parsed.data.method === "wait") {
    const root = parsed.data.root?.requester_auth;
    return root === undefined || root === null
      ? "unknown"
      : requesterSlackKindOf(root);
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
 * Who asked for the turns an attempt has run, read in one statement: the
 * running one's requester, and all of them together. What a turn started may
 * outlive it, so a call is judged on every turn of its attempt. The agent's
 * own turn counts as the last input before it that was not the agent's, which
 * may be of an earlier attempt (`causeOfTurn`).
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
  const ran = and(
    eq(turns.sessionId, input.sessionId),
    eq(turns.attemptId, input.attemptId),
  );
  const carriedOn = sql`${turns.sequence} IN (
    SELECT (
      SELECT asked.sequence FROM turns asked
      WHERE asked.session_id = own.session_id
        AND asked.sequence < own.sequence
        AND asked.requester_kind IS DISTINCT FROM 'agent'
      ORDER BY asked.sequence DESC LIMIT 1)
    FROM turns own
    WHERE own.session_id = ${input.sessionId}
      AND own.attempt_id = ${input.attemptId}
      AND own.requester_kind = 'agent'
      AND COALESCE(own.requester_auth->>'method', '') NOT IN (${ROOTED}))`;
  const rows = await db
    .select({
      sequence: turns.sequence,
      status: turns.status,
      attemptId: turns.attemptId,
      requesterAuth: turns.requesterAuth,
    })
    .from(turns)
    .where(or(ran, and(eq(turns.sessionId, input.sessionId), carriedOn)))
    .orderBy(asc(turns.sequence));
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
