import {
  type PushRoot,
  ROOTED_REQUESTER_METHODS,
  requesterAuthSchema,
  type SlackUserKind,
} from "@werft-ai/contracts";
import type { AttemptRequesters } from "@werft-ai/platform";
import { and, asc, eq, isNotNull, lt, type SQL, sql } from "drizzle-orm";
import {
  createPostgresSlackGuestSetting,
  heldRequesterKind,
  insideAgent,
  personalKeyOwner,
  storedRequester,
  unkeptRoutineTurnKind,
  userKindNow,
} from "../access-control/index.ts";
import { UUID } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import { agentReleases, agents, sessions, turns } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";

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
    return rootSlackKindOf(parsed.data.root);
  }
  return parsed.data.method === "slack_link" || parsed.data.method === "routine"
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

/**
 * Whose request a turn is: its own requester, or its `root`'s. A push asked
 * for in a turn a wait woke has that turn as its root, so roots are followed
 * to the last.
 */
function askerOf(turn: AskedTurn): Asker {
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
  return (
    requesterSlackKindOf(turn.requesterAuth) ??
    (await unlinkedKindOf(db, workspaceId, askerOf(turn)))
  );
}

/**
 * The kind of one whose turn kept none: by their linked accounts, or for a
 * routine by its maker.
 */
async function unlinkedKindOf(
  db: Database,
  workspaceId: string | null,
  asker: Asker,
): Promise<TurnRequesterKind> {
  if (workspaceId === null) return null;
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
 * turnRequesterKindOf for what the turn's calls may carry: the one place that
 * says it, and every credential path follows.
 */
export async function creditedRequesterKindOf(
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

/** What is kept of who answered a turn's questions, `answersOf` joined. */
const answerersOfTurn = {
  answeredOutside: sql<boolean>`COALESCE(answered.outside, false)`,
  // Answered on an image that kept no kind: the answerers' user ids.
  answeredUnkept: sql<(string | null)[]>`COALESCE(answered.unkept, '[]')`,
};

/** The session's answers by turn, read once and not once a turn. */
const answersOf = (sessionId: string) =>
  sql`(SELECT turn_id,
      bool_or(answered_by_kind <> 'member') AS outside,
      jsonb_agg(DISTINCT answered_by->>'actor_user_id')
        FILTER (WHERE answered_by_kind IS NULL) AS unkept
    FROM pending_requests
    WHERE session_id = ${sessionId}
      AND kind = 'question'
      AND answered_at IS NOT NULL
    GROUP BY turn_id) answered`;

/**
 * Whether such a person asked for a turn the session ran before `sequence`, or
 * answered a question of one.
 */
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
      ...answerersOfTurn,
      workspaceId: sessionWorkspaceId,
    })
    .from(turns)
    .innerJoin(sessions, eq(sessions.id, turns.sessionId))
    .leftJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
    .leftJoin(agents, eq(agents.id, agentReleases.agentId))
    .leftJoin(answersOf(sessionId), sql`answered.turn_id = ${turns.id}`)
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
    if (outside(kind) || turn.answeredOutside) return true;
    if (kind !== null) continue;
    const asker = askerOf(turn);
    others.set(asker.id, { ...asker, workspaceId: turn.workspaceId });
  }
  for (const { workspaceId, ...asker } of others.values()) {
    const kind = await creditedUnlinkedKindOf(db, workspaceId, asker);
    if (outside(kind)) return true;
  }
  return anyOutsideNow(db, asked);
}

/**
 * Whether the agent may not carry on by itself for `root`: they, or anyone
 * who asked for a turn the session has run or answered in one, are not known to
 * be a member. A person has to write first.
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
    attemptRequesters: await requestersOf(db, own, counted),
  };
}

type CountedTurn = Awaited<ReturnType<typeof countedTurns>>[number];

/** Who asked for `own`, an attempt's turns in order, and what they carry. */
async function requestersOf(
  db: Database,
  own: readonly CountedTurn[],
  counted: readonly CountedTurn[],
): Promise<AttemptRequesters> {
  const latest = own.at(-1);
  if (latest === undefined) return "none";
  if (await anyOutside(db, counted)) return "outside";
  return wentOnByItself(latest, own) &&
    (await outsiderAskedBefore(db, latest.sessionId, latest.sequence))
    ? "session_outside"
    : "inside";
}

/**
 * Whether a turn, run or not yet, would be lent no credential for who asked on
 * an attempt of its own, which one that goes on by itself is for the session's
 * earlier turns too:`attemptRequestersOf`'s "outside", said of it alone.
 */
export async function turnAskedFromOutside(
  db: Database,
  turn: { id: number; sessionId: string },
): Promise<boolean> {
  const counted = await countedTurns(
    db,
    turn.sessionId,
    sql`own.id = ${turn.id}`,
  );
  const own = counted.filter(({ id }) => id === turn.id);
  return (await requestersOf(db, own, counted)) !== "inside";
}

/**
 * The turns `countedSequences` picks out by `named`, with who asked for each
 * and what was kept of those who answered its questions.
 */
async function countedTurns(db: Database, sessionId: string, named: SQL) {
  const rows = await db
    .select({
      id: turns.id,
      sequence: turns.sequence,
      sessionId: turns.sessionId,
      status: turns.status,
      attemptId: turns.attemptId,
      requesterKind: turns.requesterKind,
      requesterId: turns.requesterId,
      requesterAuth: turns.requesterAuth,
      sentByPerson: turns.sentByPerson,
      fromPersonMessage: turns.fromPersonMessage,
      ...answerersOfTurn,
      workspaceId: sessionWorkspaceId,
    })
    .from(turns)
    .innerJoin(sessions, eq(sessions.id, turns.sessionId))
    .leftJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
    .leftJoin(agents, eq(agents.id, agentReleases.agentId))
    .leftJoin(answersOf(sessionId), sql`answered.turn_id = ${turns.id}`)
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
    sql`own.sequence IN (${turn.sequence}, ${turn.prepended ?? turn.sequence})`,
  );

/** Whether anyone who asked for a counted turn, or answered in one, is outside. */
const anyOutside = async (
  db: Database,
  counted: readonly CountedTurn[],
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
