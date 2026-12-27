import { randomUUID } from "node:crypto";
import {
  type ApprovalRecord,
  approvalRecordSchema,
  ENDED_ADMISSION_STATES,
  type InputWait,
  PENDING_REQUEST_KIND_VALUES,
  type PendingQuestion,
  type PendingRememberRule,
  type PendingRequest,
  pendingQuestionSchema,
  permissionClassifierSchema,
  presentPendingRequest,
  rememberRuleSchema,
  SETTLED_REQUESTS_MAX,
  type SettledRequest,
  sessionMessageSchema,
  THREAD_POST_REQUEST_TOOL,
  WRITES_TO_AGENT,
  writesToAgent,
} from "@werft-ai/contracts";
import type {
  AnswerRequestInput,
  AnswerRequestResult,
  PendingRequestDisplayReader,
  PendingRequestStore,
  RequestPlace,
} from "@werft-ai/platform";
import {
  isRequestStopReason,
  REQUEST_CANCELLED_BY_DENIAL,
  REQUEST_STOP_REASONS,
  receiptActorOf,
} from "@werft-ai/platform";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  max,
  notInArray,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import type { PgSelect } from "drizzle-orm/pg-core";
import {
  agentsNamedInSessions,
  callerKindOf,
  channelsToAnswer,
  codeChannelPlaces,
  lockApprover,
  lockPreviewFeed,
  lockRequester,
  namedPeople,
  ownerPrivateChannels,
  requestPlace,
  turnPlacesWithoutChannels,
} from "../access-control/index.ts";
import { toolSummaryContext } from "../action/index.ts";
import { agentIdOfRelease, agentNameOfRelease } from "../agents/index.ts";
import {
  findIdempotent,
  lockIdempotencyScope,
  UUID,
} from "../control-shared.ts";
import { DB_NOW, dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  attempts,
  pendingRequests,
  receipts,
  sessions,
  turnContinuations,
  turns,
} from "../schema.ts";
import {
  answerMismatch,
  answerRefusal,
  NOTE_NOT_ACCEPTED,
} from "./answer-refusal.ts";
import { sessionCleanedUp } from "./cleanup-hidden.ts";
import { contextCoverage, contextGap } from "./context-gap.ts";
import { earliestUnknownTurn } from "./control-locks.ts";
import {
  closeParkedGroup,
  continuationMessage,
  parkExpiryOutcome,
} from "./parked-group.ts";
import { hasRestorePoint } from "./pause-policy.ts";
import {
  actionable,
  answerable,
  answerableRequest,
  askerIsLive,
  closedWithWait,
  heldAfterExpiry,
  ranOutBeside,
} from "./pending-status.ts";
import {
  insertAcceptance,
  insertReceipt,
  principalReceipt,
} from "./receipt-writes.ts";
import {
  closeOnDenial,
  type DenialSources,
  stopOnDenial,
} from "./request-denial.ts";
import {
  announceInputWaitEnded,
  inputWaitBefore,
  recordInputWaitStage,
} from "./session-events.ts";
import { sessionIsPrivate } from "./session-projections.ts";
import {
  refuseWithoutSources,
  type SessionSourceParticipation,
} from "./source-participation.ts";
import { callerLimitedRefusal } from "./turn-caller-limit.ts";

const ANSWER = "answer";

type SessionRow = typeof sessions.$inferSelect;

// A turn already carried on is no group a late answer can still close.
async function groupCarriedOn(tx: Database, turnRowId: number) {
  const [carried] = await tx
    .select({ one: sql`1` })
    .from(turnContinuations)
    .where(eq(turnContinuations.parkedTurnId, turnRowId))
    .limit(1);
  return carried !== undefined;
}

type StoredPayload =
  | {
      kind: "permission";
      tool: string;
      input: NonNullable<unknown> | null;
      /** The rules the run offered to keep for the session. */
      remember_offer?: PendingRememberRule[];
      /** Auto mode refused the call; listed as it is. */
      classifier?: unknown;
    }
  | { kind: "question"; questions: PendingQuestion[] };

/**
 * Closes the session's open requests that a worker holds, as its execution
 * goes: nobody can answer them any more. A parked one waits for no worker
 * and stays open. Says which were still waiting rather than already past
 * their expiry, and the turn of each.
 */
export async function closeWorkerRequests(
  tx: Database,
  sessionId: string,
  now: Date,
): Promise<ClosedRequest[]> {
  return tx
    .update(pendingRequests)
    .set({ resolvedAt: now })
    .where(
      and(
        eq(pendingRequests.sessionId, sessionId),
        isNull(pendingRequests.resolvedAt),
        isNull(pendingRequests.parkedAt),
      ),
    )
    .returning({
      requestId: pendingRequests.requestId,
      turnRowId: pendingRequests.turnId,
      waiting: sql<boolean>`${pendingRequests.expiresAt} > statement_timestamp()`,
    });
}

export type ClosedRequest = {
  requestId: string;
  turnRowId: number;
  waiting: boolean;
};

/**
 * Parks what the finalized turn still waits on: every unexpired row its
 * worker has not settled, an answer that came after the worker cut the
 * turn included, since that answer is what resumes it. A row with a parked
 * lifetime takes it in place of its live expiry, and is parked by it: an
 * answer taken before the live expiry still resumes the turn when the
 * finalize comes after it. The group expires together, at the earliest.
 * Returns the parked ids.
 */
export async function parkTurnRequests(
  tx: Database,
  input: { sessionId: string; turnRowId: number; now: Date },
): Promise<string[]> {
  const unsettled = and(
    eq(pendingRequests.sessionId, input.sessionId),
    eq(pendingRequests.turnId, input.turnRowId),
    isNull(pendingRequests.settledAt),
    isNull(pendingRequests.parkedAt),
    gt(
      sql`coalesce(${pendingRequests.parkedExpiresAt}, ${pendingRequests.expiresAt})`,
      input.now,
    ),
  );
  const [group] = await tx
    .select({
      expiresAt:
        sql<Date | null>`min(coalesce(${pendingRequests.parkedExpiresAt}, ${pendingRequests.expiresAt}))`.mapWith(
          pendingRequests.expiresAt,
        ),
    })
    .from(pendingRequests)
    .where(unsettled);
  if (group?.expiresAt == null) return [];
  const parked = await tx
    .update(pendingRequests)
    .set({ parkedAt: input.now, expiresAt: group.expiresAt })
    .where(unsettled)
    .returning({ requestId: pendingRequests.requestId });
  return parked.map((row) => row.requestId).sort();
}

/**
 * The `lost` stage for the waits closeWorkerRequests ended: the question or
 * approval went with its worker unanswered.
 */
export async function recordLostInputWait(
  tx: Database,
  input: {
    sessionId: string;
    closed: ClosedRequest[];
    now: Date;
  },
) {
  const lost = input.closed.filter((request) => request.waiting);
  const turnRowIds = new Set(lost.map((request) => request.turnRowId));
  await recordInputWaitStage(tx, {
    sessionId: input.sessionId,
    stage: "lost",
    requestIds: lost.map((request) => request.requestId),
    turnRowId: turnRowIds.size === 1 ? ([...turnRowIds][0] ?? null) : null,
    now: input.now,
  });
}

/**
 * The execution is gone, so answers it was handed but never acknowledged
 * may or may not have reached their callbacks. Their receipts say unknown,
 * not failed: an approval could have been acted on before the worker died.
 * The rows are closed for good either way. A parked row is not the gone
 * execution's: its answer waits for the turn that resumes it.
 */
export async function abandonUndeliveredAnswers(
  tx: Database,
  sessionId: string,
  now: Date,
) {
  const abandoned = await tx
    .update(pendingRequests)
    .set({ settledAt: now, settledOutcome: "lost" })
    .where(
      and(
        eq(pendingRequests.sessionId, sessionId),
        isNotNull(pendingRequests.answeredAt),
        isNull(pendingRequests.settledAt),
        isNull(pendingRequests.parkedAt),
      ),
    )
    .returning({ receiptId: pendingRequests.answerReceiptId });
  const receiptIds = abandoned.flatMap((row) =>
    row.receiptId === null ? [] : [row.receiptId],
  );
  if (receiptIds.length === 0) return;
  await tx
    .update(receipts)
    .set({
      status: "unknown",
      error: {
        code: "REQUEST_STALE",
        message:
          "the execution ended before confirming the answer reached its request",
      },
      updatedAt: now,
    })
    .where(
      and(inArray(receipts.id, receiptIds), eq(receipts.status, "accepted")),
    );
}

/**
 * A person ended what a parked turn was waiting to resume: its requests,
 * answered or not, settle as cancelled, since no worker is left to say so.
 * An answer given to one did nothing, and its receipt says that.
 */
export async function cancelParkedRequests(
  tx: Database,
  scope: { sessionId: string; turnRowId?: number },
  now: Date,
  error: { code: string; message: string } = {
    code: "REQUEST_STALE",
    message:
      "the parked request was cancelled before its answer resumed the turn",
  },
): Promise<number> {
  const cancelled = await tx
    .update(pendingRequests)
    .set({
      resolvedAt: sql`coalesce(${pendingRequests.resolvedAt}, ${now})`,
      settledAt: now,
      settledOutcome: "cancelled",
    })
    .where(
      and(
        eq(pendingRequests.sessionId, scope.sessionId),
        scope.turnRowId === undefined
          ? undefined
          : eq(pendingRequests.turnId, scope.turnRowId),
        isNotNull(pendingRequests.parkedAt),
        // An expired row is still its group's until the group closes;
        // left as it is, the cancelled group would wait for a resume.
        or(
          isNull(pendingRequests.settledAt),
          eq(pendingRequests.settledOutcome, "expired"),
        ),
      ),
    )
    .returning({ receiptId: pendingRequests.answerReceiptId });
  const receiptIds = cancelled.flatMap((row) =>
    row.receiptId === null ? [] : [row.receiptId],
  );
  if (receiptIds.length === 0) return cancelled.length;
  await tx
    .update(receipts)
    .set({
      status: "failed",
      error,
      updatedAt: now,
    })
    .where(
      and(inArray(receipts.id, receiptIds), eq(receipts.status, "accepted")),
    );
  return cancelled.length;
}

type InputWaitRow = {
  sessionId: string;
  requestId: string;
  kind: string;
  createdAt: Date;
  parkAt: Date | null;
  parkedAt: Date | null;
  expiresAt: Date;
};

function inputWaitOf(
  state: InputWait["state"],
  rows: InputWaitRow[],
): InputWait {
  const earliest = (dates: Date[]) =>
    dates.reduce((a, b) => (b < a ? b : a)).toISOString();
  const parkAts = rows.flatMap((row) => row.parkAt ?? []);
  return {
    state,
    since: earliest(rows.map((row) => row.createdAt)),
    kinds: PENDING_REQUEST_KIND_VALUES.filter((kind) =>
      rows.some((row) => row.kind === kind),
    ),
    request_ids: rows.map((row) => row.requestId),
    park_at: parkAts.length === 0 ? null : earliest(parkAts),
    expires_at: earliest(rows.map((row) => row.expiresAt)),
  };
}

/**
 * Each session's `input_wait`, read from the rows the pending list shows: a
 * parked row makes it `parked`, a park the platform is draining `parking`,
 * anything else open `waiting`. With nothing open, a session still paused
 * for its park reads `expired` when every request of the turn it parked
 * expired or lapsed unanswered, the group it would resume on. Judged at `readAt` (`READ_AT` of
 * the statement that projected the rows' status), so a session never reads
 * needs_input beside a wait of null.
 */
export async function readInputWaits(
  executor: Database,
  rows: Pick<SessionRow, "id" | "admissionState" | "pauseReason">[],
  readAt: string,
): Promise<Map<string, InputWait | null>> {
  const result = new Map<string, InputWait | null>();
  if (rows.length === 0) return result;
  const select = {
    sessionId: pendingRequests.sessionId,
    requestId: pendingRequests.requestId,
    kind: sql<string>`${pendingRequests.payload}->>'kind'`,
    createdAt: pendingRequests.createdAt,
    parkAt: pendingRequests.parkAt,
    parkedAt: pendingRequests.parkedAt,
    expiresAt: pendingRequests.expiresAt,
  };
  const open = await executor
    .select(select)
    .from(pendingRequests)
    .innerJoin(sessions, eq(sessions.id, pendingRequests.sessionId))
    .innerJoin(attempts, eq(attempts.id, pendingRequests.attemptId))
    .innerJoin(turns, eq(turns.id, pendingRequests.turnId))
    .where(
      and(
        inArray(
          pendingRequests.sessionId,
          rows.map((row) => row.id),
        ),
        actionable(sql<Date>`${readAt}::timestamptz`),
      ),
    )
    .orderBy(asc(pendingRequests.createdAt), asc(pendingRequests.requestId));
  const parkHeld = rows.filter(
    (row) =>
      row.pauseReason === "awaiting_input" &&
      row.admissionState === "paused" &&
      !open.some((request) => request.sessionId === row.id),
  );
  const lastParked =
    parkHeld.length === 0
      ? []
      : await executor
          .select({
            ...select,
            settledOutcome: pendingRequests.settledOutcome,
            // Lapsed unanswered before a pass settled it, as the list reads it.
            lapsed: sql<boolean>`${pendingRequests.resolvedAt} IS NULL AND ${pendingRequests.answeredAt} IS NULL AND ${pendingRequests.expiresAt} <= ${readAt}::timestamptz`,
          })
          .from(pendingRequests)
          .where(
            and(
              inArray(
                pendingRequests.sessionId,
                parkHeld.map((row) => row.id),
              ),
              sql`${pendingRequests.turnId} = (
          SELECT max(p.turn_id) FROM ${pendingRequests} p
          WHERE p.session_id = ${pendingRequests.sessionId}
            AND p.parked_at IS NOT NULL
        )`,
              isNotNull(pendingRequests.parkedAt),
            ),
          )
          .orderBy(
            asc(pendingRequests.createdAt),
            asc(pendingRequests.requestId),
          );
  for (const row of rows) {
    const mine = open.filter((request) => request.sessionId === row.id);
    if (mine.length > 0) {
      result.set(
        row.id,
        inputWaitOf(
          mine.some((request) => request.parkedAt !== null)
            ? "parked"
            : row.pauseReason === "awaiting_input" &&
                row.admissionState === "pausing"
              ? "parking"
              : "waiting",
          mine,
        ),
      );
      continue;
    }
    const group = lastParked.filter((request) => request.sessionId === row.id);
    result.set(
      row.id,
      group.length > 0 &&
        group.every(
          (request) => request.settledOutcome === "expired" || request.lapsed,
        )
        ? inputWaitOf("expired", group)
        : null,
    );
  }
  return result;
}

function publicPendingRequest(row: {
  requestId: string;
  turnSequence: number;
  attemptId: string;
  payload: unknown;
  createdAt: Date;
  expiresAt: Date;
  parkAt: Date | null;
  parkedAt: Date | null;
}): PendingRequest {
  const payload = row.payload as StoredPayload;
  const base = {
    request_id: row.requestId,
    turn_id: String(row.turnSequence),
    attempt_id: row.attemptId,
    created_at: row.createdAt.toISOString(),
    expires_at: row.expiresAt.toISOString(),
    state: row.parkedAt === null ? ("waiting" as const) : ("parked" as const),
    park_at: row.parkAt?.toISOString() ?? null,
    group: String(row.turnSequence),
  };
  if (payload.kind !== "permission") {
    return { ...base, kind: "question", questions: payload.questions };
  }
  const classifier = permissionClassifierSchema.safeParse(
    payload.classifier,
  ).data;
  const offer = rememberRuleSchema
    .array()
    .min(1)
    .safeParse(payload.remember_offer).data;
  // A call auto mode refused is allowed once; what is written to an agent or
  // to the thread is read each time.
  const lasts =
    classifier === undefined &&
    !writesToAgent(payload.tool) &&
    payload.tool !== THREAD_POST_REQUEST_TOOL;
  return {
    ...base,
    kind: "permission",
    tool: payload.tool,
    input: payload.input,
    ...(classifier === undefined ? {} : { classifier }),
    ...(offer !== undefined && lasts ? { session_allow: offer } : {}),
  };
}

// A request closed while its session stood here was closed with it.
const SESSION_ENDED_STATES: ReadonlySet<string> = new Set(
  ENDED_ADMISSION_STATES,
);

// Whether the request can still be answered, as a select column.
const openNow = (db: Database, sessionId: string, requestId: string) =>
  sql<boolean>`EXISTS (${answerableRequest(
    db,
    sql`${requestId}`,
    sql`${sessionId}::uuid`,
  )})`;

// A request of a turn whose instruction Slack deleted shows its input to no
// one, so it is not listed.
export const sourceKept = (
  sources: Pick<PendingRequestSources, "directSourceDeletedAt">,
) =>
  sql`${sources.directSourceDeletedAt(sql`${turns.sources}`, sql`${sessions.workspaceId}`)} IS NULL`;

/**
 * The requests a client can still answer under `where`, as GET
 * /v1/pending-requests lists them, by where each was raised, oldest first.
 */
export function answerableRefs(
  db: Database,
  sources: Pick<PendingRequestSources, "directSourceDeletedAt">,
  where: SQL | undefined,
  limit: number,
) {
  return db
    .select({
      sessionId: pendingRequests.sessionId,
      requestId: pendingRequests.requestId,
      agentId: agentIdOfRelease(sessions.agentReleaseId),
    })
    .from(pendingRequests)
    .innerJoin(sessions, eq(sessions.id, pendingRequests.sessionId))
    .innerJoin(attempts, eq(attempts.id, pendingRequests.attemptId))
    .innerJoin(turns, eq(turns.id, pendingRequests.turnId))
    .where(and(where, answerable(DB_NOW), sourceKept(sources)))
    .orderBy(asc(pendingRequests.createdAt), asc(pendingRequests.requestId))
    .limit(limit);
}

// `query` (a dynamic select from pending_requests) narrowed to the requests a
// client can still answer under `where`.
function openFrom<Query extends PgSelect>(
  query: Query,
  sources: Pick<PendingRequestSources, "directSourceDeletedAt">,
  where: SQL | undefined,
) {
  return query
    .innerJoin(sessions, eq(sessions.id, pendingRequests.sessionId))
    .innerJoin(attempts, eq(attempts.id, pendingRequests.attemptId))
    .innerJoin(turns, eq(turns.id, pendingRequests.turnId))
    .where(
      and(
        where,
        sourceKept(sources),
        // The cleanup of unused sessions keeps out only a request still
        // before its expiry: one held past it can stand on a hidden session.
        sql`NOT ${sessionCleanedUp(sql`${sessions.id}`)}`,
      ),
    );
}

const OLDEST_FIRST = [
  asc(pendingRequests.createdAt),
  asc(pendingRequests.requestId),
] as const;

// The requests under `where`, oldest first unless said otherwise.
function openRows(
  db: Database,
  sources: PendingRequestSources,
  where: SQL | undefined,
  limit?: number,
  order: readonly SQL[] = OLDEST_FIRST,
) {
  const query = openFrom(
    db
      .select({
        sessionId: pendingRequests.sessionId,
        // As the session's own reads serve it: withheld once Slack deleted
        // the message it was made from.
        sessionTitle: sql<string | null>`${sources.servedTitle("sessions")}`,
        agentId: agentIdOfRelease(sessions.agentReleaseId),
        agentName: agentNameOfRelease(sessions.agentReleaseId),
        requestId: pendingRequests.requestId,
        turnSequence: turns.sequence,
        attemptId: pendingRequests.attemptId,
        payload: pendingRequests.payload,
        createdAt: pendingRequests.createdAt,
        expiresAt: pendingRequests.expiresAt,
        parkAt: pendingRequests.parkAt,
        parkedAt: pendingRequests.parkedAt,
        workspaceId: sessions.workspaceId,
        answer: pendingRequests.answer,
        answeredBy: pendingRequests.answeredBy,
        answeredAt: pendingRequests.answeredAt,
        resolvedAt: pendingRequests.resolvedAt,
        settledReason: pendingRequests.settledReason,
        admission: sessions.admissionState,
        pauseReason: sessions.pauseReason,
        held: sql<boolean>`(${heldAfterExpiry(DB_NOW)})`,
        onlyToWrite: sql<boolean>`NOT EXISTS (SELECT 1 FROM pending_requests beside
          WHERE beside.turn_id = ${pendingRequests.turnId} AND beside.parked_at IS NOT NULL
            AND coalesce(beside.payload ->> 'tool', '') NOT IN (${sql.join(
              WRITES_TO_AGENT.map((tool) => sql`${tool}`),
              sql`, `,
            )}))`,
      })
      .from(pendingRequests)
      .$dynamic(),
    sources,
    where,
  ).orderBy(...order);
  return limit === undefined ? query : query.limit(limit);
}

/**
 * Every request of `ownerId`'s sessions a client can still answer under
 * `where`, oldest first, with where it was asked: read from the open
 * requests, so its cost follows how many are open, not how many sessions
 * there are.
 */
export async function openPlaces(
  db: Database,
  sources: Pick<PendingRequestSources, "directSourceDeletedAt">,
  ownerId: string,
  where: SQL | undefined,
): Promise<{ sessionId: string; requestId: string; place: RequestPlace }[]> {
  const open = (half: SQL | undefined) =>
    openFrom(
      db
        .select({
          sessionId: pendingRequests.sessionId,
          requestId: pendingRequests.requestId,
          turnRowId: pendingRequests.turnId,
          conversationId: sessions.parentConversationId,
          createdAt: pendingRequests.createdAt,
        })
        .from(pendingRequests)
        .$dynamic(),
      sources,
      and(eq(sessions.ownerId, ownerId), answerable(DB_NOW), where, half),
    );
  // Two halves, each read from an index of its own rather than from every
  // request ever asked: those not yet resolved, and those held past their
  // expiry, resolved as expired, on a session still paused on them.
  const [unresolved, held] = await Promise.all([
    open(isNull(pendingRequests.resolvedAt)),
    open(
      and(
        isNotNull(pendingRequests.resolvedAt),
        eq(sessions.admissionState, "paused"),
        eq(sessions.pauseReason, "awaiting_input"),
      ),
    ),
  ]);
  const refs = [...unresolved, ...held].sort(
    (a, b) =>
      a.createdAt.getTime() - b.createdAt.getTime() ||
      (a.requestId < b.requestId ? -1 : a.requestId > b.requestId ? 1 : 0),
  );
  if (refs.length === 0) return [];
  // One array, so the statement stays one however many are open.
  const turnIds = `{${[...new Set(refs.map((ref) => ref.turnRowId))].join(",")}}`;
  const places = new Map(
    (
      await turnPlacesWithoutChannels(
        db,
        (turnRowId) => sql`${turnRowId} = ANY(${turnIds}::bigint[])`,
      )
    ).map(({ sessionId: _, turnRowId, ...at }) => [turnRowId, at]),
  );
  const behind = [...places.values()].some(
    (at) => at.place === "private_channel",
  );
  // What privateChannels(owner, session) gives each session: the channel
  // conversation it was opened in, and the code channel its work went to.
  const moved = await codeChannelPlaces(db, ownerId, null);
  const channels =
    behind || moved.length > 0 ? await ownerPrivateChannels(db, ownerId) : [];
  return refs.flatMap((ref) => {
    const at = places.get(ref.turnRowId);
    if (at === undefined) return [];
    return [
      {
        sessionId: ref.sessionId,
        requestId: ref.requestId,
        place: {
          ...at,
          channels: channelsToAnswer(at.place, [
            ...channels.filter(
              (channel) => channel.conversationId === ref.conversationId,
            ),
            ...moved.filter((channel) => channel.sessionId === ref.sessionId),
          ]),
        },
      },
    ];
  });
}

// The same line a Slack card shows; a GitHub tool's input holds only ids, so
// the repository and branch come from the platform's rows.
async function listedRequest(
  db: Database,
  row: Awaited<ReturnType<typeof openRows>>[number],
): Promise<PendingRequest> {
  const listed = publicPendingRequest(row);
  // Asked as if the whole group lapsed unanswered: the case a parked card's
  // words are about.
  const item: PendingRequest =
    row.parkedAt === null
      ? listed
      : {
          ...listed,
          on_expiry: parkExpiryOutcome({
            admission: row.admission,
            pauseReason: row.pauseReason,
            group: "expired",
            onlyToWrite: row.onlyToWrite,
          }),
          ...(row.held ? { expired: true as const } : {}),
        };
  if (item.kind !== "permission") return item;
  const context = await toolSummaryContext(db, row.sessionId, {
    tool: item.tool,
    input: item.input,
    folder: (row.payload as { folder?: unknown }).folder,
  });
  return {
    ...item,
    summary: presentPendingRequest(item.tool, item.input, context),
  };
}

// The owner's request, over pending_requests joined to its session.
const ownedRequest = (ownerId: string, sessionId: string, requestId: string) =>
  and(
    eq(pendingRequests.requestId, requestId),
    eq(pendingRequests.sessionId, sessionId),
    eq(sessions.ownerId, ownerId),
  );

/** Another's denial stopped its turn: an answer it had was dropped unused. */
const besideDenied = (row: { settledReason: string | null }) =>
  row.settledReason === REQUEST_CANCELLED_BY_DENIAL;

type AnsweredRow = Pick<
  typeof pendingRequests.$inferSelect,
  "answer" | "answeredBy" | "answeredAt" | "resolvedAt" | "settledReason"
>;

function deciderOf(row: AnsweredRow): string | null {
  const id = (row.answeredBy as { actor_user_id?: unknown } | null)
    ?.actor_user_id;
  return besideDenied(row) || typeof id !== "string" ? null : id;
}

/** How a request was settled. A typed answer's text is never here. */
function settledAs(
  row: AnsweredRow,
): Pick<SettledRequest, "outcome" | "decided_at" | "answers"> {
  const at = (besideDenied(row) ? row.resolvedAt : row.answeredAt) as Date;
  const decided_at = at.toISOString();
  if (besideDenied(row)) {
    return { outcome: "cancelled_beside_denied", decided_at };
  }
  const answer = row.answer as {
    decision?: unknown;
    remember?: unknown;
    answers?: unknown;
  };
  if (Array.isArray(answer.answers)) {
    return {
      outcome: "answered",
      decided_at,
      answers: pickedAnswers(answer.answers),
    };
  }
  if (answer.decision !== "allow") return { outcome: "denied", decided_at };
  return {
    outcome: answer.remember === "session" ? "allowed_session" : "allowed",
    decided_at,
  };
}

/** What each question was answered with; only whether one was typed. */
const pickedAnswers = (
  answers: readonly {
    question_id?: unknown;
    selected_option_ids?: unknown;
    free_text?: unknown;
  }[],
) =>
  answers.flatMap((item) =>
    typeof item?.question_id === "string"
      ? [
          {
            question_id: item.question_id,
            selected_option_ids: Array.isArray(item.selected_option_ids)
              ? item.selected_option_ids.filter(
                  (id): id is string => typeof id === "string",
                )
              : [],
            typed: typeof item.free_text === "string" && item.free_text !== "",
          },
        ]
      : [],
  );

type PendingRequestSources = Pick<
  SessionSourceParticipation,
  | "servedTitle"
  | "directSourceDeletedAt"
  | "continuedSources"
  | "answerPostDeleted"
  | "nameAnswerPosts"
> &
  DenialSources;

/**
 * The pending requests, with the surface's part in sources: a request lists
 * its session's title as served, none of a turn whose instruction was
 * deleted, and an answer carries a parked turn on with its sources.
 */
export function createPostgresPendingRequests(
  db: Database,
  sources: PendingRequestSources,
): PendingRequestStore & PendingRequestDisplayReader {
  refuseWithoutSources(sources, [
    "servedTitle",
    "directSourceDeletedAt",
    "continuedSources",
    "answerPostDeleted",
    "nameAnswerPosts",
  ]);
  if (typeof sources.handingSessionStopped !== "function") {
    throw new Error("a denial needs the part of the work handed on");
  }
  return {
    async requestOutcome(ownerId, sessionId, requestId) {
      const [row] = await db
        .select({
          kind: pendingRequests.kind,
          answer: pendingRequests.answer,
          waitEnded: closedWithWait(db),
          settledReason: pendingRequests.settledReason,
          open: openNow(db, sessionId, requestId),
        })
        .from(pendingRequests)
        .innerJoin(sessions, eq(sessions.id, pendingRequests.sessionId))
        .where(ownedRequest(ownerId, sessionId, requestId))
        .limit(1);
      if (!row) return null;
      const kind = row.kind === "permission" ? "permission" : "question";
      if (row.open) return { state: "open", kind };
      if (row.answer === null || row.waitEnded || besideDenied(row)) {
        return { state: "closed", kind };
      }
      if (kind === "question") return { state: "answered", kind };
      const stored = row.answer as { decision?: unknown; remember?: unknown };
      return {
        state: "answered",
        kind,
        decision: stored.decision === "allow" ? "allow" : "deny",
        ...(stored.decision === "allow" && stored.remember === "session"
          ? { remember: "session" as const }
          : {}),
      };
    },

    async displayOf(ownerId, sessionId, requestId) {
      if (!UUID.test(sessionId)) return null;
      const [row] = await db
        .select({
          payload: pendingRequests.payload,
          answer: pendingRequests.answer,
          answeredBy: pendingRequests.answeredBy,
          answeredAt: pendingRequests.answeredAt,
          createdAt: pendingRequests.createdAt,
          expiresAt: pendingRequests.expiresAt,
          expired: sql<boolean>`${pendingRequests.expiresAt} <= ${DB_NOW}`,
          waitEnded: closedWithWait(db),
          settledReason: pendingRequests.settledReason,
          admissionState: sessions.admissionState,
          open: openNow(db, sessionId, requestId),
        })
        .from(pendingRequests)
        .innerJoin(sessions, eq(sessions.id, pendingRequests.sessionId))
        .where(ownedRequest(ownerId, sessionId, requestId))
        .limit(1);
      if (!row) return null;
      const payload = row.payload as {
        kind?: string;
        tool?: unknown;
        input?: unknown;
        questions?: unknown;
        classifier?: unknown;
        folder?: unknown;
      };
      const answer = row.answer as {
        decision?: unknown;
        remember?: unknown;
        answers?: {
          question_id?: unknown;
          selected_option_ids?: unknown;
          free_text?: unknown;
        }[];
      } | null;
      const state = row.open
        ? ("open" as const)
        : answer === null || row.waitEnded || besideDenied(row)
          ? ("closed" as const)
          : ("answered" as const);
      const decider = (row.answeredBy as { actor_user_id?: unknown } | null)
        ?.actor_user_id;
      const base = {
        state,
        decision:
          state === "answered" && payload.kind === "permission"
            ? answer?.decision === "allow"
              ? ("allow" as const)
              : ("deny" as const)
            : null,
        remember:
          state === "answered" &&
          payload.kind === "permission" &&
          answer?.decision === "allow" &&
          answer.remember === "session"
            ? ("session" as const)
            : null,
        decidedByUserId:
          state === "answered" && typeof decider === "string" ? decider : null,
        decidedAt: row.answeredAt?.toISOString() ?? null,
        closedReason:
          state !== "closed"
            ? null
            : isRequestStopReason(row.settledReason)
              ? row.settledReason
              : row.waitEnded
                ? ("wait_ended" as const)
                : row.expired
                  ? ("expired" as const)
                  : SESSION_ENDED_STATES.has(row.admissionState)
                    ? ("session_closed" as const)
                    : ("stale" as const),
        createdAt: row.createdAt.toISOString(),
        expiresAt: row.expiresAt.toISOString(),
      };
      if (payload.kind === "permission" && typeof payload.tool === "string") {
        const input = payload.input ?? null;
        const classifier = permissionClassifierSchema.safeParse(
          payload.classifier,
        ).data;
        return {
          ...base,
          kind: "permission",
          tool: payload.tool,
          input,
          context: await toolSummaryContext(db, sessionId, {
            tool: payload.tool,
            input,
            folder: payload.folder,
          }),
          ...(classifier === undefined ? {} : { classifier }),
        };
      }
      const questions = pendingQuestionSchema
        .array()
        .safeParse(payload.questions);
      if (!questions.success) return null;
      // Only whether a typed answer was given: its text stays off the card.
      const answers =
        state === "answered" && Array.isArray(answer?.answers)
          ? pickedAnswers(answer.answers)
          : [];
      return { ...base, kind: "question", questions: questions.data, answers };
    },

    async listOpen(ownerId, sessionId) {
      const [session] = await db
        .select({ id: sessions.id })
        .from(sessions)
        .where(and(eq(sessions.id, sessionId), eq(sessions.ownerId, ownerId)))
        .limit(1);
      if (!session) return null;
      const rows = await openRows(
        db,
        sources,
        and(eq(pendingRequests.sessionId, sessionId), answerable(DB_NOW)),
      );
      return Promise.all(rows.map((row) => listedRequest(db, row)));
    },

    async listStopCancelled(ownerId, sessionId) {
      // One read per reason, so each item says which stop cancelled it.
      const listed = [];
      for (const reason of REQUEST_STOP_REASONS) {
        if (reason === REQUEST_CANCELLED_BY_DENIAL) continue;
        const rows = await openRows(
          db,
          sources,
          and(
            eq(pendingRequests.sessionId, sessionId),
            eq(sessions.ownerId, ownerId),
            eq(pendingRequests.settledReason, reason),
          ),
        );
        for (const row of rows) {
          listed.push({
            ...(await listedRequest(db, row)),
            closed_reason: reason,
          });
        }
      }
      return listed.sort((a, b) => a.created_at.localeCompare(b.created_at));
    },

    async listSettled(ownerId, sessionId) {
      const beside = eq(
        pendingRequests.settledReason,
        REQUEST_CANCELLED_BY_DENIAL,
      );
      const rows = await openRows(
        db,
        sources,
        and(
          eq(pendingRequests.sessionId, sessionId),
          eq(sessions.ownerId, ownerId),
          or(
            beside,
            and(
              isNotNull(pendingRequests.answeredAt),
              or(
                isNull(pendingRequests.settledReason),
                notInArray(pendingRequests.settledReason, [
                  ...REQUEST_STOP_REASONS,
                ]),
              ),
              sql`NOT (${closedWithWait(db)})`,
            ),
          ),
        ),
        SETTLED_REQUESTS_MAX,
        [
          desc(
            sql`coalesce(${pendingRequests.answeredAt}, ${pendingRequests.resolvedAt})`,
          ),
          desc(pendingRequests.requestId),
        ],
      );
      if (rows.length === 0) return [];
      const people = new Map(
        (
          await namedPeople(
            db,
            rows[0]?.workspaceId ?? "",
            rows.map((row) => deciderOf(row)),
          )
        ).map((person) => [person.user_id as string, person]),
      );
      return Promise.all(
        rows.reverse().map(async (row): Promise<SettledRequest> => {
          return {
            request: await listedRequest(db, row),
            ...settledAs(row),
            decided_by: people.get(deciderOf(row) ?? "") ?? null,
          };
        }),
      );
    },

    async listOpenAcross(ownerId, viewer, limit, requestIds) {
      const rows = await openRows(
        db,
        sources,
        and(
          eq(sessions.ownerId, ownerId),
          answerable(DB_NOW),
          requestIds === undefined
            ? undefined
            : inArray(pendingRequests.requestId, [...requestIds]),
        ),
        limit,
      );
      const named = await agentsNamedInSessions(
        db,
        viewer,
        rows.map((row) => row.agentId),
      );
      return Promise.all(
        rows.map(async (row) => {
          const agentHidden = row.agentId !== null && !named.has(row.agentId);
          return {
            sessionId: row.sessionId,
            sessionTitle: row.sessionTitle,
            agentName: agentHidden ? null : row.agentName,
            agentHidden,
            request: await listedRequest(db, row),
          };
        }),
      );
    },

    openPlacesAcross(ownerId) {
      return openPlaces(db, sources, ownerId, undefined);
    },

    answerAtomic(input: AnswerRequestInput): Promise<AnswerRequestResult> {
      const sessionId = input.sessionId.toLowerCase();
      const scope = {
        principal: input.principal.ownerId,
        actor: receiptActorOf(input.principal),
        requestId: input.principal.requestId ?? null,
        operation: ANSWER,
        resource: sessionId,
        key: input.idempotencyKey,
      };
      return db.transaction(async (tx) => {
        await lockIdempotencyScope(tx, scope);
        const existing = await findIdempotent(tx, scope);
        if (existing) {
          if (existing.payloadHash !== input.payloadHash) {
            return { outcome: "conflict" };
          }
          // The receipt's current status: by now the worker may have
          // settled what the first call only stored.
          const [stored] = await tx
            .select({
              answeredBy: pendingRequests.answeredBy,
              surface: pendingRequests.answerSurface,
              decisionId: pendingRequests.answerDecisionId,
            })
            .from(pendingRequests)
            .where(eq(pendingRequests.answerReceiptId, existing.receiptId))
            .limit(1);
          const approval = stored ? approvalOf(stored) : undefined;
          return {
            outcome: "replayed",
            response: {
              receipt_id: existing.receiptId,
              receipt_status: existing.status,
              ...(approval ? { approval } : {}),
            },
          };
        }

        const requester = await lockRequester(
          tx,
          input.principal,
          "sessions:approve",
        );
        if (!requester) return { outcome: "actor_inactive" };
        // Session before pending row, the order the gateway paths take.
        const [session] = await tx
          .select()
          .from(sessions)
          .where(
            and(
              eq(sessions.id, sessionId),
              eq(sessions.ownerId, scope.principal),
            ),
          )
          .limit(1)
          .for("update");
        if (!session) return { outcome: "not_found" };
        if (session.sourceDeletedAt !== null) {
          return { outcome: "source_deleted" };
        }
        if (session.takeoverRequiredAt !== null) {
          return { outcome: "awaiting_takeover" };
        }
        // A preview goes on only for a person who still manages its agent,
        // whoever started it.
        if (
          session.preview &&
          !(await lockPreviewFeed(tx, input.principal, requester, session))
        ) {
          return { outcome: "role" };
        }
        // Under the session row, which a share change takes first: who may
        // answer goes by how the session is shared now.
        const asked = await requestPlace(
          tx,
          async () => [],
          scope.principal,
          sessionId,
          input.answer.request_id,
        );
        if (asked === null) return { outcome: "not_found" };
        if (
          (await lockApprover(tx, input.principal, requester, asked)) !== "ok"
        ) {
          // To anyone else a private session's request does not exist.
          return asked.place === "private_session"
            ? { outcome: "not_found" }
            : { outcome: "role" };
        }
        // An answer to a question is a message, held to the same rule. The
        // surface of a decision made in a DM names no channel, so the pressed
        // one is read, and an unknown one counts as a DM.
        if (
          input.answer.kind === "question" &&
          input.approval.surface === "slack" &&
          input.channelId?.startsWith("D") !== false &&
          !(await sessionIsPrivate(tx, sessionId))
        ) {
          return {
            outcome: "invalid",
            reason: "Others see this session; answer it on the web",
            reasonCode: "session_shared",
          };
        }
        const [pending] = await tx
          .select()
          .from(pendingRequests)
          .where(
            and(
              eq(pendingRequests.requestId, input.answer.request_id),
              eq(pendingRequests.sessionId, sessionId),
            ),
          )
          .limit(1)
          .for("update");
        if (!pending) return { outcome: "not_found" };
        const answererKind = await callerKindOf(tx, input.principal);
        const refusal = await answerRefusal(
          tx,
          { kind: answererKind, userId: input.principal.actor?.userId ?? null },
          {
            ownerId: scope.principal,
            sessionId,
            requestId: pending.requestId,
            kind: pending.kind,
            lasting:
              input.answer.kind === "permission" &&
              input.answer.remember !== undefined,
          },
        );
        if (refusal !== null) return { outcome: refusal };
        if (isRequestStopReason(pending.settledReason)) {
          return {
            outcome: "emergency_stopped",
            reason: pending.settledReason,
          };
        }
        if (pending.answeredAt !== null) return { outcome: "expired" };

        const [last] = await tx
          .select({ sequence: max(pendingRequests.answerSequence) })
          .from(pendingRequests)
          .where(eq(pendingRequests.sessionId, sessionId));
        const sequence = (last?.sequence ?? 0) + 1;
        // Read last before the writes: a lease or TTL judged on an earlier
        // reading could lapse under the remaining reads and accept an
        // answer nobody can take.
        const at = await dbNow(tx);
        const lapsed = pending.expiresAt.getTime() <= at.getTime();
        // Lapsed unanswered while the platform's park still holds the
        // session on it (heldAfterExpiry): the answer still counts, and
        // carries the turn on.
        const held =
          pending.parkedAt !== null &&
          (pending.settledOutcome === "expired" ||
            (pending.resolvedAt === null && lapsed)) &&
          session.admissionState === "paused" &&
          session.pauseReason === "awaiting_input" &&
          !(await groupCarriedOn(tx, pending.turnId));
        // Expiry first: by the time a request expires its attempt has
        // usually ended too, and the answer is late, not misdirected.
        if (lapsed && !held) {
          return { outcome: "expired" };
        }
        // One beside it ran out first: its turn ends there, and takes no
        // more answers from then on.
        if (pending.parkedAt === null) {
          const [ranOut] = await ranOutBeside(
            tx,
            { turnId: pending.turnId, askedAt: pending.createdAt },
            at,
          ).limit(1);
          if (ranOut) return { outcome: "expired" };
        }
        // The session row is locked, so nothing can move the epoch, the
        // lease or the turn while this reads them. A parked request is
        // answered whatever became of its asker: only expiry and
        // resolved_at stand in its way.
        const [asker] =
          pending.parkedAt !== null
            ? await tx
                .select({ turnSequence: turns.sequence })
                .from(turns)
                .where(eq(turns.id, pending.turnId))
                .limit(1)
            : await tx
                .select({ turnSequence: turns.sequence })
                .from(pendingRequests)
                .innerJoin(sessions, eq(sessions.id, pendingRequests.sessionId))
                .innerJoin(attempts, eq(attempts.id, pendingRequests.attemptId))
                .innerJoin(turns, eq(turns.id, pendingRequests.turnId))
                .where(
                  and(
                    eq(pendingRequests.requestId, pending.requestId),
                    askerIsLive(at),
                  ),
                )
                .limit(1);
        // A fenced-out asker's requests are closed too, so this goes before
        // resolvedAt: they are stale, not expired.
        if (!asker) return { outcome: "stale" };
        if (pending.resolvedAt !== null && !held) return { outcome: "expired" };
        const mismatch = answerMismatch(
          pending.payload as StoredPayload,
          input.answer,
        );
        if (mismatch !== null) {
          return {
            outcome: "invalid",
            reason: mismatch,
            ...(mismatch === NOTE_NOT_ACCEPTED
              ? { reasonCode: "note_not_accepted" as const }
              : {}),
          };
        }
        // Judged on every answer, not only the one that would close the
        // group: a resume refused at the last answer would leave the others
        // kept for a turn that cannot carry them on.
        if (pending.parkedAt !== null) {
          const unknown = await earliestUnknownTurn(tx, sessionId);
          if (
            unknown !== null ||
            session.admissionState === "recovery_required"
          ) {
            return { outcome: "recovery_required", unconfirmedTurnId: unknown };
          }
          // A stopped session resumes only onto a checkpoint that covers
          // every turn that ran, as its /resume judges.
          if (
            !hasRestorePoint(session) ||
            (session.admissionState === "stopped" &&
              contextGap(session, await contextCoverage(tx, session)))
          ) {
            return { outcome: "checkpoint_unavailable" };
          }
          // This answer may resume the session onto the workspace GC is
          // removing; the same request goes through once the claim settles.
          if (
            session.admissionState === "paused" &&
            session.workspaceReclaimId !== null
          ) {
            return { outcome: "workspace_reclaiming" };
          }
          // The turn that carries the group on is one input: the answers so
          // far, this one, and an expiry line for every other row must fit
          // it, or the group could never be carried on.
          const group = await tx
            .select()
            .from(pendingRequests)
            .where(
              and(
                eq(pendingRequests.turnId, pending.turnId),
                isNotNull(pendingRequests.parkedAt),
              ),
            )
            .orderBy(
              asc(pendingRequests.createdAt),
              asc(pendingRequests.requestId),
            );
          const carried = continuationMessage(
            group.map((row) =>
              row.requestId === pending.requestId
                ? { ...row, answer: input.answer }
                : row,
            ),
            false,
          );
          if (!sessionMessageSchema.safeParse({ message: carried }).success) {
            return {
              outcome: "invalid",
              reason:
                "The answers to this parked turn no longer fit in one message; answer with less text",
              reasonCode: "answer_too_long",
            };
          }
        }

        const posts = input.posts ?? [];
        if (await sources.answerPostDeleted(tx, session.workspaceId, posts)) {
          return { outcome: "source_deleted" };
        }

        const waitingBefore = await inputWaitBefore(tx, session, at);
        const receiptId = randomUUID();
        await insertAcceptance(
          tx,
          principalReceipt(scope, {
            id: receiptId,
            ownerId: scope.principal,
            actor: scope.actor,
            operation: ANSWER,
            targetRef: {
              session_id: sessionId,
              turn_id: String(asker.turnSequence),
              request_id: pending.requestId,
            },
            status: "accepted",
            result: null,
            createdAt: at,
            updatedAt: at,
          }),
          {
            principal: scope.principal,
            operation: ANSWER,
            resource: scope.resource,
            key: scope.key,
            payloadHash: input.payloadHash,
          },
        );
        await tx
          .update(pendingRequests)
          .set({
            answer: input.answer,
            answeredAt: at,
            resolvedAt: at,
            answerSequence: sequence,
            answerReceiptId: receiptId,
            // The expiry's settlement gives way: the answer settles when the
            // turn carrying it on reports.
            ...(held ? { settledAt: null, settledOutcome: null } : {}),
            answeredBy: scope.actor,
            answeredByKind: answererKind,
            answerSurface: input.approval.surface,
            answerDecisionId: input.approval.decisionId,
            sessionAllowSubject:
              input.answer.kind === "permission" &&
              input.answer.decision === "allow" &&
              input.answer.remember === "session"
                ? (input.answererSubject ?? null)
                : null,
            allowSubject:
              input.answer.kind === "permission" &&
              input.answer.decision === "allow"
                ? (input.answererSubject ?? null)
                : null,
          })
          .where(eq(pendingRequests.requestId, pending.requestId));
        // Posts of a session with no workspace were refused above.
        if (posts.length > 0 && session.workspaceId !== null) {
          await sources.nameAnswerPosts(
            tx,
            {
              workspaceId: session.workspaceId,
              sessionId,
              turnRowId: pending.turnId,
            },
            posts,
          );
        }
        const denied =
          input.answer.kind === "permission" && input.answer.decision === "deny"
            ? await closeOnDenial(tx, {
                sessionId,
                turnRowId: pending.turnId,
                requestId: pending.requestId,
                receiptId,
                parked: pending.parkedAt !== null,
                at,
              })
            : null;
        await announceInputWaitEnded(tx, {
          sessionId,
          waitingBefore,
          turnRowId: pending.turnId,
          at,
        });
        if (denied !== null) {
          const { resumed } = await stopOnDenial(
            tx,
            {
              session,
              turnRowId: pending.turnId,
              ownerId: scope.principal,
              requestId: scope.requestId,
              actor: scope.actor,
              at,
              beside: denied,
            },
            sources,
          );
          return {
            outcome: "accepted",
            response: {
              receipt_id: receiptId,
              receipt_status: "succeeded",
              approval: {
                answered_by: scope.actor,
                surface: input.approval.surface,
                decision_id: input.approval.decisionId,
              },
              resumed,
            },
          };
        }
        const parked =
          pending.parkedAt === null
            ? undefined
            : await closeParkedGroup(
                tx,
                session,
                {
                  by: "answer",
                  at,
                  actor: scope.actor,
                  requestId: scope.requestId,
                },
                sources,
              );
        return {
          outcome: "accepted",
          response: {
            receipt_id: receiptId,
            receipt_status: "accepted",
            approval: {
              answered_by: scope.actor,
              surface: input.approval.surface,
              decision_id: input.approval.decisionId,
            },
            resumed: parked?.outcome === "ok" && parked.resumed,
            ...(parked === undefined ? {} : { waiting_for: parked.waitingFor }),
            ...(parked?.outcome === "ok" && parked.refused !== undefined
              ? { refused: callerLimitedRefusal(parked.refused) }
              : {}),
          },
        };
      });
    },

    async recordSelfApproval(input) {
      const id = randomUUID();
      await insertReceipt(
        db,
        principalReceipt(input.principal, {
          id,
          ownerId: input.principal.ownerId,
          actor: receiptActorOf(input.principal),
          operation: ANSWER,
          targetRef: {
            session_id: input.sessionId.toLowerCase(),
            turn_id: null,
            request_id: input.requestId,
          },
          status: "failed",
          result: {
            reason_code: "self_approval",
            decider_key: input.deciderKey,
          },
          error: {
            code: "FORBIDDEN",
            message:
              "The key that started this session cannot approve its requests",
          },
        }),
      );
      return id;
    },
  };
}

function approvalOf(row: {
  answeredBy: unknown;
  surface: string | null;
  decisionId: string | null;
}): ApprovalRecord | undefined {
  if (row.surface === null || row.decisionId === null) return undefined;
  return approvalRecordSchema.parse({
    answered_by: row.answeredBy,
    surface: row.surface,
    decision_id: row.decisionId,
  });
}
