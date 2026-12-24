import {
  type PushRoot,
  ROOTED_REQUESTER_METHODS,
  requesterAuthSchema,
  type SlackUserKind,
} from "@werft-ai/contracts";
import type { AttemptRequesters } from "@werft-ai/platform";
import { and, asc, eq, isNotNull, lt, sql } from "drizzle-orm";
import { heldRequesterKind, storedRequester } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { agentReleases, agents, sessions, turns } from "../schema.ts";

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
    return rootSlackKindOf(parsed.data.root);
  }
  return parsed.data.method === "slack_link"
    ? (parsed.data.slack_user_kind ?? "unknown")
    : null;
}

function rootSlackKindOf(root: PushRoot | undefined): TurnRequesterKind {
  if (root?.requester_auth != null) {
    return requesterSlackKindOf(root.requester_auth);
  }
  return root?.requester_kind === "routine" ? null : "unknown";
}

type AskedTurn = Pick<
  typeof turns.$inferSelect,
  "requesterKind" | "requesterId" | "requesterAuth"
>;

type Asker = { kind: string | null; id: string | null };

/** Whose request a turn is: its own requester, or its `root`'s. */
function askerOf(turn: AskedTurn): Asker {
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
  return (
    requesterSlackKindOf(turn.requesterAuth) ??
    (await unlinkedKindOf(db, workspaceId, askerOf(turn)))
  );
}

/** The kind of one who did not ask in Slack, by their linked accounts. */
async function unlinkedKindOf(
  db: Database,
  workspaceId: string | null,
  asker: Asker,
): Promise<TurnRequesterKind> {
  if (workspaceId === null) return null;
  const held = await heldRequesterKind(db, workspaceId, asker);
  return held === "unconfirmed" || held === "unreadable" ? "unknown" : held;
}

/**
 * turnRequesterKindOf for what the turn's calls may carry: the one place that
 * says it, and every credential path follows.
 */
async function creditedRequesterKindOf(
  db: Database,
  workspaceId: string | null,
  turn: AskedTurn,
): Promise<TurnRequesterKind> {
  return (
    requesterSlackKindOf(turn.requesterAuth) ??
    (await creditedUnlinkedKindOf(db, workspaceId, askerOf(turn)))
  );
}

/**
 * unlinkedKindOf for the same. An admin whose linked account is another
 * organization's may use an agent, and is lent none of the workspace's
 * credentials.
 */
async function creditedUnlinkedKindOf(
  db: Database,
  workspaceId: string | null,
  asker: Asker,
): Promise<TurnRequesterKind> {
  if (workspaceId === null) return null;
  const stored = await storedRequester(db, workspaceId, asker);
  return stored?.kind === "external"
    ? "external"
    : unlinkedKindOf(db, workspaceId, asker);
}

const outside = (kind: TurnRequesterKind) =>
  kind === "guest" || kind === "external" || kind === "unknown";

type RanTurn = Pick<
  typeof turns.$inferSelect,
  | "sequence"
  | "sessionId"
  | "requesterKind"
  | "requesterAuth"
  | "sentByPerson"
  | "fromPersonMessage"
>;

/**
 * Whether a turn runs with nobody there who chose to go on: the agent's own,
 * or one that carries another on whoever asked for that one. A person's answer
 * to what the other waited for is such a choice, and is stored as theirs. So
 * is what a person wrote and this attempt began, `own` being its turns: what
 * goes on from it here is that same request still running. The turn just
 * before being of this attempt is not enough: it may have come here by itself.
 */
function wentOnByItself(turn: RanTurn, own: readonly RanTurn[]): boolean {
  for (let at = turn; ; ) {
    if (at.requesterKind === "agent") return true;
    if (at.sentByPerson) return false;
    const from = (
      at.requesterAuth as {
        carried_from?: { turn?: unknown; session_id?: unknown } | null;
      } | null
    )?.carried_from;
    if (from == null) return at !== turn && !at.fromPersonMessage;
    const { sequence, sessionId } = at;
    const here = String(from.session_id ?? sessionId).toLowerCase();
    const source = own.find(
      (earlier) =>
        here === sessionId &&
        earlier.sequence < sequence &&
        String(earlier.sequence) === from.turn,
    );
    if (source === undefined) return true;
    at = source;
  }
}

const ROOTED = sql.join(
  [...ROOTED_REQUESTER_METHODS].map((method) => sql`${method}`),
  sql`, `,
);

// An old session names no workspace: its agent's is where its tools are.
const sessionWorkspaceId = sql<
  string | null
>`coalesce(${agents.workspaceId}, ${sessions.workspaceId})`;

/** Whether such a person asked for a turn the session ran before `sequence`. */
async function outsiderAskedBefore(
  db: Database,
  sessionId: string,
  sequence: number | null,
): Promise<boolean> {
  const asked = await db
    .selectDistinct({
      requesterKind: turns.requesterKind,
      requesterId: turns.requesterId,
      requesterAuth: turns.requesterAuth,
      workspaceId: sessionWorkspaceId,
    })
    .from(turns)
    .innerJoin(sessions, eq(sessions.id, turns.sessionId))
    .leftJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
    .leftJoin(agents, eq(agents.id, agentReleases.agentId))
    .where(
      and(
        eq(turns.sessionId, sessionId),
        isNotNull(turns.attemptId),
        sequence === null ? undefined : lt(turns.sequence, sequence),
      ),
    );
  // Those who did not ask in Slack are looked up, each once.
  const others = new Map<
    string | null,
    Asker & { workspaceId: string | null }
  >();
  for (const turn of asked) {
    const kind = requesterSlackKindOf(turn.requesterAuth);
    if (outside(kind)) return true;
    if (kind !== null) continue;
    const asker = askerOf(turn);
    others.set(asker.id, { ...asker, workspaceId: turn.workspaceId });
  }
  for (const { workspaceId, ...asker } of others.values()) {
    const kind = await creditedUnlinkedKindOf(db, workspaceId, asker);
    if (outside(kind)) return true;
  }
  return false;
}

/**
 * Whether the agent may not carry on by itself for `root`: they, or anyone
 * who asked for a turn the session has run, are not known to be a member. A
 * person has to write first.
 */
export async function carryingOnNeedsPerson(
  db: Database,
  { sessionId, root }: { sessionId: string; root: PushRoot },
): Promise<boolean> {
  const asked = rootSlackKindOf(root);
  if (outside(asked)) return true;
  if (asked === null) {
    const [session] = await db
      .select({ workspaceId: sessionWorkspaceId })
      .from(sessions)
      .leftJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
      .leftJoin(agents, eq(agents.id, agentReleases.agentId))
      .where(eq(sessions.id, sessionId));
    const asker = { kind: root.requester_kind, id: root.requester_id };
    const workspaceId = session?.workspaceId ?? null;
    const kind = await creditedUnlinkedKindOf(db, workspaceId, asker);
    if (outside(kind)) return true;
  }
  return outsiderAskedBefore(db, sessionId, null);
}

/**
 * Who asked for the turns an attempt has run: the running one's requester,
 * and all of them together. The turns are read in one statement. What a turn
 * started may outlive it, so a call is judged on every turn of its attempt. Three of them
 * count a turn that may be of an earlier attempt too: the agent's own counts
 * the last input before it that was not the agent's (`causeOfTurn`), one
 * that goes on from another (`carried_from`) counts that turn with all it was
 * delivered with, and one delivered with a cut-off turn's input first
 * (`cutOffInput`) counts that turn, whose own input it was given and not what
 * was put before it.
 *
 * While the attempt is on a turn that came to it by itself, or between turns
 * after one, every turn the session ran before it counts as well
 * (`session_outside`). The next person's turn is judged on its attempt alone again.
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
      sessionId: turns.sessionId,
      status: turns.status,
      attemptId: turns.attemptId,
      requesterKind: turns.requesterKind,
      requesterId: turns.requesterId,
      requesterAuth: turns.requesterAuth,
      sentByPerson: turns.sentByPerson,
      fromPersonMessage: turns.fromPersonMessage,
      workspaceId: sessionWorkspaceId,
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
      kinds.get(key) ?? creditedRequesterKindOf(db, turn.workspaceId, turn);
    kinds.set(key, kind);
    return kind;
  };
  const latest = own.at(-1);
  const all = async (): Promise<AttemptRequesters> => {
    if (latest === undefined) return "none";
    if ((await Promise.all(rows.map(kindOf))).some(outside)) return "outside";
    return wentOnByItself(latest, own) &&
      (await outsiderAskedBefore(db, input.sessionId, latest.sequence))
      ? "session_outside"
      : "inside";
  };
  return {
    turnId: running === undefined ? null : String(running.sequence),
    requesterSlackKind: running === undefined ? null : await kindOf(running),
    attemptRequesters: await all(),
  };
}
