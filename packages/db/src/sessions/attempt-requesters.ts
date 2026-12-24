import {
  ROOTED_REQUESTER_METHODS,
  requesterAuthSchema,
  type SlackUserKind,
} from "@werft-ai/contracts";
import type { AttemptRequesters } from "@werft-ai/platform";
import { and, asc, eq, type SQL, sql } from "drizzle-orm";
import {
  heldRequesterKind,
  insideAgent,
  storedRequester,
} from "../access-control/index.ts";
import { UUID } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import { agentReleases, agents, sessions, turns } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";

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
 * The kind of person who asked for a turn, for whether it may run: a turn
 * asked in Slack kept it; of one asked in the console or with a personal key
 * the person's linked accounts say it. Null for whoever the guest setting
 * does not hold, the workspace's keys and routines, and the agent.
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

/**
 * The same for what its calls may carry: the one place that says it, and
 * every credential path follows. An admin whose linked account is another
 * organization's may use an agent, and is lent none of the workspace's
 * credentials.
 */
export async function creditedRequesterKindOf(
  db: Database,
  workspaceId: string | null,
  turn: AskedTurn,
): Promise<TurnRequesterKind> {
  const asked = requesterSlackKindOf(turn.requesterAuth);
  if (asked !== null || workspaceId === null) return asked;
  const stored = await storedRequester(db, workspaceId, askerOf(turn));
  if (stored === null) return null;
  return stored.kind === "external"
    ? "external"
    : turnRequesterKindOf(db, workspaceId, turn);
}

/**
 * Whether everyone whose words the turns take in is known to be inside the
 * agent now (`insideAgent`): who asked, and for a session's turn (`id`) also
 * who wrote each post it came from and who answered what it asked. A post
 * with no input of the session's own turns is by nobody known. A key and a
 * routine are their maker's. A turn of the agent's own is the one's it counts
 * with (`turnRequestersOf`). False when nobody is known to have asked.
 */
export async function askedInsideAgent(
  db: Database,
  agent: { workspaceId: string; agentId: string },
  asked: readonly (AskedTurn & { id?: number })[],
): Promise<boolean> {
  const askers = asked
    .filter(
      (turn) =>
        turn.requesterKind !== "agent" ||
        ROOTED_REQUESTER_METHODS.has(
          (turn.requesterAuth as { method?: unknown } | null)?.method,
        ),
    )
    .map(askerOf);
  const ids = JSON.stringify(asked.flatMap((turn) => turn.id ?? []));
  const [row] = rowsOf<{ inside: boolean | null }>(
    await db.execute(sql`
      WITH turn AS (
        SELECT t.id, t.session_id, t.sources FROM turns t
        WHERE t.id IN (
          SELECT value::bigint FROM jsonb_array_elements_text(${ids}::jsonb))
      ), who AS (
        SELECT a.kind, a.id
        FROM jsonb_to_recordset(${JSON.stringify(askers)}::jsonb)
          AS a (kind text, id text)
        UNION ALL
        SELECT i.requester_kind, i.requester_id
        FROM turn
        CROSS JOIN LATERAL jsonb_array_elements(turn.sources->'direct') post
        LEFT JOIN conversation_inputs i ON i.workspace_id = ${agent.workspaceId}::uuid
          AND i.slack_team_id = post->>'team_id'
          AND i.slack_channel_id = post->>'channel_id'
          AND i.slack_ts = post->>'ts'
          AND i.turn_id IN (
            SELECT own.id FROM turns own WHERE own.session_id = turn.session_id)
        UNION ALL
        SELECT 'user', p.answered_by->>'actor_user_id'
        FROM turn
        JOIN pending_requests p ON p.session_id = turn.session_id
          AND p.turn_id = turn.id AND p.answer_sequence IS NOT NULL
      ), person AS (
        SELECT CASE
          WHEN who.kind = 'slack_user' THEN (
            SELECT la.user_id FROM linked_accounts la
            WHERE la.workspace_id = ${agent.workspaceId}::uuid
              AND la.provider = 'slack' AND la.status <> 'revoked'
              AND la.external_user_id = who.id
            LIMIT 1)
          WHEN who.id !~* ${UUID.source} THEN NULL
          WHEN who.kind = 'user' THEN who.id::uuid
          WHEN who.kind = 'api_key' THEN (
            SELECT k.created_by_user_id FROM api_keys k
            WHERE k.id = who.id::uuid)
          WHEN who.kind = 'routine' THEN (
            SELECT r.created_by_user_id FROM routines r
            WHERE r.id = who.id::uuid)
          END AS id
        FROM who
      )
      SELECT bool_and(person.id IS NOT NULL AND ${insideAgent(
        db,
        agent.workspaceId,
        sql`person.id`,
        agent.agentId,
      )}) AS inside
      FROM person`),
  );
  return row?.inside === true;
}

const outside = (kind: TurnRequesterKind) =>
  kind === "guest" || kind === "external" || kind === "unknown";

const ROOTED = sql.join(
  [...ROOTED_REQUESTER_METHODS].map((method) => sql`${method}`),
  sql`, `,
);

/**
 * Who asked for the turns an attempt has run: the running one's requester,
 * and all of them together. The turns are read in one statement. What a turn started may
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
  const counted = await countedTurns(
    db,
    input.sessionId,
    (turn) => sql`${turn}.attempt_id = ${input.attemptId}`,
  );
  const own = counted.filter((turn) => turn.attemptId === input.attemptId);
  const running = own.find((turn) => turn.status === "running");
  return {
    turnId: running === undefined ? null : String(running.sequence),
    requesterSlackKind: running?.kind ?? null,
    attemptRequesters:
      own.length === 0
        ? "none"
        : counted.some(({ kind }) => outside(kind))
          ? "outside"
          : "inside",
  };
}

/**
 * Whether a turn, run or not yet, is asked for by someone whose attempt is
 * lent no credential: `attemptRequestersOf`'s "outside", said of it alone.
 */
export async function turnAskedFromOutside(
  db: Database,
  turn: { id: number; sessionId: string },
): Promise<boolean> {
  const counted = await countedTurns(
    db,
    turn.sessionId,
    (named) => sql`${named}.id = ${turn.id}`,
  );
  return counted.some(({ kind }) => outside(kind));
}

/**
 * The turns of a session that `which` picks, by the name it is given for the
 * table, and every turn each of them counts, with who asked for each.
 */
async function countedTurns(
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
  const rows = await db
    .select({
      id: turns.id,
      sequence: turns.sequence,
      status: turns.status,
      attemptId: turns.attemptId,
      requesterKind: turns.requesterKind,
      requesterId: turns.requesterId,
      requesterAuth: turns.requesterAuth,
      // An old session names no workspace: its agent's is where its tools are.
      workspaceId: sql<
        string | null
      >`coalesce(${agents.workspaceId}, ${sessions.workspaceId})`,
    })
    .from(turns)
    .innerJoin(sessions, eq(sessions.id, turns.sessionId))
    .leftJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
    .leftJoin(agents, eq(agents.id, agentReleases.agentId))
    .where(and(eq(turns.sessionId, sessionId), counted))
    .orderBy(asc(turns.sequence));
  // One person usually asked for most of the turns: each is read once.
  const kinds = new Map<string, Promise<TurnRequesterKind>>();
  const kindOf = (turn: (typeof rows)[number]) => {
    const key = JSON.stringify([
      turn.requesterKind,
      turn.requesterId,
      turn.requesterAuth,
    ]);
    const kind =
      kinds.get(key) ?? creditedRequesterKindOf(db, turn.workspaceId, turn);
    kinds.set(key, kind);
    return kind;
  };
  return Promise.all(
    rows.map(async (turn) => ({ ...turn, kind: await kindOf(turn) })),
  );
}

/**
 * The turns whose requesters a turn answers to: its own and those it counts
 * with. `prepended` is the cut-off turn whose input it is about to be
 * delivered with, not written on it yet.
 */
export const turnRequestersOf = (
  db: Database,
  turn: { sessionId: string; sequence: number; prepended: number | null },
) =>
  countedTurns(
    db,
    turn.sessionId,
    (own) =>
      sql`${own}.sequence IN (${turn.sequence}, ${turn.prepended ?? turn.sequence})`,
  );
