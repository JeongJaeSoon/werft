import {
  type QueueOwnerKey,
  type QueueSourceKey,
  queueKeysOf,
} from "@werft-ai/contracts/queue-keys";
import { and, desc, eq, isNotNull, or, type SQL, sql } from "drizzle-orm";
import { agentIdOfRelease } from "../agents/index.ts";
import { isLookAroundRoutine } from "../github/index.ts";
import type { Database } from "../queries.ts";
import { sessions, turns } from "../schema.ts";

type Requester = {
  requesterKind?: string | null;
  requesterId?: string | null;
  requesterAuth?: unknown;
};

/**
 * The line a new turn joins: whose share it counts against and which of
 * their lines it waits in, as `queueKeysOf` reads its requester, from now.
 * The session row must exist: its agent decides for what no person and no
 * agent key asked.
 */
export async function newTurnQueue(
  tx: Database,
  input: Requester & { sessionId: string },
) {
  const [session] = await tx
    .select({ agentId: agentIdOfRelease(sessions.agentReleaseId) })
    .from(sessions)
    .where(eq(sessions.id, input.sessionId));
  const keys = queueKeysOf({
    requesterKind: input.requesterKind ?? null,
    requesterId: input.requesterId ?? null,
    requesterAuth: input.requesterAuth ?? null,
    sessionId: input.sessionId,
    sessionAgentId: session?.agentId ?? null,
  });
  return {
    queueOwner: keys.owner,
    queueSource: keys.source,
    queueSince: sql<Date>`clock_timestamp()`,
  };
}

const PERSON_METHODS: ReadonlySet<unknown> = new Set([
  "web_session",
  "personal_key",
  "slack_link",
]);

/**
 * Whether a person sent the input themselves, as its requester reads: a
 * person on the web, on their own key or on Slack, and not a turn carried
 * on from another. A personal key may be a script of theirs; it is taken as
 * the person, since a turn that then runs long counts as long work anyway.
 * Nor is an input handed on: a conversation turn hands it to this session,
 * or opens the task it starts. The person wrote it, but not to this session.
 * What passed through another agent (`via`) is that agent's own writing.
 */
export function personTurn(input: {
  requesterKind?: string | null;
  requesterAuth?: unknown;
  handedOn?: boolean;
}): boolean {
  const auth = input.requesterAuth;
  if (input.handedOn === true || input.requesterKind !== "user") return false;
  return !throughAgent(auth) && isPersonsCredential(auth);
}

const throughAgent = (auth: unknown): boolean => {
  const via = (auth as { via?: unknown } | null | undefined)?.via;
  return Array.isArray(via) && via.length > 0;
};

function isPersonsCredential(auth: unknown): boolean {
  if (typeof auth !== "object" || auth === null) return false;
  const { method, carried_from: carried } = auth as {
    method?: unknown;
    carried_from?: unknown;
  };
  return PERSON_METHODS.has(method) && carried === undefined;
}

/**
 * What a new turn stores of the person behind its input: `sentByPerson`
 * (personTurn), and `fromPersonMessage`, an input handed on from a person's
 * own message. Only a person's mention or DM hands one on: the agent's own
 * conversation turns have no requester and may only answer. What another
 * agent hands on for the person, or answers, is one too. Such a turn
 * waits in line as the session's work, but its model calls are the person's
 * to wait on (providerCallGrade).
 */
export function turnPersonFlags(input: {
  requesterKind?: string | null;
  requesterAuth?: unknown;
  handedOn: boolean;
}) {
  return {
    sentByPerson: personTurn(input),
    fromPersonMessage:
      input.requesterKind === "user" &&
      (input.handedOn || throughAgent(input.requesterAuth)) &&
      isPersonsCredential(input.requesterAuth),
  };
}

/**
 * Whether the stored turn was started by a person's own new message, to this
 * session or handed on to it. An event the agent waited for, another agent's
 * answer and a message taken out start turns for the person too, and are none.
 */
export const personSpoke = (turn: {
  requesterKind: string | null;
  requesterAuth: unknown;
  sentByPerson: boolean;
  fromPersonMessage: boolean;
}): boolean =>
  turn.requesterKind === "user" &&
  !throughAgent(turn.requesterAuth) &&
  (turn.requesterAuth as { undoes?: unknown } | null)?.undoes === undefined &&
  (turn.sentByPerson || turn.fromPersonMessage);

/**
 * Whether the stored turn was started by a message sent with the key of a
 * workspace or an agent: none that another agent wrote for it, or that the
 * platform carried on.
 */
export const keySpoke = (turn: {
  requesterKind: string | null;
  requesterAuth: unknown;
}): boolean =>
  turn.requesterKind === "api_key" &&
  !throughAgent(turn.requesterAuth) &&
  (turn.requesterAuth as { carried_from?: unknown } | null)?.carried_from ===
    undefined;

/**
 * A turn a person waits on, of `turns` as the query names it: one they sent
 * this session themselves, and one their own mention or DM handed on to it.
 * Not a key's, a bot's, a routine's or the agent's own, nor a turn carried
 * on after a yield or a stop: neither is stored for those. A turn back from
 * a person's answer to a parked request is theirs to wait on.
 */
export const personWaitsOnTurn = or(
  eq(turns.sentByPerson, true),
  eq(turns.fromPersonMessage, true),
) as SQL<boolean>;

/**
 * A routine's turn, of `turns` as the query names it: it too asks an idle
 * worker for its seat, or it would wait out that worker's background work. A
 * look-around run can wait.
 */
export function routineAsksForSeat() {
  // Built at use: github and sessions import each other.
  return sql<boolean>`(
    ${turns.requesterKind} = 'routine'
    AND NOT ${isLookAroundRoutine(turns.requesterKind, turns.requesterId)})`;
}

/**
 * turnPersonFlags of the turn the attempt runs now, and whose share of the
 * slots it counts against; null for none.
 */
export async function runningTurnPersonFlags(
  db: Database,
  attempt: { sessionId: string; attemptId: string },
) {
  const [turn] = await db
    .select({
      id: turns.id,
      sentByPerson: turns.sentByPerson,
      fromPersonMessage: turns.fromPersonMessage,
      queueOwner: turns.queueOwner,
    })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, attempt.sessionId),
        eq(turns.attemptId, attempt.attemptId),
        eq(turns.status, "running"),
      ),
    )
    .orderBy(desc(turns.sequence))
    .limit(1);
  return turn ?? null;
}

/** Whether the attempt has ended a turn of its session. */
export async function attemptEndedTurn(
  db: Database,
  attempt: { sessionId: string; attemptId: string },
) {
  const [ended] = await db
    .select({ id: turns.id })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, attempt.sessionId),
        eq(turns.attemptId, attempt.attemptId),
        isNotNull(turns.endedAt),
      ),
    )
    .limit(1);
  return ended !== undefined;
}

/**
 * A turn that goes on with another's work keeps that turn's owner and
 * source, and joins the line now. One stored before they were kept has them
 * read from its requester.
 */
export async function carriedTurnQueue(
  tx: Database,
  sessionId: string,
  from: Requester & {
    queueOwner: QueueOwnerKey | null;
    queueSource: QueueSourceKey | null;
  },
) {
  return from.queueOwner === null || from.queueSource === null
    ? newTurnQueue(tx, { ...from, sessionId })
    : {
        queueOwner: from.queueOwner,
        queueSource: from.queueSource,
        queueSince: sql<Date>`clock_timestamp()`,
      };
}

/**
 * How a turn's place in line is read. A turn with none stored, from before
 * they were kept or from a release that does not write them, is its
 * session's own, from chat, in line since it was created: it neither takes
 * from another owner's share nor is bundled with one.
 */
export const turnQueueRead = {
  owner: sql<QueueOwnerKey>`COALESCE(${turns.queueOwner}, 'session:' || ${turns.sessionId})`,
  source: sql<QueueSourceKey>`COALESCE(${turns.queueSource}, 'chat')`,
  since: sql<Date>`COALESCE(${turns.queueSince}, ${turns.createdAt})`.mapWith(
    turns.createdAt,
  ),
};
