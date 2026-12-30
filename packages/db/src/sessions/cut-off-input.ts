import {
  BEFORE_INPUT_TURN_REASONS,
  CUT_OFF_TURN_REASONS,
  isCutOffTurnReason,
  stoppedBackgroundCommands,
  TURN_EMERGENCY_STOPPED_REASON,
  type UnconfirmedWork,
} from "@werft-ai/contracts";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  isNotNull,
  lt,
  lte,
  ne,
  or,
  sql,
} from "drizzle-orm";
import { followUpFact } from "../action/index.ts";
import type { Database } from "../queries.ts";
import { attempts, events, sessionEndings, turns } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { routineTurnClosed } from "./attempt-requesters.ts";
import { contextCoverage } from "./context-gap.ts";
import {
  cutRequestAfterRetrySince,
  cutRequestTokenHeld,
  cutRequestTrace,
} from "./cut-turn-trace.ts";
import { confirmedOf, namedWork, unconfirmedOf } from "./ending-rows.ts";
import type { SessionRow } from "./fence.ts";
import { lastTurnErrorLine } from "./last-turn-error.ts";
import type { QuotedWork } from "./next-turn.ts";
import { hasRestorePoint } from "./pause-policy.ts";
import type { PrependSkipReason } from "./prepend-skip-reasons.ts";
import { type CutOffBehind, readCutOffBehind } from "./put-first.ts";
import { personWaitsOnTurn } from "./queue-keys.ts";
import { byEmergencyStop } from "./saved-point.ts";
import { type StoppedBy, turnStoppedBy } from "./session-rest.ts";
import {
  lostWakeupLine,
  pendingWakeups,
  WAKEUP_NOTICE,
} from "./session-wakeups.ts";
import type { SessionSourceParticipation } from "./source-participation.ts";
import { notBeforeInput } from "./status-sets.ts";
import { startsOverFrom } from "./stopped-before-answer.ts";

/** The line before a cut-off turn's input, in the turn after it. Why it was
 * cut off is `lastTurnErrorLine`'s to say, here and below. */
export const CUT_OFF_INPUT_LINE = "The request that was not finished:";

/** The same of several, NEXT_REQUEST_LINE between two of them. */
export const CUT_OFF_INPUTS_LINE =
  "The requests that were not finished, oldest first:";

/** The same where a person refused a call of that turn before it was cut off:
 * the refusal stopped it, and it is there to be known, not to be done. */
export const DENIED_INPUT_LINE =
  "The request before this one was stopped when a call of it was refused. Do not take it up again unless the new request asks for it. It was:";
export const DENIED_INPUTS_LINE =
  "The requests before this one were stopped when a call was refused. Do not take them up again unless the new request asks for it. They were, oldest first:";

/** The same where a stop of that turn was asked for. */
export const STOPPED_INPUT_LINE =
  "The request before this one was stopped. Do not take it up again unless the new request asks for it. It was:";
export const STOPPED_INPUTS_LINE =
  "The requests before this one were stopped. Do not take them up again unless the new request asks for it. They were, oldest first:";

/** The first line of a turn that starts a session over which stopped before
 * its first answer. */
export const START_OVER_LINE =
  "You start over without the context of an earlier attempt in this conversation, which gave no answer. Read the conversation so far, such as the thread this message came from, before you answer. The earlier request is not run again: do what the new one asks.";

/** After it, when what the earlier attempt did outside is not known. */
export const OUTSIDE_UNKNOWN_LINE =
  "Whether the earlier attempt already did something outside, such as a push, a pull request or a tool call that changes something, is not known. Before you do any of the same work, check whether it is already done.";

/** The line between a cut-off turn's input and the turn's own. */
export const NEW_REQUEST_LINE = "The new request:";

/**
 * The line a turn's input starts with when the background work the session had
 * left running was stopped before it: by an idle worker, or with a turn a
 * person stopped. Command names only.
 */
export function stoppedBackgroundLine(
  commands: readonly string[],
  onNewWorker = false,
): string {
  const named = commands.length === 0 ? "" : `: ${commands.join(", ")}`;
  const stopped = `The background work this session had left running was stopped after the last turn${named}.`;
  // NEW_WORKER_LINE, said ahead of it, already asks for it to be started.
  return onNewWorker
    ? stopped
    : `${stopped} Start it again if it is still needed.`;
}

/**
 * The line before the first input a new worker takes of a session another one
 * ran: its checkpoint restores the workspace folder and no process. Ignored
 * paths in the folder are the worker's to name (unrestored-input.ts).
 */
export const NEW_WORKER_LINE =
  "This session goes on in a new machine. Files outside the workspace folder (your home folder, /tmp) and the programs that were running are not there any more: make or start them again if you need them.";

/**
 * What goes before the first input a new worker takes of a session whose last
 * worker went without its last save: the engine has no memory of that work.
 * Unlike a cut-off request it was done, so it is not asked for again.
 */
export function unsavedWorkLine(everSaved: boolean): string {
  const back = everSaved
    ? "The work after this session's last save was finished but could not be saved: the conversation and the workspace folder are back as they were at that save."
    : "This session's work so far was finished but could not be saved: the conversation starts over. The workspace folder may still hold files and branches from that work, so check what is there first.";
  return `${back} What it did outside the workspace (pushes, messages, changes in other systems) still stands, so look there before you do any of it again.`;
}

/**
 * The same of a session whose worker was cut off, which goes on from its last
 * save: some of that work may not have been finished.
 */
export const WENT_ON_LINE =
  "This session goes on from its last save: the conversation and the workspace folder are back as they were at that save, and the files changed after it are gone. No request made after that save is run again by itself. What was done outside the workspace since (pushes, messages, changes in other systems) still stands, so look there before you do any of it again.";

/**
 * The same of a session an emergency stop cut off before that work was saved,
 * with why.
 */
export function stoppedUnsavedLine(everSaved: boolean): string {
  const stop = "An emergency stop cut this session off";
  return everSaved
    ? `${stop} before the work after its last save was saved. ${WENT_ON_LINE}`
    : `${stop} before any of its work was saved: the conversation starts over. The workspace folder may still hold files and branches from that work, so check what is there first. No request made before the stop is run again by itself. What was done outside the workspace (pushes, messages, changes in other systems) still stands, so look there before you do any of it again.`;
}

/** Before the list of what that cut-off work was doing outside. */
export const UNCONFIRMED_LINE =
  "Nobody could confirm whether this was done before the cut-off:";

/** After it. */
export const CHECK_UNCONFIRMED_LINE =
  "Before you do any of these again, look outside whether it is already done. Where you have no way to look, ask the person once before you do it again.";

/** Between those lines and what was asked for in that work, oldest first. */
export const UNSAVED_REQUEST_LINE =
  "What was asked for in that work, oldest first:";

/** Between two of those requests. */
export const NEXT_REQUEST_LINE = "---";

/** Before the input of a cut-off turn that is not run again, as it may have
 * done something outside. */
export const LEFT_TRACE_LINE =
  "The request that was not finished. It may already have done something outside, such as a push or a tool call that changes something, so it is not run again by itself; where you have no way to look whether something is done, ask the person once:";

/** The same of several cut off one after another, NEXT_REQUEST_LINE between
 * two of them. */
export const LEFT_TRACES_LINE =
  "The requests that were not finished, oldest first. They may already have done something outside, such as a push or a tool call that changes something, so they are not run again by themselves; where you have no way to look whether something is done, ask the person once:";

const LOOK_OUTSIDE_FIRST =
  "a push or a tool call that changes something may already have been done outside, so look first.";

/** The same where that turn was stopped, by itself or by a refusal: there to be
 * known, not to be done. */
export const STOPPED_TRACE_LINE = `The request before this one was stopped. Do not take it up again unless the new request asks for it; then ${LOOK_OUTSIDE_FIRST} It was:`;
export const STOPPED_TRACES_LINE = `The requests before this one were stopped. Do not take them up again unless the new request asks for it; then ${LOOK_OUTSIDE_FIRST} They were, oldest first:`;
export const DENIED_TRACE_LINE = `The request before this one was stopped when a call of it was refused. Do not take it up again unless the new request asks for it; then ${LOOK_OUTSIDE_FIRST} It was:`;
export const DENIED_TRACES_LINE = `The requests before this one were stopped when a call was refused. Do not take them up again unless the new request asks for it; then ${LOOK_OUTSIDE_FIRST} They were, oldest first:`;

/** Before the input of a cut-off turn a person asked to go on with, as it may
 * have done something outside. */
export const CONTINUED_TRACE_LINE =
  "The person asked you to go on with the request that was not finished. It may already have done something outside, such as a push or a tool call that changes something; where you have no way to look whether something is done, ask the person once. The request:";

/** Before the list of what that cut-off work is known to have done outside. */
export const CONFIRMED_LINE =
  "This was confirmed as done before the cut-off, so do not do it again:";

/** Stands for a cut-off request whose message was edited since: neither text. */
export const EDITED_INPUT_LINE =
  "The message of the request that was not finished was edited after that, so it is left out here. If you need it, ask the person who wrote it again.";

// How far back from the newest event of the notice's attempt it is looked
// for. Only what the engine says while the exiting worker waits for it to
// settle follows the notice, and that wait is a minute at most.
const STOPPED_BACKGROUND_LOOKBACK = 2_000;

type TurnInputRow = Pick<typeof turns.$inferSelect, "message" | "sources">;
type DeliveredTurn = Pick<
  typeof turns.$inferSelect,
  | "id"
  | "sessionId"
  | "sequence"
  | "prependedTurn"
  | "prependSkipReason"
  | "deliveryStartedAt"
> &
  TurnInputRow;

/** What reads a turn's input from where it came, from the surface's part. */
export type InputSources = Pick<
  SessionSourceParticipation,
  "lockedDeletedSource" | "directSourceEditedSince" | "inputReadable"
>;

/**
 * A turn's input as the engine is given it, read where the turn keeps it:
 * today the turn row's text. Null when the web input it came from can no
 * longer be read where that input is kept.
 */
export async function turnInputText(
  tx: Database,
  turn: TurnInputRow,
  sources: Pick<InputSources, "inputReadable">,
): Promise<string | null> {
  if (!(await sources.inputReadable(tx, turn.sources))) return null;
  // Turns queued before the follow-up wording became facts still hold the
  // old text; only a message equal to it is rewritten.
  return followUpFact(turn.message);
}

/**
 * The input handed to the worker for a turn: its own, with the input of the
 * cut-off turn right before it (its worker's lost lease, or its worker
 * gone) put first, and before that what that one had been handed first in its
 * turn (put-first.ts), which a run of a cut-off turn again is handed too. A turn an
 * emergency stop cut off is never put first, nor one that left a trace of
 * reaching outside: what goes on from it is a person's continuation, so the
 * skip is recorded instead. One the guest setting keeps from running is
 * passed over for the one before it, as the setting is when this turn starts.
 * That input came after the last checkpoint the turn starts from, so the engine would
 * not have it otherwise. The first delivery's decision is recorded on the
 * turn (recordCutOff); a redelivery reads the record and never adds it
 * twice.
 */
export async function deliveredTurnInput(
  tx: Database,
  input: {
    turn: DeliveredTurn;
    attemptId: string;
    workspaceId: string | null;
    redelivery: boolean;
    unsaved?: UnsavedWork | null;
  },
  sources: InputSources,
): Promise<DeliveredInput> {
  const own =
    (await turnInputText(tx, input.turn, sources)) ??
    followUpFact(input.turn.message);
  const over = await startsOverFrom(
    tx,
    input.turn.sessionId,
    input.turn.sequence,
  );
  const record = await cutOffRecord(
    tx,
    { ...input, leftBehind: over?.sequence ?? null },
    sources,
  );
  const first = record ?? input.turn;
  const behind = await readCutOffBehind(tx, input.turn.sessionId, first);
  const { given, edited, stoppedBy } = await inputsPutFirst(
    tx,
    input,
    behind,
    sources,
  );
  const stopped = await stoppedBackground(tx, input.turn);
  const lost = await lostWakeups(tx, input.turn);
  const moved = await onNewWorker(tx, input.turn, input.attemptId);
  const unsaved =
    moved && input.unsaved
      ? await unsavedWork(
          tx,
          input.turn,
          { ...input, putFirst: given.map(({ sequence }) => sequence) },
          input.unsaved,
          sources,
        )
      : null;
  const leftTrace: GivenInput[] = [];
  for (const { sequence, skipped, traced } of [...behind].reverse()) {
    if (!traced || !(skipped === null || skipped === "left_trace")) continue;
    // What a session started over left behind is told of by its own line.
    if (over !== null && sequence <= over.sequence) continue;
    // One that work's own lines quote is not quoted twice.
    if (unsaved !== null && sequence <= unsaved.through) continue;
    const { turn, workspaceId } = input;
    const text = await requestOf(tx, turn, sequence, workspaceId, sources);
    if (text === null) continue;
    const by = stoppedBy.get(sequence) ?? null;
    leftTrace.push({ sequence, text, stoppedBy: by });
  }
  const quoted = unsaved?.quotes === true || leftTrace.length > 0;
  const continuesTrace =
    first.prependSkipReason === "continuation" &&
    first.prependedTurn !== null &&
    (await mayHaveReached(tx, {
      sessionId: input.turn.sessionId,
      sequence: first.prependedTurn,
    }));
  const before = [
    ...(edited ? [EDITED_INPUT_LINE] : []),
    // Taken up again with the request that had been handed them.
    ...(continuesTrace ? [] : quotedUnder(GIVEN_LINES, given)),
  ];
  const message = [
    ...before,
    ...(continuesTrace
      ? [
          CONTINUED_TRACE_LINE,
          [...given.map(({ text }) => text), own].join(
            `\n\n${NEXT_REQUEST_LINE}\n\n`,
          ),
        ]
      : before.length > 0 || quoted
        ? [NEW_REQUEST_LINE, own]
        : [own]),
  ].join("\n\n");
  const failed = await lastTurnErrorLine(tx, input.turn);
  const lines = [
    ...(failed === null ? [] : [failed]),
    ...(unsaved === null ? [] : [unsaved.text]),
    ...quotedUnder(LEFT_TRACE_LINES, leftTrace),
    ...(over === null ? [] : [START_OVER_LINE]),
    ...(over?.outsideUnknown ? [OUTSIDE_UNKNOWN_LINE] : []),
    ...(moved ? [NEW_WORKER_LINE] : []),
    ...(lost.length === 0 ? [] : [lostWakeupLine(lost)]),
    ...(stopped === null ? [] : [stoppedBackgroundLine(stopped, moved)]),
  ];
  return {
    message: [...lines, message].join("\n\n"),
    record,
    putFirst:
      record === null
        ? null
        : ([...given, ...leftTrace]
            .map(({ sequence }) => sequence)
            .sort((a, b) => b - a)[0] ?? null),
    quoted:
      unsaved?.quotes === true && input.unsaved
        ? { after: input.unsaved.after, through: input.unsaved.turn }
        : null,
  };
}

/** An input put before a turn's own, and whether it is only to be known. */
type GivenInput = { sequence: number; text: string; stoppedBy: StoppedBy };

const GIVEN_LINES = {
  cut: [CUT_OFF_INPUT_LINE, CUT_OFF_INPUTS_LINE],
  denied: [DENIED_INPUT_LINE, DENIED_INPUTS_LINE],
  stopped: [STOPPED_INPUT_LINE, STOPPED_INPUTS_LINE],
} as const;

const LEFT_TRACE_LINES = {
  cut: [LEFT_TRACE_LINE, LEFT_TRACES_LINE],
  denied: [DENIED_TRACE_LINE, DENIED_TRACES_LINE],
  stopped: [STOPPED_TRACE_LINE, STOPPED_TRACES_LINE],
} as const;

/** Those inputs, oldest first, each run of one kind under its line. */
function quotedUnder(
  lines: typeof GIVEN_LINES | typeof LEFT_TRACE_LINES,
  given: readonly GivenInput[],
): string[] {
  const runs: { kind: keyof typeof GIVEN_LINES; texts: string[] }[] = [];
  for (const { text, stoppedBy } of given) {
    const kind = stoppedBy ?? "cut";
    const last = runs.at(-1);
    if (last?.kind === kind) last.texts.push(text);
    else runs.push({ kind, texts: [text] });
  }
  return runs.flatMap(({ kind, texts }) => [
    lines[kind][texts.length === 1 ? 0 : 1],
    texts.join(`\n\n${NEXT_REQUEST_LINE}\n\n`),
  ]);
}

/**
 * The inputs of the cut-off turns behind a turn that go before its own, oldest
 * first, as each can be read now: one deleted since is left out, and of one
 * edited since the engine is told so. What was handed to a turn that was then
 * stopped was stopped with it, whatever became of that turn's own words:
 * `stoppedBy` has what stopped each turn behind.
 */
async function inputsPutFirst(
  tx: Database,
  { turn, workspaceId }: { turn: DeliveredTurn; workspaceId: string | null },
  behind: readonly CutOffBehind[],
  sources: InputSources,
): Promise<{
  given: GivenInput[];
  edited: boolean;
  stoppedBy: ReadonlyMap<number, StoppedBy>;
}> {
  const given: GivenInput[] = [];
  const stopped = new Map<number, StoppedBy>();
  let edited = false;
  let stoppedBy: StoppedBy = null;
  for (const { sequence, skipped, traced } of behind) {
    if (skipped === "edited_source") edited = true;
    const { sessionId } = turn;
    stoppedBy = (await turnStoppedBy(tx, { sessionId, sequence })) ?? stoppedBy;
    stopped.set(sequence, stoppedBy);
    if (skipped !== null || traced) continue;
    const [cut] = await tx
      .select({
        sessionId: turns.sessionId,
        sequence: turns.sequence,
        message: turns.message,
        sources: turns.sources,
        requesterKind: turns.requesterKind,
        requesterId: turns.requesterId,
        requesterAuth: turns.requesterAuth,
      })
      .from(turns)
      .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, sequence)));
    if (cut === undefined) continue;
    if (
      workspaceId !== null &&
      (await routineTurnClosed(tx, workspaceId, cut))
    ) {
      continue;
    }
    // Deleted or edited since it was first handed out: what was given then
    // stays given, but it is not given again.
    const read = await readCutOff(tx, cut, workspaceId, sources);
    if ("text" in read) given.push({ sequence, text: read.text, stoppedBy });
    else if (read.skip === "edited_source") edited = true;
  }
  return { given: given.reverse(), edited, stoppedBy: stopped };
}

/** The work a session goes on without: what comes after the turn `after` that
 * its last save holds, through `turn`; and whether there is such a save. */
export type UnsavedWork = { after: number; turn: number; everSaved: boolean };

/**
 * The work the engine restored for this session does not have, when a worker
 * went without its last save: null once a later checkpoint or a start afresh
 * settled it.
 */
export async function workLeftUnsaved(
  tx: Database,
  session: SessionRow,
): Promise<UnsavedWork | null> {
  const turn = session.unsavedTurnSequence;
  const reset = session.contextResetTurnSequence ?? 0;
  if (turn === null || turn <= reset) return null;
  const saved = (await contextCoverage(tx, session)).checkpointedTurn ?? 0;
  if (turn > saved) {
    return {
      after: Math.max(saved, reset),
      turn,
      everSaved: hasRestorePoint(session),
    };
  }
  // A save that holds the cut turn itself still leaves what it did outside
  // to be told.
  const at = { after: turn - 1, turn, everSaved: true };
  return turn === saved && (await cutOffWork(tx, session.id, at)) !== null
    ? at
    : null;
}

/**
 * What the new worker is told of that work: all a person asked for in it, and
 * its last request whoever made it, where that can still be read. A message
 * edited or deleted since is only left out: the work was done on it, and
 * nobody is to be asked for it again. So are one an emergency stop cut off,
 * which only a person's [Continue] gives again, and those the turn's own input
 * puts first (`putFirst`). Of a session that was cut off, also what it was doing
 * outside that nobody could confirm.
 */
async function unsavedWork(
  tx: Database,
  turn: DeliveredTurn,
  input: { workspaceId: string | null; putFirst: readonly number[] },
  unsaved: UnsavedWork,
  sources: InputSources,
): Promise<{ text: string; quotes: boolean; through: number }> {
  const asked = await tx
    .select({
      sessionId: turns.sessionId,
      sequence: turns.sequence,
      message: turns.message,
      sources: turns.sources,
      prependedTurn: turns.prependedTurn,
      prependSkipReason: turns.prependSkipReason,
    })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, turn.sessionId),
        gt(turns.sequence, unsaved.after),
        lte(turns.sequence, unsaved.turn),
        isNotNull(turns.deliveryStartedAt),
        ne(turns.status, "cancelled"),
        sql`${turns.terminalReason} IS DISTINCT FROM ${TURN_EMERGENCY_STOPPED_REASON}`,
        or(personWaitsOnTurn, eq(turns.sequence, unsaved.turn)),
      ),
    )
    .orderBy(asc(turns.sequence));
  const requests: string[] = [];
  for (const { prependedTurn, prependSkipReason, ...one } of asked) {
    // A run of an earlier turn's input again has the same text.
    const again =
      (prependSkipReason === "continuation" || prependSkipReason === "retry") &&
      asked.some(({ sequence }) => sequence === prependedTurn);
    if (again || input.putFirst.includes(one.sequence)) continue;
    const read = await readCutOff(tx, one, input.workspaceId, sources);
    if ("text" in read) requests.push(read.text);
  }
  const cut = await cutOffWork(tx, turn.sessionId, unsaved);
  const [stop] = rowsOf(
    await tx.execute(sql`
      SELECT 1 FROM session_endings se JOIN turns gone ON gone.id = se.turn_id
      WHERE se.session_id = ${turn.sessionId}::uuid
        AND gone.sequence = ${unsaved.turn} AND ${byEmergencyStop("se")}
      LIMIT 1`),
  );
  const line = [
    stop !== undefined
      ? stoppedUnsavedLine(unsaved.everSaved)
      : cut === null
        ? unsavedWorkLine(unsaved.everSaved)
        : WENT_ON_LINE,
    ...(cut === null || cut.done.length === 0
      ? []
      : [CONFIRMED_LINE, ...cut.done.map((item) => `- ${item}`)]),
    ...(cut === null || cut.unconfirmed.length === 0
      ? []
      : [
          UNCONFIRMED_LINE,
          ...cut.unconfirmed.map((item) => `- ${item}`),
          CHECK_UNCONFIRMED_LINE,
        ]),
  ].join("\n");
  return {
    text:
      requests.length === 0
        ? line
        : `${line}\n${UNSAVED_REQUEST_LINE}\n\n${requests.join(`\n\n${NEXT_REQUEST_LINE}\n\n`)}`,
    quotes: requests.length > 0,
    through: unsaved.turn,
  };
}

/** Names of a request or a branch are data: one line each, quoted. */
const workItem = (item: UnconfirmedWork): string =>
  item.kind === "push"
    ? `a push of ${JSON.stringify(item.branch)} to the repository ${JSON.stringify(item.repository)}`
    : item.kind === "tool"
      ? `a call of the tool ${JSON.stringify(item.tool)} of the MCP server ${JSON.stringify(item.server)}`
      : "a request sent to an outside address";

/**
 * What the cuts in that work did outside and what they left unconfirmed, each
 * once and never the same words in both; null when no cut was in it (its
 * worker went by itself).
 */
async function cutOffWork(
  tx: Database,
  sessionId: string,
  { after, turn }: UnsavedWork,
): Promise<{ done: string[]; unconfirmed: string[] } | null> {
  const cuts = await tx
    .select({ work: sessionEndings.work })
    .from(sessionEndings)
    .innerJoin(turns, eq(turns.id, sessionEndings.turnId))
    .where(
      and(
        eq(sessionEndings.sessionId, sessionId),
        isNotNull(sessionEndings.savedAt),
        isNotNull(sessionEndings.continuedAt),
        gt(turns.sequence, after),
        lte(turns.sequence, turn),
      ),
    )
    .orderBy(asc(sessionEndings.createdAt));
  if (cuts.length === 0) return null;
  const said = async (of: typeof unconfirmedOf) => {
    const work = cuts.flatMap(({ work }) => of(work));
    return new Set((await namedWork(tx, work)).map(workItem));
  };
  const unconfirmed = await said(unconfirmedOf);
  const done = await said(confirmedOf);
  return {
    done: [...done].filter((item) => !unconfirmed.has(item)),
    unconfirmed: [...unconfirmed],
  };
}

/**
 * Whether a run of cut-off turn `at`'s request reached outside, or may have
 * with nothing to say so: one begun while an older release's calls went
 * unmarked, or on an attempt whose calls may have gone out without its token.
 */
const mayHaveReached = async (tx: Database, at: CutOffTurn): Promise<boolean> =>
  (await cutRequestTrace(tx, at)) !== null ||
  !(await cutRequestAfterRetrySince(tx, at)) ||
  !(await cutRequestTokenHeld(tx, at));

/** The input of the session's turn `sequence`, or null where it is not to be
 * read any more. */
async function requestOf(
  tx: Database,
  turn: DeliveredTurn,
  sequence: number,
  workspaceId: string | null,
  sources: InputSources,
): Promise<string | null> {
  const [of] = await tx
    .select({
      sessionId: turns.sessionId,
      sequence: turns.sequence,
      message: turns.message,
      sources: turns.sources,
    })
    .from(turns)
    .where(
      and(eq(turns.sessionId, turn.sessionId), eq(turns.sequence, sequence)),
    );
  const read = of && (await readCutOff(tx, of, workspaceId, sources));
  return read !== undefined && "text" in read ? read.text : null;
}

/**
 * Whether the input handed to an engine right before this one was another
 * attempt's, so another worker's: an attempt is one worker's, and takes no
 * other's files or processes. In the order inputs went out, so it says the
 * same on every delivery and only for the first turn of the new worker.
 */
async function onNewWorker(
  tx: Database,
  turn: DeliveredTurn,
  attemptId: string,
): Promise<boolean> {
  const [before] = await tx
    .select({ attemptId: turns.attemptId })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, turn.sessionId),
        isNotNull(turns.deliveryStartedAt),
        turn.deliveryStartedAt === null
          ? undefined
          : lt(turns.deliveryStartedAt, turn.deliveryStartedAt),
        notBeforeInput,
      ),
    )
    .orderBy(desc(turns.deliveryStartedAt))
    .limit(1);
  return before !== undefined && before.attemptId !== attemptId;
}

/**
 * The wakeups the engine before this turn's had set and never ran, when this
 * turn is the first a new attempt takes: they lived in the engine's process
 * and went with it, told dropped or not. Read from the stored notices, so
 * every delivery of the turn says the same; a later turn of the same attempt
 * says nothing.
 */
async function lostWakeups(
  tx: Database,
  turn: DeliveredTurn,
): Promise<string[]> {
  const [before] = await tx
    .select({ attemptId: turns.attemptId })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, turn.sessionId),
        lt(turns.sequence, turn.sequence),
        isNotNull(turns.deliveryStartedAt),
        ne(turns.status, "cancelled"),
      ),
    )
    .orderBy(desc(turns.sequence))
    .limit(1);
  if (before?.attemptId == null) return [];
  const [latest] = await tx
    .select({ id: attempts.id })
    .from(attempts)
    .where(eq(attempts.sessionId, turn.sessionId))
    .orderBy(desc(attempts.startedAt))
    .limit(1);
  if (latest === undefined || latest.id === before.attemptId) return [];
  const notices = await tx
    .select({ payload: events.payload })
    .from(events)
    .where(
      and(
        eq(events.sessionId, turn.sessionId),
        eq(events.attemptId, before.attemptId),
        WAKEUP_NOTICE,
      ),
    )
    .orderBy(asc(events.id));
  return pendingWakeups(
    notices.map((row) => row.payload),
    false,
  );
}

/**
 * The commands an idle worker stopped after the last turn before this one
 * that was neither cut off nor cancelled, or null: the engine restored for
 * this turn would otherwise go on as if they were still running. Read from
 * the stored notice, so every delivery of the turn says the same.
 */
async function stoppedBackground(
  tx: Database,
  turn: DeliveredTurn,
): Promise<string[] | null> {
  const [before] = await tx
    .select({ id: turns.id, attemptId: turns.attemptId })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, turn.sessionId),
        lt(turns.sequence, turn.sequence),
        isNotNull(turns.deliveryStartedAt),
        // One an operator abandoned after it was delivered.
        ne(turns.status, "cancelled"),
        sql`coalesce(${turns.terminalReason}, '') NOT IN (${sql.join(
          [...CUT_OFF_TURN_REASONS, ...BEFORE_INPUT_TURN_REASONS].map(
            (reason) => sql`${reason}`,
          ),
          sql`, `,
        )})`,
      ),
    )
    .orderBy(desc(turns.sequence))
    .limit(1);
  if (before === undefined || before.attemptId === null) return null;
  // By the attempt that ran the turn, whose events the index holds apart:
  // what later turns wrote is neither read nor in the way.
  const recent = tx
    .select({
      type: events.type,
      payload: events.payload,
      turnId: events.turnId,
      sequence: events.sourceSequence,
    })
    .from(events)
    .where(
      and(
        eq(events.sessionId, turn.sessionId),
        eq(events.attemptId, before.attemptId),
        isNotNull(events.sourceSequence),
      ),
    )
    .orderBy(desc(events.sourceSequence))
    .limit(STOPPED_BACKGROUND_LOOKBACK)
    .as("recent");
  const [notice] = await tx
    .select({ payload: recent.payload })
    .from(recent)
    .where(
      and(
        eq(recent.type, "system"),
        eq(recent.turnId, before.id),
        sql`${recent.payload}->>'subtype' = 'background_tasks_stopped'`,
      ),
    )
    .orderBy(desc(recent.sequence))
    .limit(1);
  return notice === undefined
    ? null
    : stoppedBackgroundCommands(notice.payload);
}

/**
 * What a first delivery decided, for the caller to write with the rest of
 * the hand-over: only once the lease is judged again after the source mark
 * locks the decision may have waited on.
 */
export type CutOffRecord = {
  prependedTurn: number;
  prependSkipReason: PrependSkipReason | null;
};
export type DeliveredInput = {
  message: string;
  record: CutOffRecord | null;
  /** The nearest cut-off turn whose input was put first or told, by `record`. */
  putFirst: number | null;
  /** The unsaved work whose requests are quoted. */
  quoted: QuotedWork | null;
};

export async function recordCutOff(
  tx: Database,
  turnRowId: number,
  { record, quoted }: Pick<DeliveredInput, "record" | "quoted">,
): Promise<void> {
  if (record === null && quoted === null) return;
  await tx
    .update(turns)
    .set({
      ...record,
      ...(quoted && {
        quotedAfter: quoted.after,
        quotedThrough: quoted.through,
      }),
    })
    .where(eq(turns.id, turnRowId));
}

/**
 * What a turn keeps of the cut-off turn before it, to be written with its first
 * delivery; null where that is written, or none is put first. Nothing recorded
 * on a redelivery: its first delivery found no cut-off turn to put first, or
 * ran on an image from before the record.
 */
async function cutOffRecord(
  tx: Database,
  input: {
    turn: DeliveredTurn;
    workspaceId: string | null;
    redelivery: boolean;
    leftBehind: number | null;
  },
  sources: InputSources,
): Promise<CutOffRecord | null> {
  return input.turn.prependedTurn !== null || input.redelivery
    ? null
    : firstCutOffRecord(tx, input, sources, input.turn.sequence);
}

/**
 * What a first delivery puts first, of the turns before `before`; of a
 * session started over, those since, and else the turn it left behind.
 */
async function firstCutOffRecord(
  tx: Database,
  input: {
    turn: DeliveredTurn;
    workspaceId: string | null;
    leftBehind: number | null;
  },
  sources: InputSources,
  before: number,
): Promise<CutOffRecord | null> {
  const { turn } = input;
  const [cut] = await tx
    .select({
      id: turns.id,
      sessionId: turns.sessionId,
      sequence: turns.sequence,
      message: turns.message,
      sources: turns.sources,
      terminalReason: turns.terminalReason,
      status: turns.status,
      requesterKind: turns.requesterKind,
      requesterId: turns.requesterId,
      requesterAuth: turns.requesterAuth,
    })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, turn.sessionId),
        lt(turns.sequence, before),
        // One cancelled before it ran (an emergency stop's) is passed over,
        // as is one whose input never reached the engine: what it was handed
        // first never went out either.
        input.leftBehind === null
          ? and(ne(turns.status, "cancelled"), notBeforeInput)
          : or(
              eq(turns.sequence, input.leftBehind),
              and(
                gt(turns.sequence, input.leftBehind),
                ne(turns.status, "cancelled"),
                notBeforeInput,
              ),
            ),
      ),
    )
    .orderBy(desc(turns.sequence))
    .limit(1);
  if (cut === undefined) return null;
  const leftBehind = cut.sequence === input.leftBehind;
  if (
    !leftBehind &&
    (cut.status !== "failed" || !isCutOffTurnReason(cut.terminalReason))
  ) {
    return null;
  }
  if (cut.terminalReason === TURN_EMERGENCY_STOPPED_REASON) {
    return {
      prependedTurn: cut.sequence,
      prependSkipReason: TURN_EMERGENCY_STOPPED_REASON,
    };
  }
  // What reached outside would reach it again: only a person's [Continue]
  // runs that input, as it does a turn the platform does not run again. So
  // does one begun while a control-host of an older release could have let
  // a call out unmarked. Not one left behind: a person wrote after it, and
  // the turn says that what it did outside is not known.
  if (
    !leftBehind &&
    (!(await cutRequestAfterRetrySince(tx, cut)) ||
      (await cutRequestTrace(tx, cut)) !== null)
  ) {
    return { prependedTurn: cut.sequence, prependSkipReason: "left_trace" };
  }
  // One the guest setting keeps from running is passed over; what was cut off
  // before it still goes first. Only after the trace: it may have run that too.
  if (
    input.workspaceId !== null &&
    (await routineTurnClosed(tx, input.workspaceId, cut))
  ) {
    return leftBehind
      ? null
      : firstCutOffRecord(tx, input, sources, cut.sequence);
  }
  const read = await readCutOff(tx, cut, input.workspaceId, sources);
  return {
    prependedTurn: cut.sequence,
    prependSkipReason: "skip" in read ? read.skip : null,
  };
}

type CutOffTurn = { sessionId: string; sequence: number };

/**
 * Whether the message a cut-off turn's input came from was edited in Slack
 * after a turn first took it. A turn that ran another's input again (a
 * [Continue], the platform's own retry) is judged by the turn that input
 * came in with, and that one by the first turn with a message of its own.
 */
export async function cutOffInputEdited(
  tx: Database,
  cut: CutOffTurn & { workspaceId: string },
  sources: Pick<InputSources, "directSourceEditedSince">,
): Promise<boolean> {
  const [origin] = rowsOf<{ sources: unknown; since: string }>(
    await tx.execute(sql`
      WITH RECURSIVE ran AS (
        SELECT sequence, sources, prepended_turn, prepend_skip_reason
        FROM turns
        WHERE session_id = ${cut.sessionId}::uuid AND sequence = ${cut.sequence}
        UNION ALL
        SELECT t.sequence, t.sources, t.prepended_turn, t.prepend_skip_reason
        FROM ran JOIN turns t ON t.session_id = ${cut.sessionId}::uuid
          AND t.sequence = ran.prepended_turn AND t.sequence < ran.sequence
        WHERE ran.prepend_skip_reason IN ('continuation', 'retry')
      )
      SELECT o.sources, (
        SELECT min(t.created_at)::text FROM turns t
        WHERE t.session_id = ${cut.sessionId}::uuid AND (
          t.sequence = o.sequence OR (t.sequence < o.sequence AND EXISTS (
            SELECT 1 FROM jsonb_array_elements(t.sources -> 'direct') a
            JOIN jsonb_array_elements(o.sources -> 'direct') b
              ON a ->> 'team_id' = b ->> 'team_id'
              AND a ->> 'channel_id' = b ->> 'channel_id'
              AND a ->> 'ts' = b ->> 'ts'))
        )) AS since
      FROM (SELECT * FROM ran ORDER BY sequence LIMIT 1) o`),
  );
  return (
    origin !== undefined &&
    (await sources.directSourceEditedSince(tx, {
      workspaceId: cut.workspaceId,
      sources: origin.sources,
      since: origin.since,
    }))
  );
}

/**
 * The cut-off turn's input, unless a direct source of it was deleted (in
 * Slack, by an owner, or at a web input's Slack alias), its message was
 * edited since, or it cannot be read where it is kept. The marks are locked
 * as a turn's insert locks them, to the end of the delivery: a delete under
 * way is waited for and seen.
 */
export async function readCutOff(
  tx: Database,
  cut: TurnInputRow & CutOffTurn,
  workspaceId: string | null,
  sources: InputSources,
): Promise<{ text: string } | { skip: PrependSkipReason }> {
  if (workspaceId !== null) {
    const stored = cut.sources as { direct?: unknown } | null;
    const deleted = await sources.lockedDeletedSource(tx, {
      workspaceId,
      sessionId: null,
      sources: { direct: stored?.direct ?? [], inherited: [] },
      throughTurn: null,
    });
    if (deleted !== null) return { skip: "deleted_source" };
    if (await cutOffInputEdited(tx, { ...cut, workspaceId }, sources)) {
      return { skip: "edited_source" };
    }
  }
  const text = await turnInputText(tx, cut, sources);
  return text === null ? { skip: "unreadable_web_input" } : { text };
}
