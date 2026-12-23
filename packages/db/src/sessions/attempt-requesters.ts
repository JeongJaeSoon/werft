import {
  ROOTED_REQUESTER_METHODS,
  requesterAuthSchema,
  type SlackUserKind,
} from "@werft-ai/contracts";
import type { AttemptRequesters } from "@werft-ai/platform";
import { and, asc, eq, sql } from "drizzle-orm";
import { heldRequesterKind, userKindNow } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { agentReleases, agents, sessions, turns } from "../schema.ts";

type TurnRequesterKind = SlackUserKind | "unknown" | null;

/**
 * Who a turn's Slack requester is to the workspace: its own credential's,
 * or for a push decision or a turn a wait woke the requester of the turn it
 * follows: a guest's wait wakes a guest's turn. A routine's run is asked for
 * by whoever wrote its instructions, kept when they were no member. Null when
 * the requester is no Slack person, as a member's routine; `unknown` when the
 * turn did not keep it, and for a push decision that names no turn's requester
 * to follow.
 */
export function requesterSlackKindOf(value: unknown): TurnRequesterKind {
  const parsed = requesterAuthSchema.safeParse(value);
  const method = (value as { method?: unknown } | null)?.method;
  if (!parsed.success) {
    return method === "slack_link" || method === "routine" ? "unknown" : null;
  }
  if (parsed.data.method === "push_decision" || parsed.data.method === "wait") {
    const root = parsed.data.root;
    if (root?.requester_auth != null) {
      return requesterSlackKindOf(root.requester_auth);
    }
    return root?.requester_kind === "routine" ? null : "unknown";
  }
  return parsed.data.method === "slack_link" || parsed.data.method === "routine"
    ? (parsed.data.slack_user_kind ?? "unknown")
    : null;
}

type AskedTurn = Pick<
  typeof turns.$inferSelect,
  "requesterKind" | "requesterId" | "requesterAuth"
>;

/** Whose request a turn is: its own requester, or its `root`'s. */
function askerOf(turn: AskedTurn): { kind: string | null; id: string | null } {
  const { data } = requesterAuthSchema.safeParse(turn.requesterAuth);
  const root =
    data?.method === "push_decision" || data?.method === "wait"
      ? data.root
      : undefined;
  return root === undefined
    ? { kind: turn.requesterKind, id: turn.requesterId }
    : { kind: root.requester_kind, id: root.requester_id };
}

/**
 * The kind of person who asked for a turn, for what its calls may carry: the
 * one place that says it. A way of asking that can be a guest's is told
 * apart here, and every credential path follows. A turn asked in Slack kept
 * it; of one asked in the console or with a personal key the person's linked
 * accounts say it. Null for the workspace's own people, its keys and
 * routines, and the agent.
 */
export async function turnRequesterKindOf(
  db: Database,
  workspaceId: string | null,
  turn: AskedTurn,
): Promise<TurnRequesterKind> {
  const asked = requesterSlackKindOf(turn.requesterAuth);
  if (asked !== null || workspaceId === null) return asked;
  const held = await heldRequesterKind(db, workspaceId, askerOf(turn));
  return held === "unconfirmed" || held === "unreadable" ? "unknown" : held;
}

const outside = (kind: TurnRequesterKind) =>
  kind === "guest" || kind === "external" || kind === "unknown";

const ROOTED = sql.join(
  [...ROOTED_REQUESTER_METHODS].map((method) => sql`${method}`),
  sql`, `,
);

/**
 * Who asked for the turns an attempt has run, the turns read in one statement:
 * the running one's requester, and all of them together. What a turn started
 * may outlive it, so a call is judged on every turn of its attempt. Three of
 * them count a turn that may be of an earlier attempt too: the agent's own
 * counts the last input before it that was not the agent's (`causeOfTurn`), one
 * that goes on from another (`carried_from`) counts that turn with all it was
 * delivered with, and one delivered with a cut-off turn's input first
 * (`cutOffInput`) counts that turn, whose own input it was given and not what
 * was put before it. Whoever answered a counted turn's question is counted with
 * its requester: the answer is input to it, or to the turn that goes on from it.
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
  // `delivered`: the turn counts with what it was delivered with, not for its
  // own input alone. Each step goes to a lower sequence, so it ends.
  const counted = sql`${turns.sequence} IN (
    WITH RECURSIVE counted (sequence, delivered) AS (
      SELECT own.sequence, true FROM turns own
      WHERE own.session_id = ${input.sessionId}
        AND own.attempt_id = ${input.attemptId}
      UNION
      SELECT before.sequence, before.delivered
      FROM counted
      JOIN turns t ON t.session_id = ${input.sessionId}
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
  const rows = await db
    .select({
      sequence: turns.sequence,
      status: turns.status,
      attemptId: turns.attemptId,
      requesterKind: turns.requesterKind,
      requesterId: turns.requesterId,
      requesterAuth: turns.requesterAuth,
      answeredOutside: sql<boolean>`EXISTS (
        SELECT 1 FROM pending_requests answered
        WHERE answered.session_id = ${turns.sessionId}
          AND answered.turn_id = ${turns.id}
          AND answered.kind = 'question'
          AND answered.answered_at IS NOT NULL
          AND answered.answered_by_kind <> 'member')`,
      // Answered on an image that kept no kind: the answerers' user ids.
      answeredUnkept: sql<(string | null)[]>`COALESCE((
        SELECT json_agg(DISTINCT answered.answered_by->>'actor_user_id')
        FROM pending_requests answered
        WHERE answered.session_id = ${turns.sessionId}
          AND answered.turn_id = ${turns.id}
          AND answered.kind = 'question'
          AND answered.answered_at IS NOT NULL
          AND answered.answered_by_kind IS NULL), '[]')`,
      // An old session names no workspace: its agent's is where its tools are.
      workspaceId: sql<
        string | null
      >`coalesce(${agents.workspaceId}, ${sessions.workspaceId})`,
    })
    .from(turns)
    .innerJoin(sessions, eq(sessions.id, turns.sessionId))
    .leftJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
    .leftJoin(agents, eq(agents.id, agentReleases.agentId))
    .where(and(eq(turns.sessionId, input.sessionId), counted))
    .orderBy(asc(turns.sequence));
  const own = rows.filter((turn) => turn.attemptId === input.attemptId);
  const running = own.find((turn) => turn.status === "running");
  // One person usually asked for most of the turns: each is read once.
  const kinds = new Map<string, Promise<TurnRequesterKind>>();
  const kindOf = (turn: (typeof rows)[number]) => {
    const key = JSON.stringify([
      turn.requesterKind,
      turn.requesterId,
      turn.requesterAuth,
    ]);
    const kind =
      kinds.get(key) ?? turnRequesterKindOf(db, turn.workspaceId, turn);
    kinds.set(key, kind);
    return kind;
  };
  const all = await Promise.all(rows.map(kindOf));
  const anyOutside =
    all.some(outside) ||
    rows.some((turn) => turn.answeredOutside) ||
    (await anyOutsideNow(db, rows));
  return {
    turnId: running === undefined ? null : String(running.sequence),
    requesterSlackKind: running === undefined ? null : await kindOf(running),
    attemptRequesters:
      own.length === 0 ? "none" : anyOutside ? "outside" : "inside",
  };
}

/** Whether one whose answer kept no kind is, by what is stored now, no member. */
async function anyOutsideNow(
  db: Database,
  rows: readonly {
    workspaceId: string | null;
    answeredUnkept: (string | null)[];
  }[],
): Promise<boolean> {
  const workspaceId = rows[0]?.workspaceId ?? null;
  for (const id of new Set(rows.flatMap((turn) => turn.answeredUnkept))) {
    if ((await userKindNow(db, workspaceId, id)) !== "member") return true;
  }
  return false;
}
