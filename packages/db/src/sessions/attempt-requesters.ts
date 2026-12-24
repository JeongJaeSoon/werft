import {
  ROOTED_REQUESTER_METHODS,
  requesterAuthSchema,
  type SlackUserKind,
} from "@werft-ai/contracts";
import type { AttemptRequesters } from "@werft-ai/platform";
import { and, asc, eq, type SQL, sql } from "drizzle-orm";
import {
  createPostgresSlackGuestSetting,
  heldRequesterKind,
  personalKeyOwner,
  storedRequester,
  unkeptRoutineTurnKind,
  userKindNow,
} from "../access-control/index.ts";
import { UUID } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import { agentReleases, agents, sessions, turns } from "../schema.ts";

type TurnRequesterKind = SlackUserKind | "unknown" | null;

/**
 * Who a turn's Slack requester is to the workspace: its own credential's,
 * or for a push decision or a turn a wait woke the requester of the turn it
 * follows: a guest's wait wakes a guest's turn. A routine's run is asked for
 * by whoever wrote its instructions. Null when the requester is no Slack
 * person, and for a routine's turn from before that was kept; `unknown` when
 * the turn did not keep it, and for a push decision that names no turn's
 * requester to follow.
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

/**
 * Whose request a turn is: its own requester, or its `root`'s. A push asked
 * for in a turn a wait woke has that turn as its root, so roots are followed
 * to the last.
 */
function askerOf(turn: AskedTurn): { kind: string | null; id: string | null } {
  const { data } = requesterAuthSchema.safeParse(turn.requesterAuth);
  const root =
    data?.method === "push_decision" || data?.method === "wait"
      ? data.root
      : undefined;
  return root === undefined
    ? { kind: turn.requesterKind, id: turn.requesterId }
    : askerOf({
        requesterKind: root.requester_kind,
        requesterId: root.requester_id,
        requesterAuth: root.requester_auth ?? null,
      });
}

/**
 * The kind of person who asked for a turn, for whether it may run: a turn
 * asked in Slack kept it, and a routine's run whose word it was; of one asked
 * in the console or with a personal key the person's linked accounts say it.
 * Null for whoever the guest setting does not hold, the workspace's keys, and
 * the agent.
 */
export async function turnRequesterKindOf(
  db: Database,
  workspaceId: string | null,
  turn: AskedTurn,
): Promise<TurnRequesterKind> {
  const kept = requesterSlackKindOf(turn.requesterAuth);
  if (kept !== null || workspaceId === null) return kept;
  const asker = askerOf(turn);
  if (asker.kind === "routine") {
    return unkeptRoutineTurnKind(db, workspaceId, asker.id);
  }
  const held = await heldRequesterKind(db, workspaceId, asker);
  return held === "unconfirmed" || held === "unreadable" ? "unknown" : held;
}

/**
 * The routine whose run a turn is or goes on from, when that run was given
 * the word of one not known to be a member; null for any other turn. Read from
 * the turn, not the routine: saving it anew changes no earlier run.
 */
async function outsideRoutineOf(
  db: Database,
  workspaceId: string,
  turn: AskedTurn,
): Promise<{ id: string | null; by: "guest" | "unconfirmed" } | null> {
  const asker = askerOf(turn);
  if (asker.kind !== "routine") return null;
  const kind = await turnRequesterKindOf(db, workspaceId, turn);
  if (kind === "member") return null;
  return { id: asker.id, by: kind === "guest" ? "guest" : "unconfirmed" };
}

/** The same of a stored turn, by its row's id. */
export async function outsideRoutineOfTurn(
  db: Database,
  workspaceId: string,
  turnRowId: number,
): ReturnType<typeof outsideRoutineOf> {
  const [turn] = await db
    .select({
      requesterKind: turns.requesterKind,
      requesterId: turns.requesterId,
      requesterAuth: turns.requesterAuth,
    })
    .from(turns)
    .where(eq(turns.id, turnRowId));
  return turn === undefined ? null : outsideRoutineOf(db, workspaceId, turn);
}

/** Whether the guest setting keeps such a run from running now. */
export async function routineTurnClosed(
  db: Database,
  workspaceId: string,
  turn: AskedTurn,
): Promise<boolean> {
  return (
    (await outsideRoutineOf(db, workspaceId, turn)) !== null &&
    !(await createPostgresSlackGuestSetting(db).enabled(workspaceId))
  );
}

/**
 * The same as `turnRequesterKindOf`, for what a turn's calls may carry: the
 * one place that says it, and every credential path follows. An admin whose linked account is another
 * organization's may use an agent, and is lent none of the workspace's
 * credentials.
 */
async function creditedRequesterKindOf(
  db: Database,
  workspaceId: string | null,
  turn: AskedTurn,
): Promise<TurnRequesterKind> {
  const asked = requesterSlackKindOf(turn.requesterAuth);
  if (asked !== null || workspaceId === null) return asked;
  const stored = await storedRequester(db, workspaceId, askerOf(turn));
  return stored?.kind === "external"
    ? "external"
    : turnRequesterKindOf(db, workspaceId, turn);
}

const outside = (kind: TurnRequesterKind) =>
  kind === "guest" || kind === "external" || kind === "unknown";

const ROOTED = sql.join(
  [...ROOTED_REQUESTER_METHODS].map((method) => sql`${method}`),
  sql`, `,
);

/**
 * The turns of the session `named` picks out, as rows of `own`, and the turns
 * whose input they carry. Three of them count a turn before: the agent's own
 * counts the last input before it that was not the agent's (`causeOfTurn`), one
 * that goes on from another (`carried_from`) counts that turn with all it was
 * delivered with, and one delivered with a cut-off turn's input first
 * (`cutOffInput`) counts that turn, whose own input it was given and not what
 * was put before it.
 */
function countedSequences(sessionId: string, named: SQL): SQL {
  // `delivered`: the turn counts with what it was delivered with, not for its
  // own input alone. Each step goes to a lower sequence, so it ends.
  return sql`${turns.sequence} IN (
    WITH RECURSIVE counted (sequence, delivered) AS (
      SELECT own.sequence, true FROM turns own
      WHERE own.session_id = ${sessionId} AND ${named}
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
}

/**
 * Whether the turn a request was asked in, with the turns whose input it
 * carries, is this one person's work: each asked for by them, and no question
 * of it answered by anyone else. False when any of that cannot be told.
 */
export async function requestAskedOnlyBy(
  db: Database,
  ownerId: string,
  sessionId: string,
  requestId: string,
  userId: string,
): Promise<boolean> {
  if (!UUID.test(sessionId) || !UUID.test(userId)) return false;
  const person = userId.toLowerCase();
  const rows = await db
    .select({
      requesterKind: turns.requesterKind,
      requesterId: turns.requesterId,
      requesterAuth: turns.requesterAuth,
      answeredByOther: sql<boolean>`EXISTS (
        SELECT 1 FROM pending_requests answered
        WHERE answered.session_id = ${turns.sessionId}
          AND answered.turn_id = ${turns.id}
          AND answered.kind = 'question'
          AND answered.answered_at IS NOT NULL
          AND lower(answered.answered_by->>'actor_user_id')
            IS DISTINCT FROM ${person})`,
    })
    .from(turns)
    .innerJoin(sessions, eq(sessions.id, turns.sessionId))
    .where(
      and(
        eq(sessions.ownerId, ownerId),
        eq(sessions.id, sessionId.toLowerCase()),
        countedSequences(
          sessionId.toLowerCase(),
          sql`own.id = (SELECT request.turn_id FROM pending_requests request
            WHERE request.session_id = own.session_id
              AND request.request_id = ${requestId})`,
        ),
      ),
    );
  let theirs = false;
  for (const turn of rows) {
    if (turn.answeredByOther) return false;
    const asker = askerOf(turn);
    // The agent's own turn goes on from one before it, counted by itself.
    if (asker.kind === "agent") continue;
    const by =
      asker.kind === "api_key"
        ? await personalKeyOwner(db, asker.id)
        : asker.kind === "user"
          ? asker.id
          : null;
    if (by?.toLowerCase() !== person) return false;
    theirs = true;
  }
  return theirs;
}

/**
 * Who asked for the turns an attempt has run, the turns read in one statement:
 * the running one's requester, and all of them together. What a turn started
 * may outlive it, so a call is judged on every turn of its attempt, with the
 * turns whose input they carry (`countedSequences`), of an earlier attempt too.
 * Whoever answered a counted turn's question is counted with its requester: the
 * answer is input to it, or to the turn that goes on from it.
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
    sql`own.attempt_id = ${input.attemptId}`,
  );
  const own = counted.filter((turn) => turn.attemptId === input.attemptId);
  const running = own.find((turn) => turn.status === "running");
  return {
    turnId: running === undefined ? null : String(running.sequence),
    requesterSlackKind: running?.kind ?? null,
    attemptRequesters:
      own.length === 0
        ? "none"
        : (await anyOutside(db, counted))
          ? "outside"
          : "inside",
  };
}

/**
 * Whether a turn, run or not yet, has the input of someone whose attempt is
 * lent no credential: `attemptRequestersOf`'s "outside", said of it alone.
 */
export async function turnAskedFromOutside(
  db: Database,
  turn: { id: number; sessionId: string },
): Promise<boolean> {
  return anyOutside(
    db,
    await countedTurns(db, turn.sessionId, sql`own.id = ${turn.id}`),
  );
}

/**
 * The turns `countedSequences` picks out by `named`, with who asked for each
 * and what was kept of those who answered its questions.
 */
async function countedTurns(db: Database, sessionId: string, named: SQL) {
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
    .where(
      and(eq(turns.sessionId, sessionId), countedSequences(sessionId, named)),
    )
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

/** Whether anyone who asked for a counted turn, or answered in one, is outside. */
const anyOutside = async (
  db: Database,
  counted: Awaited<ReturnType<typeof countedTurns>>,
): Promise<boolean> =>
  counted.some((turn) => outside(turn.kind) || turn.answeredOutside) ||
  (await anyOutsideNow(db, counted));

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
