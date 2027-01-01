import {
  GITHUB_LINK_TENANT,
  type PushRoot,
  type ReceiptActor,
  ROOTED_REQUESTER_METHODS,
  requesterAuthSchema,
  type SlackUserKind,
  TURN_EMERGENCY_STOPPED_REASON,
} from "@werft-ai/contracts";
import {
  type AttemptRequesters,
  type TextAuthor,
  textAuthorsOf,
  UNKNOWN_AUTHOR,
  UNRECORDED_AUTHOR,
} from "@werft-ai/platform";
import { and, asc, eq, isNotNull, lt, or, type SQL, sql } from "drizzle-orm";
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
import { readEach, rowsOfEach } from "../one-read.ts";
import type { Database } from "../queries.ts";
import { agentReleases, agents, sessions, turns } from "../schema.ts";
import type { PersonKind } from "../schema-shared.ts";
import { rowsOf } from "../statement-rows.ts";
import { nextTurnOf, type QuotedWork } from "./next-turn.ts";
import { beforePostAuthors } from "./post-authors-since.ts";
import { quotedOf } from "./quoted-work.ts";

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
  if (
    parsed.data.method === "push_decision" ||
    parsed.data.method === "wait" ||
    parsed.data.method === "follow_up" ||
    parsed.data.method === "github_mention" ||
    parsed.data.method === "person_routine"
  ) {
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
  const root = data !== undefined && "root" in data ? data.root : undefined;
  return root === undefined
    ? { kind: turn.requesterKind, id: turn.requesterId }
    : askerOf({
        requesterKind: root.requester_kind,
        requesterId: root.requester_id,
        requesterAuth: root.requester_auth ?? null,
      });
}

/** A turn of the agent's own that names no `root` whose request it carries. */
const isAgentsOwn = ({ requesterKind, requesterAuth }: AskedTurn) =>
  requesterKind === "agent" &&
  !ROOTED_REQUESTER_METHODS.has(
    (requesterAuth as { method?: unknown } | null)?.method,
  );

/**
 * Who had a turn that ended unknown run again as this one, or as its `root`:
 * null when that was not kept, undefined when nobody had.
 */
export function recovererOf(
  turn: Pick<AskedTurn, "requesterAuth"> | undefined,
): ReceiptActor | null | undefined {
  const { data } = requesterAuthSchema.safeParse(turn?.requesterAuth);
  if (data?.recovered_by !== undefined) return data.recovered_by;
  return data?.method === "push_decision" ||
    data?.method === "wait" ||
    data?.method === "github_mention"
    ? recovererOf({ requesterAuth: data.root?.requester_auth ?? null })
    : undefined;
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

/** Whether a turn is, or goes on from, a run of a routine a member wrote. */
export async function isMemberRoutineTurn(
  db: Database,
  workspaceId: string | null,
  turn: AskedTurn,
): Promise<boolean> {
  return (
    workspaceId !== null &&
    askerOf(turn).kind === "routine" &&
    (await outsideRoutineOf(db, workspaceId, turn)) === null
  );
}

/** `outsideRoutineOf` of a stored turn, by its row's id. */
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
 * unlinkedKindOf for the same. An owner whose linked account is another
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
 * (`anyOutside`) and how the agent's memory reaches it (`turnVoiceKindOf`)
 * are both judged on this list, and on nobody else. `forMemory` counts with it
 * who called for a turn on GitHub: the person whose account is linked now, or
 * one not known.
 */
async function voicesOf<Turn extends AskedTurn & { id?: number }>(
  db: Database,
  asked: readonly Turn[],
  forMemory = false,
): Promise<Voice<Turn>[]> {
  const askers = asked.map((turn) => ({ by: "asker" as const, turn }));
  const ids = asked.flatMap((turn) => turn.id ?? []);
  if (ids.length === 0) return askers;
  const written: { author: unknown; turn_id: string | null }[] = [];
  for (const some of inParts(ids, TURNS_AT_ONCE)) {
    written.push(
      ...rowsOf<(typeof written)[number]>(
        await db.execute(sql`
          SELECT DISTINCT author,
            CASE WHEN author->>'standing' = 'unrecorded' THEN t.id END AS turn_id
          FROM turns t CROSS JOIN LATERAL jsonb_array_elements(COALESCE(
            t.text_authors,
            CASE WHEN ${beforePostAuthors(sql`t.created_at`)}
              THEN ${JSON.stringify([UNRECORDED_AUTHOR])}::jsonb
              ELSE ${JSON.stringify([UNKNOWN_AUTHOR])}::jsonb END)) author
          WHERE t.id = ANY(${sql.param(some)}::bigint[])
          ${
            forMemory
              ? sql`UNION ${callersOf(sql`SELECT requester_auth FROM turns
                  WHERE id = ANY(${sql.param(some)}::bigint[])`)}`
              : sql``
          }`),
      ),
    );
  }
  if (forMemory) {
    for (const some of inParts(await workBackTo(db, ids), SESSIONS_AT_ONCE)) {
      written.push(
        ...rowsOf<(typeof written)[number]>(
          await db.execute(
            callersOf(sql`SELECT r.requester_auth FROM ${timesOf(some)}
              JOIN turns r ON r.session_id = back.session_id
                AND r.started_at <= back.written_at`),
          ),
        ),
      );
    }
  }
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
    ...eachOnce(written).flatMap(({ author, turn_id }) =>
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

/**
 * What came back of work handed on from `giver`: which session wrote it and
 * when, and when a turn was told of it. That turn is the last one stored
 * before then, in the same transaction (`markTold`).
 */
const backFrom = (giver: SQL) => sql`
  SELECT h.receiver_session_id AS session_id, h.ended_at AS written_at,
    h.end_told_at AS told_at
  FROM agent_handoffs h
  WHERE h.giver_session_id = ${giver} AND h.end_told_at IS NOT NULL
    AND h.receiver_session_id IS NOT NULL
  UNION ALL
  SELECT h.receiver_session_id, m.created_at, m.delivered_at
  FROM agent_handoffs h JOIN handoff_messages m ON m.handoff_id = h.id
  WHERE h.giver_session_id = ${giver} AND m.kind = 'question'
    AND m.delivered_at IS NOT NULL`;

/** A session, and when what came back of its work was last written. */
type WorkBack = { session_id: string; written_at: string };

const SESSIONS_AT_ONCE = 100;

const timesOf = (back: readonly WorkBack[]) => sql`
  unnest(${sql.param(back.map((one) => one.session_id))}::uuid[],
    ${sql.param(back.map((one) => one.written_at))}::timestamptz[])
    AS back (session_id, written_at)`;

/** A time to the microsecond, as text in the same order. */
const exactly = (at: SQL) =>
  sql`to_char(${at} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/**
 * The sessions whose work came back to the turns, and those whose work had
 * come back to these by then. Most sessions handed nothing on, and read the
 * first statement alone. One statement that goes all the way is estimated so
 * high that PostgreSQL compiles it, which takes a second on any data.
 */
async function workBackTo(
  db: Database,
  ids: readonly number[],
): Promise<WorkBack[]> {
  const back: (WorkBack & { giver: string; told_at: string })[] = [];
  for (const some of inParts(ids, TURNS_AT_ONCE)) {
    back.push(
      ...rowsOf<(typeof back)[number]>(
        await db.execute(sql`
          SELECT giver.session_id AS giver, b.session_id,
            ${exactly(sql`b.written_at`)} AS written_at,
            ${exactly(sql`b.told_at`)} AS told_at
          FROM (SELECT DISTINCT session_id FROM turns
            WHERE id = ANY(${sql.param(some)}::bigint[])) giver
          CROSS JOIN LATERAL (${backFrom(sql`giver.session_id`)}) b`),
      ),
    );
  }
  let found: WorkBack[] = [];
  for (const some of inParts(eachOnce(back), SESSIONS_AT_ONCE)) {
    const all = (key: keyof (typeof back)[number]) =>
      sql.param(some.map((one) => one[key]));
    found.push(
      ...rowsOf<WorkBack>(
        await db.execute(sql`
          SELECT b.session_id, b.written_at
          FROM unnest(${all("giver")}::uuid[], ${all("session_id")}::uuid[],
            ${all("written_at")}::text[], ${all("told_at")}::timestamptz[])
            AS b (giver, session_id, written_at, told_at)
          WHERE (SELECT n.id FROM turns n
            WHERE n.session_id = b.giver AND n.created_at <= b.told_at
            ORDER BY n.sequence DESC LIMIT 1) = ANY(${sql.param(ids)}::bigint[])`),
      ),
    );
  }
  // The latest of a session counts all that an earlier one does, so one is
  // taken again only for a later time, of which there are so many: it ends.
  const known = new Map<string, string>();
  while (found.length > 0) {
    const later = found.filter(({ session_id, written_at }) => {
      if (written_at <= (known.get(session_id) ?? "")) return false;
      known.set(session_id, written_at);
      return true;
    });
    found = [];
    for (const some of inParts(later, SESSIONS_AT_ONCE)) {
      found.push(
        ...rowsOf<WorkBack>(
          await db.execute(sql`
            SELECT b.session_id,
              ${exactly(sql`max(b.written_at)`)} AS written_at
            FROM ${timesOf(some)}
            CROSS JOIN LATERAL (${backFrom(sql`back.session_id`)}) b
            WHERE b.told_at <= back.written_at
            GROUP BY b.session_id`),
        ),
      );
    }
  }
  return [...known].map(([session_id, written_at]) => ({
    session_id,
    written_at,
  }));
}

/**
 * Who wrote the comment each turn goes on for, as an author, by the
 * `requester_auth` of the turns.
 */
const callersOf = (turns: SQL) => sql`
  SELECT DISTINCT CASE WHEN l.user_id IS NULL
      THEN ${JSON.stringify([UNKNOWN_AUTHOR])}::jsonb -> 0
      ELSE jsonb_build_object('kind', 'user', 'id', l.user_id) END AS author,
    NULL::bigint AS turn_id
  FROM (${turns}) t
  JOIN github_mentions m
    ON m.id = (t.requester_auth -> 'root' ->> 'mention_id')::uuid
  LEFT JOIN linked_accounts l ON l.workspace_id = m.workspace_id
    AND l.provider = 'github' AND l.external_tenant = ${GITHUB_LINK_TENANT}
    AND l.external_user_id = m.author_id::text AND l.status = 'active'`;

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
/** The same of turns whose writers are read, each guessed at some 15. */
const TURNS_AT_ONCE = 5_000;

function* inParts<T>(rows: readonly T[], size = AT_ONCE) {
  for (let at = 0; at < rows.length; at += size) {
    yield rows.slice(at, at + size);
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
 * nobody is known to have asked. With `routinesAsAgent` a routine's run is
 * asked by the agent, which is inside itself, and not by the routine's maker.
 */
export async function askedInsideAgent(
  db: Database,
  agent: { workspaceId: string; agentId: string },
  asked: readonly (AskedTurn & { id?: number })[],
  { routinesAsAgent = false } = {},
): Promise<boolean> {
  const named: Who[] = [];
  const unrecorded: number[] = [];
  let byRoutine = false;
  for (const voice of await voicesOf(db, asked)) {
    if (
      routinesAsAgent &&
      voice.by === "asker" &&
      askerOf(voice.turn).kind === "routine"
    ) {
      byRoutine = true;
    } else if (voice.by === "asker") {
      if (!isAgentsOwn(voice.turn)) {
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
  if (who.length === 0) return byRoutine;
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

/** Whom `anyOutside` leaves out, or counts too: `carryingOnNeedsPerson`, `voicesOf`. */
type Judging = "unconfirmed_writers" | "for_memory";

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

/** The turns the session ran, before `sequence` when it is given. */
const ranBefore = (db: Database, sessionId: string, sequence: number | null) =>
  askedTurns(
    db,
    sessionId,
    or(
      and(
        isNotNull(turns.attemptId),
        sequence === null ? undefined : lt(turns.sequence, sequence),
      ),
      // One set aside was heard with the turn that took it along.
      sql`${turns.sequence} IN (SELECT along.sequence FROM turns along
        JOIN turns took ON took.session_id = along.session_id
          AND took.sequence = along.taken_along_by
        WHERE along.session_id = ${sessionId}
          AND along.taken_along_by IS NOT NULL
          AND took.attempt_id IS NOT NULL
          ${sequence === null ? sql`` : sql`AND took.sequence < ${sequence}`})`,
    ),
  );

/**
 * Whether anyone whose words a turn the session ran before `sequence` took in
 * is outside (`anyOutside`).
 */
export const outsiderBefore = async (
  db: Database,
  sessionId: string,
  sequence: number | null,
  as?: Judging,
): Promise<boolean> =>
  anyOutside(db, await ranBefore(db, sessionId, sequence), as);

/**
 * Whether the agent may not carry on by itself for `root`: they, or anyone
 * whose words a turn the session has run took in, are not known to be a
 * member. A person has to write first. `but` leaves out the writers Slack
 * may be asked about once more: false with it says only that asking may help.
 */
export async function carryingOnNeedsPerson(
  db: Database,
  { sessionId, root }: { sessionId: string; root: PushRoot },
  but?: "unconfirmed_writers",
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
  return outsiderBefore(db, sessionId, null, but);
}

/**
 * The number of the turn `t` goes on from, null when what it names is not a
 * number as a turn's is written. A number, so that turn is looked up: compared
 * as text, every turn before `t` is read for it.
 */
const CARRIED_FROM = sql`CASE
  WHEN t.requester_auth #>> '{carried_from,turn}' ~ '^(0|[1-9][0-9]{0,17})$'
  THEN (t.requester_auth #>> '{carried_from,turn}')::bigint END`;

/**
 * The turns before turn `t` of its session that it goes on from as its next
 * part: the one a limit cut, or whose request was allowed or answered.
 */
export const goesOnFrom = sql<number[]>`ARRAY(
  SELECT DISTINCT part.turn::int FROM (
    SELECT ${CARRIED_FROM} AS turn
    WHERE lower(COALESCE(t.requester_auth #>> '{carried_from,session_id}',
      t.session_id::text)) = t.session_id::text
    UNION ALL
    SELECT parked.sequence FROM turn_continuations c
    JOIN turns parked ON parked.id = c.parked_turn_id
    WHERE c.turn_id = t.id) part
  WHERE part.turn < t.sequence)`;

/**
 * The turns of the session `named` picks out, as rows of `own`, and the turns
 * whose input they carry. Three of them count a turn before: the agent's own
 * counts the last input before it that was not the agent's (`causeOfTurn`), one
 * that goes on from another (`carried_from`) counts that turn with all it was
 * delivered with, and one delivered with cut-off turns' inputs first
 * (put-first.ts) counts each of those turns, for its own input alone, one that
 * is only told of too. So does one that took along what a rest had set aside
 * (`taken_along_by`), and one told what was asked for in work that was not
 * saved (`quoted_after`, `quoted_through`; `quoted` before it is written). With
 * `again`, one of them that takes a cut-off turn up again, by a person's word or
 * by itself, counts that turn too with all it was delivered with.
 */
function countedSequences(
  // Of an `asked` outside this, never with `quoted`, whose turns are `asked` too.
  sessionId: string | SQL,
  named: SQL,
  again: boolean,
  quoted: QuotedWork | null = null,
): SQL {
  // `delivered`: the turn counts with what it was delivered with, not for its
  // own input alone. `first`: it was cut off and handed over with the turn
  // that counts, so what it had been handed first was too; one whose input was
  // left out is only passed on the way to those. The input of one that took
  // another up again is that other's, which counts wherever it does. Each step
  // goes to a lower sequence, or to a turn that was set aside and took nothing
  // along itself, so it ends.
  return sql`${turns.sequence} IN (
    WITH RECURSIVE counted (sequence, delivered, first, counts) AS (
      SELECT own.sequence, true, false, true FROM turns own
      WHERE own.session_id = ${sessionId} AND ${named}${
        quoted === null
          ? sql``
          : sql`
      UNION
      SELECT asked.sequence, false, false, true FROM turns asked
      WHERE asked.session_id = ${sessionId}
        AND ${quotedOf(sql`${quoted.after}::int`, sql`${quoted.through}::int`)}`
      }
      UNION
      SELECT before.sequence, before.delivered, before.first, before.counts
      FROM counted
      JOIN turns t ON t.session_id = ${sessionId}
        AND t.sequence = counted.sequence
      CROSS JOIN LATERAL (${countedBefore(again)}) before
    )
    SELECT counted.sequence FROM counted WHERE counted.counts)`;
}

/** One step of `countedSequences`: the turns the row `counted` of `t` leads to. */
const countedBefore = (again: boolean): SQL => sql`
  SELECT t.prepended_turn AS sequence,
    counted.delivered AND ${again}
      AND coalesce(t.prepend_skip_reason, '') IN ('continuation', 'retry')
      AS delivered,
    counted.delivered OR counted.first AS first,
    CASE WHEN t.prepend_skip_reason IN ('continuation', 'retry')
      THEN counted.counts AND (NOT counted.delivered OR ${again})
      ELSE coalesce(t.prepend_skip_reason, 'left_trace') = 'left_trace'
      END AS counts
  WHERE (counted.delivered OR counted.first
      OR t.prepend_skip_reason IN ('continuation', 'retry'))
    AND t.prepended_turn < t.sequence
    AND t.prepend_skip_reason
      IS DISTINCT FROM ${TURN_EMERGENCY_STOPPED_REASON}
  UNION ALL
  SELECT along.sequence, false, false, true FROM turns along
  WHERE counted.delivered AND along.session_id = t.session_id
    AND along.taken_along_by = t.sequence
  UNION ALL
  SELECT asked.sequence, false, false, true FROM turns asked
  WHERE counted.delivered AND asked.session_id = t.session_id
    AND asked.sequence < t.sequence
    AND ${quotedOf(sql`t.quoted_after`, sql`t.quoted_through`)}
  UNION ALL
  SELECT source.sequence, true, false, true FROM turns source
  WHERE counted.counts AND source.session_id = t.session_id
    AND source.sequence < t.sequence
    AND source.sequence = ${CARRIED_FROM}
    AND lower(COALESCE(
      t.requester_auth #>> '{carried_from,session_id}',
      t.session_id::text)) = t.session_id::text
  UNION ALL
  SELECT (
    SELECT asked.sequence FROM turns asked
    WHERE asked.session_id = t.session_id
      AND asked.sequence < t.sequence
      AND asked.requester_kind IS DISTINCT FROM 'agent'
    ORDER BY asked.sequence DESC LIMIT 1), true, false, true
  WHERE counted.counts AND t.requester_kind = 'agent'
    AND COALESCE(t.requester_auth->>'method', '') NOT IN (${ROOTED})`;

/** One turn, by its session and its number there. */
export type TurnRef = { sessionId: string; sequence: number };

/**
 * For each of `userIds`, which of the turns ran their own request, in the
 * order given: those `turnAskersOf` names them for. Two statements, however
 * many turns, sessions and people there are.
 */
export async function turnsAskedByEach<Turn extends TurnRef>(
  db: Database,
  named: readonly Turn[],
  userIds: readonly string[],
): Promise<Map<string, Turn[]>> {
  const people = [...new Set(userIds.map((id) => id.toLowerCase()))];
  const theirs = new Map<string, Turn[]>(people.map((id) => [id, []]));
  if (named.length === 0 || people.length === 0) return theirs;
  const steps = rowsOf<{ session_id: string; at: Step; by: Step | null }>(
    await db.execute(sql`
      WITH RECURSIVE counted (session_id, sequence, delivered, first, counts,
        by_sequence, by_delivered, by_first, by_counts) AS (
        SELECT DISTINCT own.session_id, own.sequence, true, false, true,
          NULL::int, NULL::boolean, NULL::boolean, NULL::boolean
        FROM unnest(${sql.param(named.map((turn) => turn.sessionId))}::uuid[],
          ${sql.param(named.map((turn) => turn.sequence))}::int[])
          AS own (session_id, sequence)
        UNION
        SELECT counted.session_id, before.sequence, before.delivered,
          before.first, before.counts, counted.sequence, counted.delivered,
          counted.first, counted.counts
        FROM counted
        JOIN turns t ON t.session_id = counted.session_id
          AND t.sequence = counted.sequence
        CROSS JOIN LATERAL (${countedBefore(true)}) before
      )
      SELECT session_id,
        jsonb_build_array(sequence, delivered, first, counts) AS at,
        CASE WHEN by_sequence IS NOT NULL THEN
          jsonb_build_array(by_sequence, by_delivered, by_first, by_counts)
          END AS by
      FROM counted WHERE sequence IS NOT NULL`),
  );
  const asked = rowsOf<{
    session_id: string;
    sequence: number | string;
    requesterKind: string | null;
    requesterId: string | null;
    requesterAuth: unknown;
  }>(
    await db.execute(sql`
      SELECT t.session_id, t.sequence, t.requester_kind AS "requesterKind",
        t.requester_id AS "requesterId", t.requester_auth AS "requesterAuth"
      FROM turns t
      WHERE t.session_id = ANY(${sql.param([...new Set(steps.map((step) => step.session_id))])}::uuid[])
        AND EXISTS (SELECT 1 FROM unnest(${sql.param(people)}::text[]) AS who (id)
          WHERE lower(t.requester_id) = who.id
            OR strpos(lower(t.requester_auth::text), who.id) > 0)`),
  );
  const keyOf = (sessionId: string, step: Step) =>
    `${sessionId.toLowerCase()} ${step.join(" ")}`;
  const ledFrom = new Map<string, string[]>();
  for (const { session_id, at, by } of steps) {
    if (by === null) continue;
    const key = keyOf(session_id, at);
    const from = ledFrom.get(key);
    if (from === undefined) ledFrom.set(key, [keyOf(session_id, by)]);
    else from.push(keyOf(session_id, by));
  }
  for (const userId of people) {
    const mine = new Set(
      asked.flatMap((turn) => {
        const { kind, id } = askerOf(turn as typeof turn & AskedTurn);
        return kind === "user" && id?.toLowerCase() === userId
          ? `${turn.session_id.toLowerCase()} ${turn.sequence}`
          : [];
      }),
    );
    // Back from the person's turns, wherever one counts, to all led there.
    const reached = new Set(
      steps
        .filter(
          ({ session_id, at }) =>
            at[3] && mine.has(`${session_id.toLowerCase()} ${at[0]}`),
        )
        .map(({ session_id, at }) => keyOf(session_id, at)),
    );
    for (const key of reached) {
      for (const from of ledFrom.get(key) ?? []) reached.add(from);
    }
    theirs.set(
      userId,
      named.filter(({ sessionId, sequence }) =>
        reached.has(keyOf(sessionId, [sequence, true, false, true])),
      ),
    );
  }
  return theirs;
}

/** A row of `counted`: `sequence`, `delivered`, `first`, `counts`. */
type Step = [number, boolean, boolean, boolean];

/** The turns a request's counts with, and whether another than `person` answered one. */
const countedOfRequest = readEach(
  (
    db,
    asked: [
      ownerId: string,
      sessionId: string,
      requestId: string,
      person: string,
    ][],
  ) =>
    rowsOfEach<AskedTurn & { answeredByOther: boolean }>(
      db,
      {
        owner_id: ["text", asked.map(([owner]) => owner)],
        session_id: ["uuid", asked.map(([, session]) => session)],
        request_id: ["text", asked.map(([, , request]) => request)],
        person: ["text", asked.map(([, , , person]) => person)],
      },
      sql`SELECT ${turns.requesterKind} AS "requesterKind",
          ${turns.requesterId} AS "requesterId",
          ${turns.requesterAuth} AS "requesterAuth",
          EXISTS (
            SELECT 1 FROM pending_requests answered
            WHERE answered.session_id = ${turns.sessionId}
              AND answered.turn_id = ${turns.id}
              AND answered.kind = 'question'
              AND answered.answered_at IS NOT NULL
              AND lower(answered.answered_by->>'actor_user_id')
                IS DISTINCT FROM asked.person) AS "answeredByOther"
        FROM ${turns} JOIN ${sessions} ON ${sessions.id} = ${turns.sessionId}
        WHERE ${sessions.ownerId} = asked.owner_id
          AND ${sessions.id} = asked.session_id
          AND ${countedSequences(
            sql`asked.session_id`,
            sql`own.id = (SELECT request.turn_id FROM pending_requests request
              WHERE request.session_id = own.session_id
                AND request.request_id = asked.request_id)`,
            false,
          )}`,
    ),
);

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
  const rows = await countedOfRequest(
    db,
    ownerId,
    sessionId,
    requestId,
    person,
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
  read?: AttemptTurns,
): Promise<{
  /** The running turn's public id; null between turns. */
  turnId: string | null;
  /** The running turn's own requester; null between turns. */
  requesterSlackKind: TurnRequesterKind;
  attemptRequesters: AttemptRequesters;
}> {
  const { own, counted } = read ?? (await attemptTurnsOf(db, input));
  const running = own.find((turn) => turn.status === "running");
  return {
    turnId: running === undefined ? null : String(running.sequence),
    requesterSlackKind: running?.kind ?? null,
    attemptRequesters: await requestersOf(db, own, counted),
  };
}

type CountedTurn = Awaited<ReturnType<typeof countedTurns>>[number];

export type AttemptTurns = {
  own: readonly CountedTurn[];
  counted: readonly CountedTurn[];
};

/** The turns an attempt has run, in order, and all `attemptRequestersOf` counts. */
export async function attemptTurnsOf(
  db: Database,
  input: { sessionId: string; attemptId: string },
): Promise<AttemptTurns> {
  const counted = await countedTurns(
    db,
    input.sessionId,
    sql`own.attempt_id = ${input.attemptId}`,
  );
  return {
    own: counted.filter((turn) => turn.attemptId === input.attemptId),
    counted,
  };
}

/**
 * Whether the attempt is bringing back the folder of a session that ran a
 * turn before it, and has taken none itself: what it fetches is what the
 * session already held.
 */
export async function attemptRestores(
  db: Database,
  input: { sessionId: string; attemptId: string },
): Promise<boolean> {
  const [ran] = await db
    .select({
      own: sql<boolean>`coalesce(bool_or(${turns.attemptId} = ${input.attemptId}), false)`,
      earlier: sql<boolean>`coalesce(bool_or(${turns.attemptId} <> ${input.attemptId}), false)`,
    })
    .from(turns)
    .where(eq(turns.sessionId, input.sessionId));
  return ran?.earlier === true && !ran.own;
}

/**
 * An attempt's turns as they will be once it takes the session's next one:
 * what its calls are then judged on. Null when no turn waits.
 */
export async function turnsWithNext(
  db: Database,
  sessionId: string,
  { own, counted }: AttemptTurns,
): Promise<AttemptTurns | null> {
  const next = await nextTurnOf(db, sessionId);
  if (next === null) return null;
  const { sequence } = next.turn;
  const asked = await turnRequestersOf(db, {
    sessionId,
    sequence,
    prepended: next.prepended,
    quoted: next.quoted,
  });
  const taken = asked.filter((turn) => turn.sequence === sequence);
  if (taken.length === 0) return null;
  const known = new Set(counted.map((turn) => turn.id));
  return {
    own: [...own, ...taken],
    counted: [...counted, ...asked.filter((turn) => !known.has(turn.id))],
  };
}

/**
 * The turns whose words an attempt's calls act on: those
 * `attemptRequestersOf` counts, the session's earlier ones too while the
 * attempt is on a turn that came to it by itself or that a routine asked for,
 * no person having written it. Before its first turn, those of the one it
 * takes next. Null when that cannot be told.
 */
async function judgedTurns(
  db: Database,
  sessionId: string,
  { own, counted }: AttemptTurns,
): Promise<readonly CountedTurn[] | null> {
  const latest = own.at(-1);
  if (latest === undefined) {
    const next = await turnsWithNext(db, sessionId, { own, counted });
    return next === null ? null : judgedTurns(db, sessionId, next);
  }
  return wentOnByItself(latest, own) || askerOf(latest).kind === "routine"
    ? [...counted, ...(await ranBefore(db, sessionId, latest.sequence))]
    : counted;
}

/**
 * Whether everyone whose words an attempt's calls act on (`judgedTurns`) is
 * inside the agent now (`askedInsideAgent`). A routine's run is the agent's
 * own. False when that cannot be told.
 */
export async function attemptAskedInside(
  db: Database,
  agent: { workspaceId: string; agentId: string },
  sessionId: string,
  ran: AttemptTurns,
): Promise<boolean> {
  const judged = await judgedTurns(db, sessionId, ran);
  return (
    judged !== null &&
    askedInsideAgent(db, agent, judged, { routinesAsAgent: true })
  );
}

/**
 * Whether every word an attempt's calls act on (`judgedTurns`) is this one
 * person's: each turn asked for by them in the console or in Slack, not with a
 * key or through another agent, and whatever else it was given written, answered
 * or recovered by them. The agent's own turns and words are nobody's. A Slack
 * person is the member they were then, by the account linked to them now.
 * False when any of that cannot be told, or nobody is known to have asked.
 */
export async function attemptAskedOnlyBy(
  db: Database,
  person: { workspaceId: string; userId: string },
  sessionId: string,
  ran: AttemptTurns,
): Promise<boolean> {
  const userId = person.userId.toLowerCase();
  const isTheirs = (id: string | null) => id?.toLowerCase() === userId;
  const judged = await judgedTurns(db, sessionId, ran);
  if (judged === null) return false;
  let asked = false;
  const slack: { id: string; team: string }[] = [];
  for (const voice of await voicesOf(db, judged)) {
    if (voice.by === "asker") {
      if (isAgentsOwn(voice.turn)) continue;
      if (!askedInPersonBy(voice.turn, userId)) return false;
      asked = true;
    } else if (voice.by === "answerer") {
      if (!isTheirs(voice.userId)) return false;
    } else if (voice.turnId !== null) {
      return false;
    } else if (voice.author.kind === "user") {
      if (!isTheirs(voice.author.id)) return false;
    } else if (voice.author.kind !== "agent") {
      const { author } = voice;
      if (author.kind !== "slack_user" || author.standing !== "member") {
        return false;
      }
      slack.push({ id: author.id, team: author.team_id });
    }
  }
  if (!asked || slack.length === 0) return asked;
  const [linked] = rowsOf<{ theirs: boolean | null }>(
    await db.execute(sql`
      SELECT bool_and(EXISTS (SELECT 1 FROM linked_accounts la
        WHERE la.workspace_id = ${person.workspaceId}::uuid
          AND la.provider = 'slack' AND la.status <> 'revoked'
          AND la.external_user_id = who.id AND la.external_tenant = who.team
          AND la.user_id = ${userId}::uuid)) AS theirs
      FROM unnest(${sql.param(slack.map(({ id }) => id))}::text[],
        ${sql.param(slack.map(({ team }) => team))}::text[]) AS who (id, team)`),
  );
  return linked?.theirs === true;
}

/**
 * The attempt's running turn, if it is this person's own message, in the
 * console or in Slack: not a turn that came later of something they asked,
 * such as a routine's run or a wait's end.
 */
export async function runningTurnAskedInPersonBy(
  db: Database,
  { sessionId, attemptId }: { sessionId: string; attemptId: string },
  userId: string,
): Promise<number | null> {
  const [turn] = await db
    .select({
      sequence: turns.sequence,
      requesterKind: turns.requesterKind,
      requesterId: turns.requesterId,
      requesterAuth: turns.requesterAuth,
    })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, sessionId),
        eq(turns.attemptId, attemptId),
        eq(turns.status, "running"),
      ),
    );
  return turn?.requesterKind === "user" &&
    askedInPersonBy(turn, userId.toLowerCase())
    ? turn.sequence
    : null;
}

/** That a turn, or its `root`, is what this person asked for themselves. */
function askedInPersonBy(turn: AskedTurn, userId: string): boolean {
  const { data } = requesterAuthSchema.safeParse(turn.requesterAuth);
  if (data === undefined || (data.via ?? []).length > 0) return false;
  const by = data.recovered_by;
  if (
    by !== undefined &&
    (by?.principal.kind !== "user" || by.principal.id.toLowerCase() !== userId)
  ) {
    return false;
  }
  if (
    data.method === "push_decision" ||
    data.method === "wait" ||
    data.method === "person_routine"
  ) {
    const { root } = data;
    return (
      root !== undefined &&
      root.mention_id === undefined &&
      root.via.length === 0 &&
      askedInPersonBy(
        {
          requesterKind: root.requester_kind,
          requesterId: root.requester_id,
          requesterAuth: root.requester_auth ?? null,
        },
        userId,
      )
    );
  }
  return (
    turn.requesterKind === "user" &&
    turn.requesterId?.toLowerCase() === userId &&
    (data.method === "web_session" || data.method === "slack_link")
  );
}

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
    (await outsiderBefore(db, latest.sessionId, latest.sequence))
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

/** The turns `countedSequences` picks out by `named`, with who asked for each. */
const countedTurns = (
  db: Database,
  sessionId: string,
  named: SQL,
  quoted: QuotedWork | null = null,
) =>
  askedTurns(db, sessionId, countedSequences(sessionId, named, true, quoted));

/** The session's turns `which` holds for, in order, with who asked for each. */
async function askedTurns(
  db: Database,
  sessionId: string,
  which: SQL | undefined,
) {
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
      workspaceId: sessionWorkspaceId,
    })
    .from(turns)
    .innerJoin(sessions, eq(sessions.id, turns.sessionId))
    .leftJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
    .leftJoin(agents, eq(agents.id, agentReleases.agentId))
    .where(and(eq(turns.sessionId, sessionId), which))
    .orderBy(asc(turns.sequence));
  // One person usually asked for most of the turns: each is read once. What a
  // turn kept of its requester is read for free.
  const kinds = new Map<string, Promise<TurnRequesterKind>>();
  const kindOf = (turn: (typeof rows)[number]) => {
    const key = JSON.stringify([
      askerOf(turn),
      requesterSlackKindOf(turn.requesterAuth),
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
 * with. `prepended` are the turns before it whose input it is about to be
 * delivered with, and `quoted` the work whose requests it is about to be told,
 * neither written on it yet.
 */
export const turnRequestersOf = (
  db: Database,
  turn: {
    sessionId: string;
    sequence: number;
    prepended: readonly number[];
    quoted?: QuotedWork | null;
  },
) =>
  countedTurns(
    db,
    turn.sessionId,
    sql`own.sequence = ANY(${sql.param([turn.sequence, ...turn.prepended])}::int[])`,
    turn.quoted,
  );

/**
 * The people whose requests a turn takes in, and whether anyone whose words it
 * takes in is outside the company, or not known to be of it (`anyOutside`).
 */
export async function turnAskersOf(
  db: Database,
  turn: Parameters<typeof turnRequestersOf>[1],
): Promise<{ askers: string[]; outside: boolean }> {
  const counted = await turnRequestersOf(db, turn);
  const askers = counted.flatMap((one) => {
    const { kind, id } = askerOf(one);
    return kind === "user" && id !== null ? [id] : [];
  });
  return {
    askers: [...new Set(askers)],
    outside: await anyOutside(db, counted),
  };
}

/** What Slack last told of these people, each kind once, as `storedRequester`. */
async function slackKindsOf(
  db: Database,
  workspaceId: string,
  ids: readonly string[],
): Promise<PersonKind[]> {
  return rowsOf<{ kind: PersonKind }>(
    await db.execute(sql`
      SELECT DISTINCT COALESCE(told.kind, 'unknown') AS kind
      FROM unnest(${sql.param(ids)}::text[]) AS who (id)
      LEFT JOIN LATERAL (
        SELECT k.kind FROM slack_people_kinds k
        JOIN slack_installations i ON i.id = k.installation_id
        WHERE i.workspace_id = ${workspaceId}::uuid AND k.slack_user_id = who.id
        ORDER BY k.seen_at DESC, (k.kind = 'member') LIMIT 1) told ON true`),
  ).map(({ kind }) => kind);
}

const WIDEST_FIRST = ["unknown", "external", "guest", "member"] as const;

/**
 * The widest kind among everyone whose words a turn takes in (`voicesOf`), its
 * asker's and those it counts with (`turnRequestersOf`); null when no one's
 * is known to Slack. Judged as `anyOutside` does, but a post an older release
 * kept no writer of is looked for among the session's inputs.
 */
export async function turnVoiceKindOf(
  db: Database,
  workspaceId: string,
  turn: Parameters<typeof turnRequestersOf>[1],
): Promise<TurnRequesterKind> {
  const kinds: TurnRequesterKind[] = [];
  const people: { kind: string | null; id: string | null }[] = [];
  const unrecorded: number[] = [];
  // Whose kind their own turn says: an old post of theirs asks nothing more.
  const askers = new Set<string | null>();
  const counted = await turnRequestersOf(db, turn);
  for (const voice of await voicesOf(db, counted, true)) {
    if (voice.by === "asker") {
      kinds.push(voice.turn.kind);
      if (voice.turn.requesterKind === "user") {
        askers.add(voice.turn.requesterId);
      }
    } else if (voice.by === "answerer") {
      // An approval is no input to the turn.
      if (!voice.question) continue;
      kinds.push(
        voice.kind ?? (await userKindNow(db, workspaceId, voice.userId)),
      );
    } else if (voice.turnId !== null) unrecorded.push(voice.turnId);
    else if (voice.author.kind === "user") {
      people.push({ kind: "user", id: voice.author.id });
    } else if (voice.author.kind !== "agent") {
      const { standing } = voice.author;
      kinds.push(standing === "unrecorded" ? "unknown" : standing);
    }
  }
  const posts = await postsOf(db, unrecorded);
  const writers: string[] = [];
  for (const { kind, id } of await authorsOf(db, workspaceId, posts)) {
    if (kind === "slack_user" && id !== null) writers.push(id);
    else if (kind !== "user" || !askers.has(id)) people.push({ kind, id });
  }
  for (const some of inParts(writers)) {
    kinds.push(...(await slackKindsOf(db, workspaceId, some)));
  }
  for (const { kind, id } of eachOnce(people)) {
    kinds.push(
      kind === null || id === null
        ? "unknown"
        : await creditedRequesterKindOf(db, workspaceId, {
            requesterKind: kind,
            requesterId: id,
            requesterAuth: null,
          }),
    );
  }
  return WIDEST_FIRST.find((kind) => kinds.includes(kind)) ?? null;
}

/**
 * Whether anyone whose words the counted turns take in (`voicesOf`) is outside.
 * A Slack writer is what Slack said when the turn took their post, a web
 * writer what their asking the same would make them, and the agent nobody. A
 * post whose writer is `unrecorded` counts nobody.
 */
async function anyOutside(
  db: Database,
  counted: readonly CountedTurn[],
  as?: Judging,
): Promise<boolean> {
  const workspaceId = counted[0]?.workspaceId ?? null;
  // Whoever is known by what was kept goes first: the rest are read for.
  const read: (() => Promise<boolean>)[] = [];
  for (const voice of await voicesOf(db, counted, as === "for_memory")) {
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
      const { kind, standing } = voice.author;
      if (
        as === "unconfirmed_writers" &&
        kind !== "unknown" &&
        standing === "unknown"
      ) {
        continue;
      }
      if (standing !== "member" && standing !== "unrecorded") return true;
    }
  }
  for (const isOutside of read) if (await isOutside()) return true;
  return false;
}
