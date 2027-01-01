import type { RequesterAuth, SurfaceKind } from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { turns } from "../schema.ts";
import { enqueueWithin } from "./enqueue.ts";
import type { TurnGiven, TurnPlace } from "./input-participation.ts";
import { newTurnQueue, turnPersonFlags } from "./queue-keys.ts";
import type { WebAddressBox } from "./web-address-key.ts";
import { keepSentAddresses } from "./web-addresses.ts";

export async function insertQueuedTurn(
  tx: Database,
  box: WebAddressBox,
  input: {
    callerChannel?: string | null;
    callerLimitDigest?: string | null;
    sessionId: string;
    sequence: number;
    message: string;
    actorId: string | null;
    channel: SurfaceKind | null;
    place: TurnPlace | null;
    traceContext?: string | null;
    timeZone?: string | null;
    usageBasis?: string | null;
    usageTeamId?: string | null;
    requesterKind?: string | null;
    requesterId?: string | null;
    requesterAuth?: RequesterAuth | null;
    given: TurnGiven;
    /** That of the lost turn this one continues; else `given` says it. */
    ownMessageLength?: number | null;
    /** The lost turn this one continues, whose input it already is. */
    continues?: number;
    /** The turn whose handed-on work came back, which this one tells of. */
    toldFor?: number | null;
    handedOn: boolean;
  },
) {
  const goesOnWith = input.continues ?? input.toldFor ?? null;
  // now() is the transaction start, which can precede a competing append
  // that won the session lock first; clock_timestamp() keeps created_at
  // ordered like sequence.
  const [turn] = await tx
    .insert(turns)
    .values({
      sessionId: input.sessionId,
      sequence: input.sequence,
      message: input.message,
      status: "queued",
      createdAt: sql`clock_timestamp()`,
      actorId: input.actorId,
      channel: input.channel,
      slackMessage: input.place,
      traceContext: input.traceContext ?? null,
      timeZone: input.timeZone ?? null,
      usageBasis: input.usageBasis ?? null,
      usageTeamId: input.usageTeamId ?? null,
      requesterKind: input.requesterKind ?? null,
      requesterId: input.requesterId ?? null,
      requesterAuth: input.requesterAuth ?? null,
      callerChannel: input.callerChannel ?? null,
      callerLimitDigest: input.callerLimitDigest ?? null,
      // Decided now: the lost turn's input is this turn's own.
      ...(input.continues === undefined
        ? {}
        : {
            prependedTurn: input.continues,
            prependSkipReason: "continuation" as const,
          }),
      askedSequence:
        goesOnWith === null
          ? null
          : sql`(SELECT coalesce(w.asked_sequence, w.sequence) FROM turns w
              WHERE w.session_id = ${input.sessionId}::uuid
                AND w.sequence = ${goesOnWith}::int)`,
      sources: input.given.sources,
      textAuthors: input.given.textAuthors,
      talkBefore: input.given.talkBefore ?? null,
      callerUnknown: input.given.callerUnknown === true ? true : null,
      ownMessageLength:
        input.ownMessageLength ?? input.given.ownMessageLength ?? null,
      ...turnPersonFlags(input),
      ...(await newTurnQueue(tx, input)),
    })
    .returning({ id: turns.id });
  if (!turn) throw new Error("Failed to insert turn");
  // A person's routine says what they wrote, or started as it was shown them.
  const writerId = turnPersonFlags(input).sentByPerson
    ? input.requesterId
    : input.requesterAuth?.method === "person_routine"
      ? input.requesterAuth.root.requester_id
      : null;
  await keepSentAddresses(
    tx,
    box,
    { sessionId: input.sessionId, requesterId: writerId ?? null },
    [input.message],
  );
  await enqueueWithin(tx, {
    sessionId: input.sessionId,
    turnId: turn.id,
    payload: { message: input.message },
  });
}

/** What a turn is given, with who wrote what another agent passed on in it. */
export const withAuthors = (
  given: TurnGiven,
  authors: TurnGiven["textAuthors"] = [],
): TurnGiven => ({ ...given, textAuthors: [...given.textAuthors, ...authors] });
