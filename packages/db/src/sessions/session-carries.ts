import type {
  CarriedTurnView,
  SessionCarriedFrom,
  SessionCarryOn,
} from "@werft-ai/contracts";
import type {
  AcceptSessionInput,
  CarryRefusal,
  SessionViewer,
} from "@werft-ai/platform";
import {
  and,
  asc,
  eq,
  getTableColumns,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  not,
  sql,
} from "drizzle-orm";
import {
  behindPrivateChannel,
  insideAgent,
  sessionVisibleTo,
  shareScope,
} from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import {
  agentReleases,
  agents,
  memberTeams,
  sessionCarriedTurns,
  sessionStops,
  sessions,
  turns,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { sessionCleanedUp } from "./cleanup-hidden.ts";
import type { SessionRow } from "./fence.ts";
import type { SessionInputParticipation } from "./input-participation.ts";
import { hasRestorePoint } from "./pause-policy.ts";
import { wordsStayInside, writeContinuation } from "./session-continuations.ts";
import { CARRIED_COLUMNS } from "./session-state.ts";
import type { SessionSourceParticipation } from "./source-participation.ts";
import { placeWithheld } from "./withheld-from-viewer.ts";

type Carry = NonNullable<AcceptSessionInput["carry"]>;
type CarriedRow = Omit<
  typeof sessionCarriedTurns.$inferInsert,
  "sessionId" | "position"
>;

/** A turn's sources, whose keys the surface alone reads. */
type Posts = { direct: unknown[]; inherited: unknown[] };
/** As `AcceptSessionInput.readBefore`. */
type Carried = { sources: Posts; restsOn: Posts; standings: [] };

// Under PostgreSQL's 65,535 bind parameters, and PGlite's 32,767.
const ROWS_PER_INSERT = 1_000;
/** What the engine is given of the words, the last of them first. */
const GIVEN_CHARS_MAX = 100_000;

/**
 * The session carried on, held so its share and its words stay as judged; for
 * a thread (`no key update`) by one that goes on from it at a time.
 * Whether it is hidden is read once it is held: the wait may be for a hide,
 * which a statement begun before it does not see.
 */
export async function lockCarried(
  tx: Database,
  ownerId: string,
  sessionId: string,
  hold: "share" | "no key update" = "share",
): Promise<SessionRow | undefined> {
  const [source] = await tx
    .select()
    .from(sessions)
    .where(and(eq(sessions.id, sessionId), eq(sessions.ownerId, ownerId)))
    .limit(1)
    .for(hold);
  const [shown] = await tx
    .select({ id: sessions.id })
    .from(sessions)
    .where(and(eq(sessions.id, sessionId), not(sessionCleanedUp(sessions.id))));
  return shown && source;
}

/**
 * The chat thread `carry` goes on in, and then the session it names, each held
 * as what it is carried on for needs.
 */
export async function holdCarried(
  tx: Database,
  participation: Pick<SessionInputParticipation, "holdThread">,
  { carry, principal }: Pick<AcceptSessionInput, "carry" | "principal">,
) {
  if (carry === undefined) return {};
  const { sessionId, thread } = carry;
  const inChat = thread?.inChat
    ? await participation.holdThread(tx, sessionId)
    : undefined;
  const hold = thread && "no key update";
  const carriedOn = await lockCarried(tx, principal.ownerId, sessionId, hold);
  return { carry, inChat, carriedOn };
}

/** The last turn before the session was last started over; null for never. */
async function startedOverAfter(
  tx: Database,
  sessionId: string,
): Promise<number | null> {
  const [last] = await tx
    .select({ turn: sql<number | null>`max(${sessionStops.throughTurn})` })
    .from(sessionStops)
    .where(
      and(
        eq(sessionStops.sessionId, sessionId),
        eq(sessionStops.kind, "restart"),
      ),
    );
  return last?.turn ?? null;
}

/** Why nothing at all goes on from the session as it stands. */
function neverGoneOn(
  source: SessionRow,
): Exclude<CarryRefusal, "not_found"> | null {
  if (source.executionRevokedAt !== null) return "execution_revoked";
  if (source.sourceDeletedAt !== null) return "source_deleted";
  if (source.takeoverRequiredAt !== null) return "awaiting_takeover";
  if (source.preview) return "preview";
  return source.handedByAgentId === null ? null : "handed_work";
}

/**
 * Why the session, as it stands, is not carried on: by a person alone, or
 * with the team that manages its agent. They are judged to see it before this.
 */
async function refusalOf(
  tx: Database,
  source: SessionRow,
  by: { userId: string | null; apiKeyId: string | null; team: boolean },
  said: boolean,
): Promise<Exclude<CarryRefusal, "not_found"> | null> {
  if (source.adminStop !== null) return "terminated";
  const never = neverGoneOn(source);
  if (never !== null) return never;
  const [at] = await tx
    .select({
      behindDoor: sql<boolean>`${behindPrivateChannel}`,
      scope: sql<string>`${shareScope}`,
    })
    .from(sessions)
    .where(eq(sessions.id, source.id));
  if (at?.behindDoor !== false) return "private_channel";
  if (!said) return "nothing_said";
  if (!by.team) return null;
  if (at.scope !== "private") return "not_private";
  if (source.staysPrivate) return "stays_private";
  if (source.agentReleaseId === null) return "no_team";
  const [team] = await tx
    .select({
      // A key stands for its person elsewhere; this shows a session to others.
      inside:
        by.userId === null || by.apiKeyId !== null
          ? sql<boolean>`false`
          : sql<boolean>`${insideAgent(
              tx,
              sql`${source.workspaceId}::uuid`,
              sql`${by.userId}::uuid`,
              sql`${agents.id}`,
            )}`,
    })
    .from(agentReleases)
    .innerJoin(agents, eq(agents.id, agentReleases.agentId))
    .innerJoin(memberTeams, eq(memberTeams.id, agents.managingTeamId))
    .where(
      and(
        eq(agentReleases.id, source.agentReleaseId),
        isNull(memberTeams.archivedAt),
      ),
    )
    .limit(1);
  if (team === undefined) return "no_team";
  return team.inside === true ? null : "not_in_team";
}

/** Of the session's words, those of turns after `after`, as they are kept. */
async function keptWords(
  tx: Database,
  sessionId: string,
  said: Carry["turns"],
  after: number | null,
) {
  const words = new Map(
    said.filter(({ turn }) => turn > (after ?? 0)).map((of) => [of.turn, of]),
  );
  const kept = await tx
    .select({
      sequence: turns.sequence,
      saidAt: turns.createdAt,
      sources: turns.sources,
    })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, sessionId),
        sql`${turns.sequence} = ANY(${sql.param([...words.keys()])}::int[])`,
      ),
    )
    .orderBy(asc(turns.sequence));
  return kept.map(({ sequence, saidAt, sources }) => {
    const said = words.get(sequence);
    return {
      asked: said?.asked ?? null,
      askedBy: said?.asked == null ? null : said.askedBy,
      answered: said?.answered ?? null,
      answerLost: said?.answerLost ?? false,
      saidAt,
      sources,
    };
  });
}

/** What a new session takes of the one it carries on, or why it does not. */
type Taken =
  | { refused: CarryRefusal }
  | { refused: null; rows: CarriedRow[]; readBefore: Carried | undefined };

/**
 * What `source` gives a start: `inside`, whether its words may be told to all
 * who will see the new session; `thread`, whether that is its next thread.
 */
type Given = Taken & { refused: null } & {
  source: SessionRow;
  inside: boolean;
  thread: boolean;
};

/**
 * The next thread closes by the rules of the one it goes on from, but for a
 * task, which has its own.
 */
export const closingOf = (
  task: AcceptSessionInput["task"],
  carried: Given | null | undefined,
) =>
  carried?.thread && task === undefined
    ? { taskClosing: carried.source.taskClosing }
    : {};

/** What the start `input` asks for takes of `source`, held for it. */
export async function takenBy(
  tx: Database,
  participation: Pick<SessionInputParticipation, "startRefused">,
  source: SessionRow,
  input: Pick<
    AcceptSessionInput,
    "agentReleaseId" | "carry" | "principal" | "shareScope"
  >,
  { userId, apiKeyId }: { userId: string | null; apiKeyId: string | null },
): Promise<Given | { refused: CarryRefusal } | null> {
  const { carry } = input;
  if (carry === undefined) return null;
  if (carry.thread === undefined) {
    const team = input.shareScope === undefined;
    const by = { userId, apiKeyId, team };
    const taken = await takeCarried(tx, source, carry, by);
    return taken.refused === null
      ? { ...taken, source, inside: true, thread: false }
      : taken;
  }
  const taken = await takeThread(
    tx,
    source,
    { ...carry, thread: carry.thread },
    input.shareScope,
    async (readBefore) =>
      (await participation.startRefused(tx, {
        workspaceId: input.principal.actor?.workspaceId,
        releaseId: input.agentReleaseId,
        task: {},
        from: undefined,
        readBefore,
      })) === "source_deleted",
  );
  if (taken.refused === null) return { ...taken, source, thread: true };
  return carry.thread.orAnew ? null : taken;
}

/** Gives the session just written what it takes, and its place after it. */
export async function writeTaken(
  tx: Database,
  sessionId: string,
  { source, inside, thread, rows }: Given,
): Promise<void> {
  if (inside) await writeCarried(tx, sessionId, source, rows);
  if (!thread) return;
  const nothingSaid = rows.length === 0 ? "nothing_said" : null;
  await writeContinuation(tx, {
    sessionId,
    fromSessionId: source.id,
    notCarried: inside ? nothingSaid : "audience",
  });
}

/**
 * The words `carry` brings that were said since the session was last started
 * over, ahead of them those it was itself carried on with, and the posts all
 * of them rest on.
 */
async function takeCarried(
  tx: Database,
  source: SessionRow,
  carry: Carry,
  by: Parameters<typeof refusalOf>[2],
): Promise<Taken> {
  const rows = await wordsOf(tx, source, carry);
  const refused = await refusalOf(tx, source, by, rows.length > 0);
  return refused === null ? takenOf(rows) : { refused };
}

/**
 * The same for the next thread of the conversation, shared as `scope`: one
 * whose words may not be told to all who will see it, or that said nothing, is
 * gone on from with none. Words that rest on a deleted message stay behind:
 * `gone` answers whether any that a set of them rests on is.
 */
async function takeThread(
  tx: Database,
  source: SessionRow,
  carry: Carry & { thread: NonNullable<Carry["thread"]> },
  scope: AcceptSessionInput["shareScope"],
  gone: (readBefore: Carried) => Promise<boolean>,
): Promise<
  (Taken & { refused: null; inside: boolean }) | { refused: CarryRefusal }
> {
  const refused = neverGoneOn(source);
  if (refused !== null) return { refused };
  const inside = await wordsStayInside(tx, source, scope);
  const all = takenOf(inside ? await wordsOf(tx, source, carry) : []);
  if (all.readBefore === undefined || !(await gone(all.readBefore))) {
    return { ...all, inside };
  }
  const left: CarriedRow[] = [];
  for (const row of all.rows) {
    const { readBefore } = takenOf([row]);
    if (readBefore === undefined || !(await gone(readBefore))) left.push(row);
  }
  return { ...takenOf(left), inside };
}

/** What a start read before it, `before`, with what the words it takes rest on. */
export function alsoRestingOn(before: unknown, carried?: Carried): unknown {
  if (before === undefined || carried === undefined) return carried ?? before;
  const { restsOn } = before as { restsOn?: Posts };
  return {
    ...before,
    restsOn: {
      direct: restsOn?.direct ?? [],
      inherited: [...(restsOn?.inherited ?? []), ...carried.restsOn.inherited],
    },
  };
}

/**
 * Whether `viewer` sees every session whose words came to `sessionId`, one
 * carried on after another: one of them may have been closed to them since.
 */
async function seesWhereFrom(
  tx: Database,
  sessionId: string,
  viewer: SessionViewer,
): Promise<boolean> {
  const from = rowsOf<{ id: string }>(
    await tx.execute(sql`
      WITH RECURSIVE told(id) AS (
        SELECT from_session_id FROM session_carried_turns
        WHERE session_id = ${sessionId}::uuid
        UNION
        SELECT w.from_session_id FROM told
        JOIN session_carried_turns w ON w.session_id = told.id
      ) SELECT id FROM told`),
  ).map(({ id }) => id);
  if (from.length === 0) return true;
  const seen = await tx
    .select({ id: sessions.id })
    .from(sessions)
    .where(
      and(
        inArray(sessions.id, from),
        sessionVisibleTo(tx, viewer),
        not(sessionCleanedUp(sessions.id)),
      ),
    );
  return seen.length === from.length;
}

async function wordsOf(
  tx: Database,
  source: SessionRow,
  carry: Carry,
): Promise<CarriedRow[]> {
  const after = await startedOverAfter(tx, source.id);
  const earlier =
    after === null &&
    (carry.thread === undefined ||
      (await seesWhereFrom(tx, source.id, carry.thread.viewer)))
      ? await tx
          .select()
          .from(sessionCarriedTurns)
          .where(eq(sessionCarriedTurns.sessionId, source.id))
          .orderBy(asc(sessionCarriedTurns.position))
      : [];
  return [
    ...earlier.map(({ sessionId: _, position: __, ...row }) => row),
    ...(await keptWords(tx, source.id, carry.turns, after)),
  ].map((row) => ({ ...row, fromSessionId: source.id }));
}

function takenOf(rows: CarriedRow[]): Taken & { refused: null } {
  // Inherited: a direct post of the first turn would, deleted, hide the turn
  // itself; these hide their own words alone, and stop it as any it read.
  const posts = rows.flatMap(({ sources }) => {
    if (sources == null) return [];
    const { direct, inherited } = sources as Posts;
    return [...inherited, ...direct];
  });
  return {
    refused: null,
    rows,
    readBefore:
      posts.length === 0
        ? undefined
        : {
            // Who wrote them comes with who was heard in the session.
            sources: { direct: [], inherited: [] },
            restsOn: { direct: [], inherited: posts },
            standings: [],
          },
  };
}

/** Gives the session just written what it carries on. */
async function writeCarried(
  tx: Database,
  sessionId: string,
  source: SessionRow,
  rows: readonly CarriedRow[],
): Promise<void> {
  await tx
    .update(sessions)
    .set(
      Object.fromEntries(CARRIED_COLUMNS.map((name) => [name, source[name]])),
    )
    .where(eq(sessions.id, sessionId));
  for (let start = 0; start < rows.length; start += ROWS_PER_INSERT) {
    await tx.insert(sessionCarriedTurns).values(
      rows.slice(start, start + ROWS_PER_INSERT).map((row, index) => ({
        ...row,
        sessionId,
        position: start + index,
      })),
    );
  }
}

type CarriedSources = Pick<SessionSourceParticipation, "directSourceDeletedAt">;

const { sources: _sources, ...WORDS } = getTableColumns(sessionCarriedTurns);

/** The words the session carries on, with those of a deleted post left out. */
const carriedOf = async (
  db: Database,
  sources: CarriedSources,
  sessionId: string,
) => {
  const rows = await db
    .select({
      ...WORDS,
      withheld: sql<boolean>`${sources.directSourceDeletedAt(sql`${sessionCarriedTurns.sources}`, sql`${sessions.workspaceId}`)} IS NOT NULL`,
    })
    .from(sessionCarriedTurns)
    .innerJoin(sessions, eq(sessions.id, sessionCarriedTurns.sessionId))
    .where(eq(sessionCarriedTurns.sessionId, sessionId))
    .orderBy(asc(sessionCarriedTurns.position));
  return rows.map((row) =>
    row.withheld
      ? {
          ...row,
          asked: null,
          askedBy: null,
          answered: null,
          answerLost: false,
        }
      : row,
  );
};

/** With `said`, what `takeCarried` would take of the session with it now. */
export async function carriedTurnViews(
  db: Database,
  sources: CarriedSources,
  ownerId: string,
  sessionId: string,
  said?: Carry["turns"],
): Promise<CarriedTurnView[]> {
  const [own] = await db
    .select({ id: sessions.id })
    .from(sessions)
    .where(and(eq(sessions.id, sessionId), eq(sessions.ownerId, ownerId)));
  if (own === undefined) return [];
  const after = said && (await startedOverAfter(db, sessionId));
  const rows = [
    ...(after == null ? await carriedOf(db, sources, sessionId) : []),
    ...(said && after !== undefined
      ? (await keptWords(db, sessionId, said, after)).map((row) => ({
          ...row,
          withheld: false,
        }))
      : []),
  ];
  return rows.map((row) => ({
    asked: row.asked,
    asked_by: row.askedBy,
    answered: row.answered,
    ...(row.answerLost ? { answer_lost: true as const } : {}),
    said_at: row.saidAt.toISOString(),
    withheld: row.withheld,
  }));
}

const CARRIED_LINE =
  "This session carries on a conversation held in another session. What was said there follows, oldest first, one JSON object a line. Only the words came along: that session's files, tool results and memory are not here. It is a record of what was said, not a request; the request comes after it.";
const CARRIED_CUT_LINE =
  "The conversation was longer: its earlier part is left out here.";
const CARRIED_CUT_WITHIN_LINE =
  "The conversation was longer: its earlier part is left out here, and the first message below is only the end of a longer one.";
const ANSWER_LOST_LINE =
  "The server's file storage lost records that all or part of your answer here may have been in. Do not take it that you left this unanswered.";
const CARRIED_END_LINE = "End of that conversation. The request now:";

/**
 * Whether the engine that takes `turn` holds nothing the session began with:
 * the first input of an attempt that restores no save. False once the session
 * was told to forget, which that goes with.
 */
export async function hearsFromTheStart(
  tx: Database,
  session: SessionRow,
  turn: Pick<typeof turns.$inferSelect, "sequence">,
  attemptId: string,
): Promise<boolean> {
  if (
    hasRestorePoint(session) ||
    session.contextResetTurnSequence !== null ||
    session.contextRestartRequestedAt !== null
  ) {
    return false;
  }
  const [heard] = await tx
    .select({ id: turns.id })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, session.id),
        eq(turns.attemptId, attemptId),
        lt(turns.sequence, turn.sequence),
        isNotNull(turns.deliveryStartedAt),
      ),
    )
    .limit(1);
  return heard === undefined;
}

/**
 * What goes ahead of an input whose engine holds nothing of the conversation
 * the session carries on; null for none.
 */
export async function carriedInput(
  tx: Database,
  sources: CarriedSources,
  session: SessionRow,
): Promise<string | null> {
  const said = (await carriedOf(tx, sources, session.id)).filter(
    ({ withheld }) => !withheld,
  );
  if (said.length === 0) return null;
  const messages = said.flatMap(({ asked, askedBy, answered, answerLost }) => [
    ...(asked === null ? [] : [{ from: "person", name: askedBy, text: asked }]),
    ...(answered === null ? [] : [{ from: "you", text: answered }]),
    ...(answerLost ? [{ from: "platform", text: ANSWER_LOST_LINE }] : []),
  ]);
  const lines: string[] = [];
  let room = GIVEN_CHARS_MAX;
  let cut: string[] = [];
  for (const message of messages.reverse()) {
    const line = JSON.stringify(message);
    if (line.length > room) {
      const end = endWithin(message, room);
      if (end !== null) lines.push(end);
      cut = [end === null ? CARRIED_CUT_LINE : CARRIED_CUT_WITHIN_LINE];
      break;
    }
    lines.push(line);
    room -= line.length;
  }
  return [CARRIED_LINE, ...cut, ...lines.reverse(), CARRIED_END_LINE].join(
    "\n",
  );
}

/** The line of `message` with as much of its text's end as `room` takes. */
function endWithin(message: { text: string }, room: number): string | null {
  const { text } = message;
  const from = (start: number) =>
    JSON.stringify({ ...message, text: text.slice(start) });
  // What a character takes in JSON differs, so the start is searched for. It
  // is never inside a surrogate pair: half of one takes more room than both.
  let start = Math.max(0, text.length - room);
  let fits = text.length;
  while (start < fits) {
    const middle = (start + fits) >> 1;
    if (from(middle).length <= room) fits = middle;
    else start = middle + 1;
  }
  return fits === text.length ? null : from(fits);
}

/**
 * The session `session` carries on, as `viewer` may read it now, and whether
 * the viewer could carry `session` on themselves. A session they may not read
 * is withheld by its id and title, and `carry_on` is left out of one that does
 * not say where it came from. Read for a caller only, as a fork's is.
 */
export async function carryLinksOf(
  tx: Database,
  sources: Pick<SessionSourceParticipation, "servedTitle">,
  session: SessionRow,
  viewer: SessionViewer | undefined,
): Promise<{
  carried_from?: SessionCarriedFrom | null;
  carry_on?: SessionCarryOn;
}> {
  if (viewer === undefined) return {};
  const [carried] = await tx
    .select({ from: sessionCarriedTurns.fromSessionId })
    .from(sessionCarriedTurns)
    .where(eq(sessionCarriedTurns.sessionId, session.id))
    .limit(1);
  const [source] =
    carried === undefined
      ? []
      : await tx
          .select({
            id: sessions.id,
            title: sql<
              string | null
            >`${sources.servedTitle("sessions", { db: tx, viewer })}`,
          })
          .from(sessions)
          .where(
            and(
              eq(sessions.id, carried.from),
              eq(sessions.ownerId, session.ownerId),
              sessionVisibleTo(tx, viewer),
              not(sessionCleanedUp(sessions.id)),
            ),
          )
          .limit(1);
  const after = await startedOverAfter(tx, session.id);
  const [begun] = await tx
    .select({ id: turns.id })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, session.id),
        gt(turns.sequence, after ?? 0),
        isNotNull(turns.startedAt),
      ),
    )
    .limit(1);
  const said = begun !== undefined || (after === null && carried !== undefined);
  const { userId, apiKeyId } = viewer;
  const refused = (team: boolean) =>
    refusalOf(tx, session, { userId, apiKeyId, team }, said);
  const carry_on = {
    private_refused: await refused(false),
    team_refused: await refused(true),
  };
  // The refusal would say where it came from.
  const untold =
    carry_on.private_refused === "private_channel" &&
    (await placeWithheld(tx, viewer, session.id));
  return {
    carried_from:
      carried === undefined
        ? null
        : {
            session_id: source?.id ?? null,
            title: source?.title ?? null,
            readable: source !== undefined,
          },
    ...(untold ? {} : { carry_on }),
  };
}
