import {
  ROOTED_REQUESTER_METHODS,
  requesterAuthSchema,
  type SlackUserKind,
} from "@werft-ai/contracts";
import {
  type AttemptRequesters,
  type TextAuthor,
  textAuthorsOf,
  UNKNOWN_AUTHOR,
  UNRECORDED_AUTHOR,
} from "@werft-ai/platform";
import { and, asc, eq, type SQL, sql } from "drizzle-orm";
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
import type { PersonKind } from "../schema-shared.ts";
import { rowsOf } from "../statement-rows.ts";
import { beforePostAuthors } from "./post-authors-since.ts";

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
export async function creditedRequesterKindOf(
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

/** One whose words the turns take in, and how those reached them. */
type Voice<Turn extends AskedTurn> =
  | { by: "asker"; turn: Turn }
  // `turnId`: the turn, when an older release kept no author of its post.
  | { by: "writer"; author: TextAuthor; turnId: number | null }
  | {
      by: "answerer";
      userId: string | null;
      kind: PersonKind | null;
      question: boolean;
    };

/**
 * Everyone whose words the turns take in: who asked for each, and of a
 * session's turn (`id`) also who wrote what it was given beside its own input
 * and who answered what it asked. What a turn's tools are lent
 * (`anyOutside`) and how the agent's memory reaches it (`askedInsideAgent`)
 * are both judged on this list, and on nobody else.
 */
async function voicesOf<Turn extends AskedTurn & { id?: number }>(
  db: Database,
  asked: readonly Turn[],
): Promise<Voice<Turn>[]> {
  const askers = asked.map((turn) => ({ by: "asker" as const, turn }));
  const ids = asked.flatMap((turn) => turn.id ?? []);
  if (ids.length === 0) return askers;
  const written = rowsOf<{ author: unknown; turn_id: string | null }>(
    await db.execute(sql`
      SELECT DISTINCT author,
        CASE WHEN author->>'standing' = 'unrecorded' THEN t.id END AS turn_id
      FROM turns t CROSS JOIN LATERAL jsonb_array_elements(COALESCE(
        t.text_authors,
        CASE WHEN ${beforePostAuthors(sql`t.created_at`)}
          THEN ${JSON.stringify([UNRECORDED_AUTHOR])}::jsonb
          ELSE ${JSON.stringify([UNKNOWN_AUTHOR])}::jsonb END)) author
      WHERE t.id = ANY(${sql.param(ids)}::bigint[])`),
  );
  const answered = rowsOf<{
    user_id: string | null;
    kind: PersonKind | null;
    question: boolean;
  }>(
    await db.execute(sql`
      SELECT DISTINCT p.answered_by->>'actor_user_id' AS user_id,
        p.answered_by_kind AS kind, p.kind = 'question' AS question
      FROM turns t
      JOIN pending_requests p ON p.session_id = t.session_id
        AND p.turn_id = t.id AND p.answered_at IS NOT NULL
      WHERE t.id = ANY(${sql.param(ids)}::bigint[])`),
  );
  return [
    ...askers,
    ...written.flatMap(({ author, turn_id }) =>
      textAuthorsOf([author]).map((one) => ({
        by: "writer" as const,
        author: one,
        turnId: turn_id === null ? null : Number(turn_id),
      })),
    ),
    ...answered.map(({ user_id, kind, question }) => ({
      by: "answerer" as const,
      userId: user_id,
      kind,
      question,
    })),
  ];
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

/** `team`: a Slack person's, null when it is not known. */
type Who = { kind: string | null; id: string | null; team: string | null };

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
          SELECT DISTINCT i.requester_kind AS kind, i.requester_id AS id,
            CASE i.requester_kind WHEN 'slack_user' THEN i.slack_team_id END
              AS team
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

/**
 * Whether everyone whose words the turns take in (`voicesOf`) is known to be
 * inside the agent now (`insideAgent`). A key and a routine are their maker's.
 * A turn of the agent's own is the one's it counts with (`turnRequestersOf`),
 * and what the agent wrote is nobody's. A Slack person counts only as the
 * member they were when the turn took their post; a bot, or one nobody knows,
 * is never inside. Of a turn an older release gave posts to, their writers
 * are looked for among the inputs of the session's own turns. False when
 * nobody is known to have asked.
 */
export async function askedInsideAgent(
  db: Database,
  agent: { workspaceId: string; agentId: string },
  asked: readonly (AskedTurn & { id?: number })[],
): Promise<boolean> {
  const named: Who[] = [];
  const unrecorded: number[] = [];
  for (const voice of await voicesOf(db, asked)) {
    if (voice.by === "asker") {
      const { requesterKind, requesterAuth } = voice.turn;
      if (
        requesterKind !== "agent" ||
        ROOTED_REQUESTER_METHODS.has(
          (requesterAuth as { method?: unknown } | null)?.method,
        )
      ) {
        named.push({ ...askerOf(voice.turn), team: null });
      }
    } else if (voice.by === "answerer") {
      named.push({ kind: "user", id: voice.userId, team: null });
    } else if (voice.turnId !== null) {
      unrecorded.push(voice.turnId);
    } else if (voice.author.kind === "user") {
      named.push({ kind: "user", id: voice.author.id, team: null });
    } else if (voice.author.kind !== "agent") {
      const { author } = voice;
      if (author.kind !== "slack_user" || author.standing !== "member") {
        return false;
      }
      named.push({ kind: "slack_user", id: author.id, team: author.team_id });
    }
  }
  const who = eachOnce([
    ...named,
    ...(await authorsOf(db, agent.workspaceId, await postsOf(db, unrecorded))),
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
          SELECT who.kind, who.id, who.team, CASE WHEN who.id ~* ${UUID.source}
            THEN who.id::uuid END AS uuid
          FROM unnest(${sql.param(who.map(({ kind }) => kind))}::text[],
            ${sql.param(who.map(({ id }) => id))}::text[],
            ${sql.param(who.map(({ team }) => team))}::text[])
            AS who (kind, id, team)
        ) named
        LEFT JOIN linked_accounts la ON named.kind = 'slack_user'
          AND la.workspace_id = ${agent.workspaceId}::uuid
          AND la.provider = 'slack' AND la.status <> 'revoked'
          AND la.external_user_id = named.id
          AND (named.team IS NULL OR la.external_tenant = named.team)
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
 * The turns of the session `named` picks out, as rows of `own`, and the turns
 * whose input they carry. Three of them count a turn before: the agent's own
 * counts the last input before it that was not the agent's (`causeOfTurn`), one
 * that goes on from another (`carried_from`) counts that turn with all it was
 * delivered with, and one delivered with a cut-off turn's input first
 * (`cutOffInput`) counts that turn, whose own input it was given and not what
 * was put before it. With `again`, one that takes a cut-off turn up again, by
 * a person's word or by itself, counts that turn too with all it was
 * delivered with.
 */
function countedSequences(sessionId: string, named: SQL, again: boolean): SQL {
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
        SELECT t.prepended_turn AS sequence,
          t.prepend_skip_reason IS NOT NULL AS delivered
        WHERE counted.delivered
          AND t.prepended_turn < t.sequence
          AND (t.prepend_skip_reason IS NULL OR (${again}
            AND t.prepend_skip_reason IN ('continuation', 'retry')))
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
          false,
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

/** The turns `countedSequences` picks out by `named`, with who asked for each. */
async function countedTurns(db: Database, sessionId: string, named: SQL) {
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
    .where(
      and(
        eq(turns.sessionId, sessionId),
        countedSequences(sessionId, named, true),
      ),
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

/**
 * Whether anyone whose words the counted turns take in (`voicesOf`) is outside.
 * A Slack writer is what Slack said when the turn took their post, a web
 * writer what their asking the same would make them, and the agent nobody. A
 * post an older release gave the turn counts nobody, as that release did.
 */
async function anyOutside(
  db: Database,
  counted: Awaited<ReturnType<typeof countedTurns>>,
): Promise<boolean> {
  const workspaceId = counted[0]?.workspaceId ?? null;
  // Whoever is known by what was kept goes first: the rest are read for.
  const read: (() => Promise<boolean>)[] = [];
  for (const voice of await voicesOf(db, counted)) {
    if (voice.by === "asker") {
      if (outside(voice.turn.kind)) return true;
    } else if (voice.by === "answerer") {
      // An approval is no input to the turn.
      if (!voice.question) continue;
      if (voice.kind === null) {
        read.push(
          async () =>
            (await userKindNow(db, workspaceId, voice.userId)) !== "member",
        );
      } else if (voice.kind !== "member") return true;
    } else if (voice.author.kind === "user") {
      const asked = {
        requesterKind: "user",
        requesterId: voice.author.id,
        requesterAuth: null,
      };
      read.push(async () =>
        outside(await creditedRequesterKindOf(db, workspaceId, asked)),
      );
    } else if (voice.author.kind !== "agent") {
      const { standing } = voice.author;
      if (standing !== "member" && standing !== "unrecorded") return true;
    }
  }
  for (const isOutside of read) if (await isOutside()) return true;
  return false;
}
