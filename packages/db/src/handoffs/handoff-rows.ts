import {
  HANDOFF_END_DETAIL_VALUES,
  HANDOFF_TEXT_MAX,
  type HandoffEndDetail,
  type HandoffEndReason,
  type HandoffId,
  type HandoffMessageKind,
  requesterAuthSchema,
} from "@werft-ai/contracts";
import {
  type HandoffGiver,
  handoffMoveAllowed,
  type TextAuthor,
  textAuthorsOf,
} from "@werft-ai/platform";
import {
  and,
  desc,
  eq,
  isNull,
  lte,
  max,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { agentHandoffs, handoffMessages, turns } from "../schema.ts";
import { askersOf } from "./handoff-askers.ts";

// The rows of a handoff, as every write of them goes: locked by whoever
// moves it, along the moves the rules allow.

export type HandoffRow = typeof agentHandoffs.$inferSelect;
export type HandoffMessageRow = typeof handoffMessages.$inferSelect;

/** The person whose request it all began with; a credential that no longer reads names nobody's. */
export const askerOf = (
  row: Pick<HandoffRow, "askedByUserId" | "askedAuth">,
) => ({
  userId: row.askedByUserId,
  auth: requesterAuthSchema.safeParse(row.askedAuth).data ?? null,
});

/** Whether it is a piece of what the agent does, done by itself elsewhere. */
export const isPiece = (
  row: Pick<HandoffRow, "giverAgentId" | "receiverAgentId">,
): boolean => row.giverAgentId === row.receiverAgentId;

/**
 * SQL: the session in whose thread `session` asks a person something: itself,
 * or the one it is a piece of (`isPiece`) or that the assistant handed it
 * from. Neither has a thread of its own.
 */
export const asksInThreadOf = (session: SQL) => sql<string>`coalesce((
  SELECT handed.giver_session_id FROM agent_handoffs handed
  JOIN agents giver ON giver.id = handed.giver_agent_id
  WHERE handed.receiver_session_id = ${session}
    AND (giver.id = handed.receiver_agent_id OR giver.kind = 'assistant')
  ), ${session})`;

type HandoffKey =
  | { id: HandoffId }
  | { receiverSessionId: NonNullable<HandoffRow["receiverSessionId"]> };

/** The handoff, held to the end of the transaction; null for none. */
export async function lockHandoff(
  tx: Database,
  key: HandoffKey,
): Promise<HandoffRow | null> {
  const [row] = await tx
    .select()
    .from(agentHandoffs)
    .where(
      "id" in key
        ? eq(agentHandoffs.id, key.id)
        : eq(agentHandoffs.receiverSessionId, key.receiverSessionId),
    )
    .for("update");
  return row ?? null;
}

const DETAILS: ReadonlySet<string> = new Set(HANDOFF_END_DETAIL_VALUES);
const isDetail = (reason: HandoffEndReason): reason is HandoffEndDetail =>
  DETAILS.has(reason);

const keptEnd = (reason: HandoffEndReason) =>
  isDetail(reason)
    ? { endReason: "no_budget" as const, endDetail: reason }
    : { endReason: reason, endDetail: null };

/** Why a handoff ended, in full. A version that knows no detail leaves it as is. */
export const endReasonOf = ({
  endReason,
  endDetail,
}: Pick<HandoffRow, "endReason" | "endDetail">): HandoffEndReason | null =>
  endReason === "no_budget" ? (endDetail ?? endReason) : endReason;

/** How often an answer is checked before the work ends without it. */
export const ANSWER_TRIES_MAX = 5;

/** The session whose answer could not be checked, where the work ended so. */
export const uncheckedAnswerOf = ({
  endReason,
  answerTries,
  receiverSessionId,
}: Pick<HandoffRow, "endReason" | "answerTries" | "receiverSessionId">) =>
  endReason === "failed" &&
  answerTries >= ANSWER_TRIES_MAX &&
  receiverSessionId !== null
    ? { sessionId: receiverSessionId }
    : undefined;

const UNSAVED = ":unsaved";

/** What a result is kept by: the turn that gave it, and that its work was not saved. */
export const resultKey = (turn: { sequence: number; unsaved: boolean }) =>
  `turn:${turn.sequence}${turn.unsaved ? UNSAVED : ""}`;

/** Whether the work that result came of was not saved. */
export const unsavedResult = (
  word: Pick<HandoffMessageRow, "kind" | "writtenKey"> | undefined,
): true | undefined =>
  (word?.kind === "result" && word.writtenKey.endsWith(UNSAVED)) || undefined;

/**
 * Moves a held handoff; a move the rules do not allow is a mistake. A giver
 * that was stopped is told of no end, so `end_told_at` waits there for the
 * pass to end the session that did the work.
 */
export async function moveHandoff(
  tx: Database,
  handoff: Pick<HandoffRow, "id" | "state" | "receiverSessionId">,
  to:
    | {
        state: "working";
        receiverSessionId?: NonNullable<HandoffRow["receiverSessionId"]>;
      }
    | { state: "asking" | "held" }
    | { state: "ended"; reason: HandoffEndReason },
): Promise<void> {
  if (!handoffMoveAllowed(handoff.state, to.state)) {
    throw new Error(
      `handoff ${handoff.id} cannot go from ${handoff.state} to ${to.state}`,
    );
  }
  await tx
    .update(agentHandoffs)
    .set({
      state: to.state,
      nextOpenAt: null,
      lookAgainAt: null,
      ...(to.state === "ended"
        ? {
            endedAt: DB_NOW,
            ...keptEnd(to.reason),
            endToldAt:
              to.reason === "giver_stopped" &&
              handoff.receiverSessionId === null
                ? DB_NOW
                : null,
          }
        : { answerTries: 0 }),
      ...(to.state === "working" && to.receiverSessionId !== undefined
        ? { receiverSessionId: to.receiverSessionId, openedAt: DB_NOW }
        : {}),
    })
    .where(eq(agentHandoffs.id, handoff.id));
}

export const endTold = (tx: Database, { id }: Pick<HandoffRow, "id">) =>
  tx
    .update(agentHandoffs)
    .set({ endToldAt: DB_NOW })
    .where(eq(agentHandoffs.id, id));

const CUT = "\n\n[The rest is left out: it was too long.]";

/** Text as it is kept: whole, or cut with a line that says so. */
export function keptText(text: string): string {
  if (text.length <= HANDOFF_TEXT_MAX) return text;
  return `${text.slice(0, HANDOFF_TEXT_MAX - CUT.length).replace(/[\uD800-\uDBFF]$/, "")}${CUT}`;
}

/** What the turn that wrote to the other agent had read. */
export type HandoffRead = {
  sources: HandoffMessageRow["sources"];
  textAuthors: TextAuthor[];
};

export function onceEachAuthor(authors: readonly TextAuthor[]): TextAuthor[] {
  return [
    ...new Map(authors.map((one) => [JSON.stringify(one), one])).values(),
  ];
}

/**
 * What a session had read by a turn of it: that turn's posts, which hold
 * those of the turns before, and everyone whose words any of them was given
 * or took along (taken-along.ts), those who asked for them too.
 */
export async function readInSession(
  tx: Database,
  sessionId: string,
  throughTurn: number,
): Promise<HandoffRead> {
  const rows = await tx
    .select({
      sequence: turns.sequence,
      sources: turns.sources,
      textAuthors: turns.textAuthors,
      requesterKind: turns.requesterKind,
      requesterId: turns.requesterId,
      requesterAuth: turns.requesterAuth,
    })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, sessionId),
        or(
          lte(turns.sequence, throughTurn),
          lte(turns.takenAlongBy, throughTurn),
        ),
      ),
    )
    .orderBy(desc(turns.sequence));
  return {
    sources:
      rows.find(({ sequence }) => sequence <= throughTurn)?.sources ?? null,
    textAuthors: onceEachAuthor([
      ...rows.flatMap(({ textAuthors }) => textAuthorsOf(textAuthors ?? null)),
      ...(await askersOf(tx, rows)),
    ]),
  };
}

export async function readByGiver(
  tx: Database,
  giver: HandoffGiver,
): Promise<HandoffRead> {
  return giver.at === "session"
    ? readInSession(tx, giver.sessionId, giver.turnSequence)
    : {
        sources: giver.sources as HandoffMessageRow["sources"],
        textAuthors: onceEachAuthor(giver.textAuthors),
      };
}

/** Whether the writing is there already: its turn ran again. */
export async function alreadyWritten(
  tx: Database,
  handoffId: HandoffId,
  writtenKey: string,
): Promise<boolean> {
  const [row] = await tx
    .select({ id: handoffMessages.id })
    .from(handoffMessages)
    .where(
      and(
        eq(handoffMessages.handoffId, handoffId),
        eq(handoffMessages.writtenKey, writtenKey),
      ),
    );
  return row !== undefined;
}

/** Writes the next message of a held handoff. */
export async function writeMessage(
  tx: Database,
  handoffId: HandoffId,
  input: {
    kind: HandoffMessageKind;
    writtenKey: string;
    text: string;
    read: HandoffRead;
  },
): Promise<void> {
  const [last] = await tx
    .select({ sequence: max(handoffMessages.sequence) })
    .from(handoffMessages)
    .where(eq(handoffMessages.handoffId, handoffId));
  await tx.insert(handoffMessages).values({
    handoffId,
    sequence: (last?.sequence ?? 0) + 1,
    kind: input.kind,
    writtenKey: input.writtenKey,
    body: keptText(input.text),
    sources: input.read.sources,
    textAuthors: input.read.textAuthors,
    createdAt: DB_NOW,
  });
}

/** The giver's message of that kind no session has taken yet, or null. */
export async function untakenMessage(
  tx: Database,
  handoffId: HandoffId,
  kind: Extract<HandoffMessageKind, "request" | "answer">,
): Promise<HandoffMessageRow | null> {
  const [row] = await tx
    .select()
    .from(handoffMessages)
    .where(
      and(
        eq(handoffMessages.handoffId, handoffId),
        eq(handoffMessages.kind, kind),
        isNull(handoffMessages.deliveredAt),
      ),
    );
  return row ?? null;
}

/**
 * Notes that somebody other than the asker was told that the question waits
 * for the asker; true the first time of each question.
 */
export async function awaitAsker(
  tx: Database,
  handoffId: HandoffId,
  giver: HandoffGiver,
): Promise<boolean> {
  const [question] = await tx
    .select({
      id: handoffMessages.id,
      awaitedAt: handoffMessages.askerAwaitedAt,
    })
    .from(handoffMessages)
    .where(
      and(
        eq(handoffMessages.handoffId, handoffId),
        eq(handoffMessages.kind, "question"),
      ),
    )
    .orderBy(desc(handoffMessages.sequence))
    .limit(1);
  if (question === undefined || question.awaitedAt !== null) return false;
  await tx
    .update(handoffMessages)
    .set({
      askerAwaitedAt: DB_NOW,
      askerAwaitedTurnId: giver.at === "conversation" ? giver.turnId : null,
    })
    .where(eq(handoffMessages.id, question.id));
  return true;
}

export async function markTaken(
  tx: Database,
  message: Pick<HandoffMessageRow, "id">,
): Promise<void> {
  await tx
    .update(handoffMessages)
    .set({ deliveredAt: DB_NOW })
    .where(eq(handoffMessages.id, message.id));
}
