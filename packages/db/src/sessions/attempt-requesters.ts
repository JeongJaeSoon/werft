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

/** The posts the turns came from, each once a session. */
async function postsOf(db: Database, ids: readonly number[]) {
  if (ids.length === 0) return [];
  const rows = rowsOf<{ session: string; direct: Record<string, unknown>[] }>(
    await db.execute(sql`
      SELECT t.session_id AS session, t.sources->'direct' AS direct FROM turns t
      WHERE t.id = ANY(${sql.param(ids)}::bigint[])
        AND t.sources->'direct' IS NOT NULL`),
  );
  const text = (value: unknown) => (typeof value === "string" ? value : null);
  const posts = rows.flatMap(({ session, direct }) =>
    direct.map((post) => ({
      session,
      team: text(post.team_id),
      channel: text(post.channel_id),
      ts: text(post.ts),
    })),
  );
  return eachOnce(posts);
}

const eachOnce = <T>(rows: readonly T[]): T[] => [
  ...new Map(rows.map((row) => [JSON.stringify(row), row])).values(),
];

type Who = { kind: string | null; id: string | null };

/**
 * How many posts or people one statement is asked of. PostgreSQL compiles a
 * statement it guesses costly, which takes it about a second each time; it
 * counts an array given to it, and judging a person is guessed at some 200.
 */
const AT_ONCE = 200;

function* inParts<T>(rows: readonly T[]) {
  for (let at = 0; at < rows.length; at += AT_ONCE) {
    yield rows.slice(at, at + AT_ONCE);
  }
}

/** Who wrote each of the posts; a null `kind` for one nobody knows. */
async function authorsOf(
  db: Database,
  workspaceId: string,
  posts: Awaited<ReturnType<typeof postsOf>>,
): Promise<Who[]> {
  const authors: Who[] = [];
  for (const some of inParts(posts)) {
    authors.push(
      ...rowsOf<Who>(
        await db.execute(sql`
          SELECT DISTINCT i.requester_kind AS kind, i.requester_id AS id
          FROM unnest(${sql.param(some.map((post) => post.session))}::uuid[],
            ${sql.param(some.map((post) => post.team))}::text[],
            ${sql.param(some.map((post) => post.channel))}::text[],
            ${sql.param(some.map((post) => post.ts))}::text[])
            AS post (session_id, team_id, channel_id, ts)
          LEFT JOIN (conversation_inputs i JOIN turns own ON own.id = i.turn_id)
            ON i.workspace_id = ${workspaceId}::uuid
            AND i.slack_team_id = post.team_id
            AND i.slack_channel_id = post.channel_id
            AND i.slack_ts = post.ts
            AND own.session_id = post.session_id`),
      ),
    );
  }
  return authors;
}

/** Who answered what the turns asked. */
async function answerersOf(
  db: Database,
  ids: readonly number[],
): Promise<Who[]> {
  if (ids.length === 0) return [];
  return rowsOf<Who>(
    await db.execute(sql`
      SELECT DISTINCT 'user' AS kind, p.answered_by->>'actor_user_id' AS id
      FROM turns t
      JOIN pending_requests p ON p.session_id = t.session_id
        AND p.turn_id = t.id AND p.answer_sequence IS NOT NULL
      WHERE t.id = ANY(${sql.param(ids)}::bigint[])`),
  );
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
  const ids = asked.flatMap((turn) => turn.id ?? []);
  const who = eachOnce<Who>([
    ...askers,
    ...(await authorsOf(db, agent.workspaceId, await postsOf(db, ids))),
    ...(await answerersOf(db, ids)),
  ]);
  if (who.length === 0) return false;
  if (who.some(({ kind, id }) => kind === null || id === null)) return false;
  for (const some of inParts(who)) {
    if (!(await allInsideAgent(db, agent, some))) return false;
  }
  return true;
}

/**
 * Whether each is somebody inside the agent. Whose account an id is and where
 * they stand are read in one statement, so of one moment.
 */
async function allInsideAgent(
  db: Database,
  agent: { workspaceId: string; agentId: string },
  who: readonly Who[],
): Promise<boolean> {
  const [row] = rowsOf<{ inside: boolean | null }>(
    await db.execute(sql`
      WITH person AS MATERIALIZED (
        SELECT DISTINCT CASE named.kind
          WHEN 'slack_user' THEN la.user_id
          WHEN 'user' THEN named.uuid
          WHEN 'api_key' THEN k.created_by_user_id
          WHEN 'routine' THEN r.created_by_user_id
          END AS id
        FROM (
          SELECT who.kind, who.id, CASE WHEN who.id ~* ${UUID.source}
            THEN who.id::uuid END AS uuid
          FROM unnest(${sql.param(who.map(({ kind }) => kind))}::text[],
            ${sql.param(who.map(({ id }) => id))}::text[]) AS who (kind, id)
        ) named
        LEFT JOIN linked_accounts la ON named.kind = 'slack_user'
          AND la.workspace_id = ${agent.workspaceId}::uuid
          AND la.provider = 'slack' AND la.status <> 'revoked'
          AND la.external_user_id = named.id
        LEFT JOIN api_keys k ON named.kind = 'api_key' AND k.id = named.uuid
        LEFT JOIN routines r ON named.kind = 'routine' AND r.id = named.uuid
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
