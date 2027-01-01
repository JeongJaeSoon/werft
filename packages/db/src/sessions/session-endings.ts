import { randomUUID } from "node:crypto";
import {
  ENDING_TELLS,
  type EndingAskedAs,
  endingNoticeText,
  GITHUB_MCP_SERVER,
  type LateWork,
  parseUserId,
  receiptActorSchema,
  relationHolds,
  type SlackNoticeName,
  slackDateTime,
  TURN_WORKER_GONE_REASON,
  type UnconfirmedWork,
  type UserId,
  type UserLocale,
  WERFT_MCP_SERVER,
} from "@werft-ai/contracts";
import {
  type AnswerMembershipCheck,
  type EndingWork,
  WORKER_OWNERSHIP_LOST_REASON,
  WORKSPACE_MCP_WORKSPACE_REF,
} from "@werft-ai/platform";
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  lte,
  min,
  type SQL,
  sql,
} from "drizzle-orm";
import {
  approverCandidatePages,
  createPostgresSessionShareStore,
  turnRowPlace,
  turnSubmitter,
} from "../access-control/index.ts";
import {
  type EndedPush,
  endedPushesOf,
  pushIdsOfTurn,
} from "../action/index.ts";
import { agentIdOfRelease, agentNameOfRelease } from "../agents/index.ts";
import { DB_NOW, dbNow } from "../db-clock.ts";
import { listedTo, toolRulesOf } from "../extensions/index.ts";
import type { Database } from "../queries.ts";
import {
  controlIntents,
  pendingRequests,
  receipts,
  sessionEndingNotices,
  sessionEndings,
  sessions,
  turns,
  workspaceMcpConnections,
  workspaceMcpServers,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { usageOf } from "../usage/index.ts";
import {
  type ApprovalWaitSubjects,
  tellParkExpired,
} from "./approval-reminders.ts";
import { sessionCleanedUp } from "./cleanup-hidden.ts";
import {
  finishClose,
  recordDrainedTaskClose,
  retainedIfUnsaved,
} from "./close-control.ts";
import { closedSession } from "./closed-session.ts";
import { onlyReadTheWeb } from "./egress-accesses.ts";
import {
  causeOf,
  type EndingMessages,
  kindsOf,
  lateWorkOf,
  namedWork,
  unconfirmedOf,
  unconfirmedWorkOf,
} from "./ending-rows.ts";
import { eventWithNeutralFields } from "./event-payload.ts";
import { LATE_WORK_OF_TOOL, tellsGitHubCallEnd } from "./github-call-ends.ts";
import type { OutsideStopParticipation } from "./outside-stop.ts";
import { ranOutLive } from "./pending-status.ts";
import { askedNoMore, goOnFromSave, savedPointOf } from "./saved-point.ts";
import { recordStatus } from "./session-events.ts";
import { sessionAlias } from "./session-fragments.ts";
import { silentSince, toldSilent } from "./silent-worker.ts";
import type { SessionSourceParticipation } from "./source-participation.ts";
import { usedSubjectOf } from "./workspace-mcp-egress.ts";

/**
 * How long an ending waits, from its execution's end, for the platform to
 * finish a push it had begun and for GitHub to answer, before the person is
 * told that nobody could confirm it. Longer than a push is taken to be under
 * way (openPushIdsOf), so GitHub is asked first.
 */
export const ENDING_CONFIRM_MS = 15 * 60_000;
const LOOK_AGAIN_MS = 30_000;
/** Once told, only the record is kept up to date. */
const LOOK_AGAIN_TOLD_MS = 10 * 60_000;

/** One person told of one ending. */
export type EndingNotice = {
  receiptId: string;
  /** Null when they cannot see the session now: the text leaves it out too. */
  sessionId: string | null;
  workspaceId: string;
  agentId: string;
  userId: UserId;
  /** A workspace's owners are told in the console alone. */
  as: Exclude<EndingAskedAs, "workspace_admin">;
  subject: { installationId: string; slackUserId: string };
  /** As `ApprovalWaitNotices.dm` has it; absent for work of no private channel. */
  memberOf?: { agentId: string; channelId: string }[];
  tells: SlackNoticeName;
  text: (locale: UserLocale) => string;
  /** Where on GitHub they can look; none for one who cannot see it. */
  urls: readonly string[];
};

export type SessionEndingParts = OutsideStopParticipation &
  Pick<SessionSourceParticipation, "servedTitle"> &
  Pick<EndingMessages, "readsExpiredLine"> & {
    /** Read on the pass's own transaction, never a second connection. */
    people(tx: Database): {
      subjects: ApprovalWaitSubjects;
      members: AnswerMembershipCheck;
    };
    endingDm(
      tx: Database,
      notice: EndingNotice,
    ): Promise<"enqueued" | "duplicate" | "no_app">;
    /**
     * Tells the session's own thread, once, that it waits at its last save.
     * False when it has none its answers go to: whoever asked is told
     * instead.
     */
    tellAtSave(tx: Database, notice: AtSaveNotice): Promise<boolean>;
    /** Has what people were told of the ending say how its work came out. */
    cameOut(
      tx: Database,
      endingId: string,
      /** `tools`: the same, of the outside tools alone. */
      late: { all: LateWork; tools: LateWork },
      /** As `EndingNotice` has it; null for who cannot see the session now. */
      reader: (
        userId: string,
      ) => Promise<Pick<EndingNotice, "memberOf"> | null>,
    ): Promise<void>;
  };

/** What the thread of a session that waits at its last save is told. */
export type AtSaveNotice = {
  endingId: string;
  sessionId: string;
  turnId: number | null;
  savedAt: Date;
  work: readonly UnconfirmedWork[];
};

type EndingRow = typeof sessionEndings.$inferSelect;
type SessionRow = typeof sessions.$inferSelect;
type TurnRow = typeof turns.$inferSelect;

/**
 * The reconciler's pass over sessions a person ended under a bound
 * execution. Once that execution is gone it notes what the session was doing
 * outside, waits a while for what may still be confirmed, and tells whoever
 * asked for the rest, once. Returns how many were told.
 */
export async function settleSessionEndings(
  db: Database,
  parts: SessionEndingParts,
  options: {
    limit: number;
    onError: (receiptId: string, error: unknown) => void;
  },
): Promise<number> {
  const due = await db
    .select({
      id: sessionEndings.receiptId,
      sessionId: sessionEndings.sessionId,
    })
    .from(sessionEndings)
    .where(lte(sessionEndings.nextLookAt, DB_NOW))
    .orderBy(asc(sessionEndings.nextLookAt))
    .limit(options.limit);
  let told = 0;
  for (const { id, sessionId } of due) {
    try {
      const settled = await db.transaction(async (tx) => {
        const [session] = await tx
          .select()
          .from(sessions)
          .where(eq(sessions.id, sessionId))
          .for("update");
        const [ending] = await tx
          .select()
          .from(sessionEndings)
          .where(
            and(
              eq(sessionEndings.receiptId, id),
              lte(sessionEndings.nextLookAt, DB_NOW),
            ),
          )
          .for("update");
        if (!session || !ending) return false;
        return settle(tx, parts, session, ending);
      });
      if (settled) told += 1;
    } catch (error) {
      options.onError(id, error);
    }
  }
  return told;
}

/** One look at an ending, its session row held. True when it told anyone. */
async function settle(
  tx: Database,
  parts: SessionEndingParts,
  session: SessionRow,
  ending: EndingRow,
): Promise<boolean> {
  const now = await dbNow(tx);
  const inMs = (ms: number) => new Date(now.getTime() + ms);
  const save = async (values: Partial<EndingRow>) => {
    await tx
      .update(sessionEndings)
      .set(values)
      .where(eq(sessionEndings.receiptId, ending.receiptId));
  };
  if (ending.savedAt !== null) {
    if (
      ending.continuedAt !== null ||
      session.admissionState !== "closed" ||
      ending.toldAt !== null
    ) {
      return settleAtSave(tx, parts, session, ending, now);
    }
    // Closed before anyone was told of the work it waited on: told as of any
    // closed session.
    await save({ savedAt: null });
    ending = { ...ending, savedAt: null };
  }
  if (
    session.admissionState === "closing" ||
    (session.admissionState === "closed" && session.executionId !== null)
  ) {
    await save({ nextLookAt: inMs(LOOK_AGAIN_MS) });
    return false;
  }
  if (
    session.admissionState !== "closed" &&
    !(await closeAgain(tx, parts, session, ending, now))
  ) {
    await save({ nextLookAt: null });
    return false;
  }

  const goneAt = ending.goneAt ?? now;
  const late = now.getTime() >= goneAt.getTime() + ENDING_CONFIRM_MS;
  const calls =
    ending.work === null
      ? await cutTurnCalls(tx, session, ending.turnId, late)
      : ending.work.filter((item) => item.kind !== "push");
  // The stream's last calls are not all read yet.
  if (calls === null) {
    await save({ goneAt, nextLookAt: inMs(LOOK_AGAIN_MS) });
    return false;
  }
  const { pushes, read } = await pushesOf(tx, ending);
  const work = [...calls, ...read];
  const unread = work.some((item) => item.outcome === "unread");
  const open = work.some((item) => item.outcome === "open");
  if (ending.toldAt === null && (unread || open) && !late) {
    await save({
      goneAt,
      work,
      nextLookAt: inMs(LOOK_AGAIN_MS),
      // One a read is under way for keeps its lease.
      readDueAt: unread ? (ending.readDueAt ?? now) : null,
    });
    return false;
  }

  // Told as unconfirmed from here. What GitHub or the platform's own runner
  // says after this changes the record alone; a call's receipt, what was told.
  const settled = work.map(
    (item): EndingWork =>
      item.outcome === "unread" ? { ...item, outcome: "unknown" } : item,
  );
  const left = unconfirmedOf(settled);
  const tells = ending.toldAt === null && left.length > 0;
  const toldAt = ending.toldAt ?? (tells ? now : null);
  const known =
    ending.toldAt === null
      ? settled
      : await withReceipts(tx, parts, ending.receiptId, session, settled);
  await save({
    goneAt,
    work: known,
    toldAt,
    nextLookAt:
      receiptsLookAt(known, toldAt, now) ??
      (open ? inMs(LOOK_AGAIN_TOLD_MS) : null),
    readDueAt: unread ? (ending.readDueAt ?? now) : null,
  });
  if (!tells || (await hidden(tx, session.id))) return false;
  return tell(tx, parts, session, { ...ending, goneAt }, left, pushes);
}

/** The ending's pushes, and how each stands by the platform's own record. */
async function pushesOf(tx: Database, ending: EndingRow) {
  const pushes = await endedPushesOf(tx, {
    sessionId: ending.sessionId,
    ids: ending.openPushIds,
    since: ending.createdAt,
  });
  const before = new Map(
    (ending.work ?? []).flatMap((item) =>
      item.kind === "push" ? [[item.pushId, item] as const] : [],
    ),
  );
  const read = pushes.map(
    (push): EndingWork => ({
      kind: "push",
      pushId: push.id,
      outcome: pushOutcome(push, before.get(push.id)),
    }),
  );
  return { pushes, read };
}

/**
 * One look at a session that waits at its last save (cut-turn-wait.ts). Once
 * all its work is confirmed it goes on from there. When something nobody can
 * look up is left, or GitHub has not said in time, its people are told once,
 * and from then on only a person's message takes it on. A session that went
 * on meanwhile, whoever took it, is left as it is.
 */
async function settleAtSave(
  tx: Database,
  parts: SessionEndingParts,
  session: SessionRow,
  ending: EndingRow,
  now: Date,
): Promise<boolean> {
  const save = async (values: Partial<EndingRow>) => {
    await tx
      .update(sessionEndings)
      .set(values)
      .where(eq(sessionEndings.receiptId, ending.receiptId));
  };
  if (ending.toldAt !== null) {
    const work = await withReceipts(
      tx,
      parts,
      ending.receiptId,
      session,
      ending.work ?? [],
    );
    await save({
      work,
      nextLookAt: receiptsLookAt(work, ending.toldAt, now),
      readDueAt: null,
    });
    return false;
  }
  if (
    ending.continuedAt !== null ||
    session.admissionState !== "recovery_required"
  ) {
    await save({ nextLookAt: null, readDueAt: null });
    return false;
  }
  const { pushes, read } = await pushesOf(tx, ending);
  const work = [
    ...read,
    ...(ending.work ?? []).filter((item) => item.kind !== "push"),
  ];
  const has = (outcome: EndingWork["outcome"]) =>
    work.some((item) => item.outcome === outcome);
  if (!has("unread") && !has("open") && !has("unknown")) {
    const point = await savedPointOf(tx, session);
    if (point === null) await save({ work, nextLookAt: null });
    else {
      const waited = { receiptId: ending.receiptId, work };
      await goOnFromSave(tx, session, point, { waited, work, now });
    }
    return false;
  }
  const since = (ending.goneAt ?? ending.createdAt).getTime();
  if (!has("unknown") && now.getTime() < since + ENDING_CONFIRM_MS) {
    await save({
      work,
      nextLookAt: new Date(now.getTime() + LOOK_AGAIN_MS),
      // One a read is under way for keeps its lease.
      readDueAt: has("unread") ? (ending.readDueAt ?? now) : null,
    });
    return false;
  }
  const settled = askedNoMore(work);
  await save({
    work: settled,
    toldAt: now,
    nextLookAt: receiptsLookAt(settled, now, now),
    readDueAt: null,
  });
  if (await hidden(tx, session.id)) return false;
  const left = unconfirmedOf(settled);
  const told = await parts.tellAtSave(tx, {
    endingId: ending.receiptId,
    sessionId: session.id,
    turnId: ending.turnId,
    savedAt: ending.savedAt ?? ending.createdAt,
    work: await namedWork(tx, left),
  });
  return told || tell(tx, parts, session, ending, left, pushes);
}

/**
 * When work told as unconfirmed is next looked at for the receipt of its end,
 * which the service may still write as long as it has the call in hand.
 */
function receiptsLookAt(
  work: readonly EndingWork[],
  toldAt: Date | null,
  now: Date,
): Date | null {
  const waits = work.some(
    (item) =>
      item.kind === "tool" &&
      item.requestIds !== undefined &&
      item.outcome === "unknown",
  );
  return waits &&
    toldAt !== null &&
    now.getTime() < toldAt.getTime() + ENDING_CONFIRM_MS
    ? new Date(now.getTime() + LOOK_AGAIN_MS)
    : null;
}

/**
 * The work with the end of each GitHub call whose receipt came after its
 * people were told, apart from those of its tool that are still unknown, and
 * what they were told saying so.
 */
async function withReceipts(
  tx: Database,
  parts: SessionEndingParts,
  endingId: string,
  session: SessionRow,
  work: readonly EndingWork[],
): Promise<EndingWork[]> {
  const calls = work.flatMap((item) =>
    item.kind === "tool" && item.outcome === "unknown"
      ? (item.requestIds ?? []).map((id) => ({
          server_id: GITHUB_MCP_SERVER,
          tool: item.tool,
          request_id: id,
        }))
      : [],
  );
  if (calls.length === 0) return [...work];
  const ended = new Map(
    rowsOf<{ request_id: string; outcome: "done" | "not_done" }>(
      await tx.execute(sql`
        SELECT c.request_id,
          CASE s.status WHEN 'succeeded' THEN 'done' ELSE 'not_done' END AS outcome
        FROM jsonb_to_recordset(${JSON.stringify(calls)}::jsonb)
          AS c(server_id text, tool text, request_id text)
        JOIN receipts s ON s.request_id = c.request_id
          AND s.status IN ('succeeded', 'failed')
          AND s.target_ref->>'session_id' = ${session.id}
          AND ${tellsGitHubCallEnd}`),
    ).map(({ request_id, outcome }) => [request_id, outcome]),
  );
  if (ended.size === 0) return [...work];
  const known = work.flatMap((item): EndingWork[] => {
    if (item.kind !== "tool" || item.outcome !== "unknown") return [item];
    const { requestIds } = item;
    if (requestIds === undefined) return [item];
    return (["done", "not_done", "unknown"] as const).flatMap((outcome) => {
      const ids = requestIds.filter(
        (id) => (ended.get(id) ?? "unknown") === outcome,
      );
      return ids.length === 0 ? [] : [{ ...item, outcome, requestIds: ids }];
    });
  });
  const all = lateWorkOf(known);
  const tools = lateWorkOf(known.filter(({ kind }) => kind === "tool"));
  if (all && tools) {
    await parts.cameOut(tx, endingId, { all, tools }, (userId) =>
      readerNow(tx, parts, session, userId),
    );
  }
  return known;
}

async function readerNow(
  tx: Database,
  parts: SessionEndingParts,
  session: SessionRow,
  userId: string,
): Promise<Pick<EndingNotice, "memberOf"> | null> {
  const { workspaceId } = session;
  if (workspaceId === null) return null;
  const [release] = await tx
    .select({
      agentId: sql<
        string | null
      >`${agentIdOfRelease(sql`${sessions}.agent_release_id`)}`,
    })
    .from(sessions)
    .where(eq(sessions.id, session.id));
  const { sees, memberOf } = await seesSession(tx, parts.people(tx).members, {
    session,
    workspaceId,
    agentId: release?.agentId ?? null,
    userId,
  });
  if (!sees) return null;
  return memberOf === undefined ? {} : { memberOf };
}

async function hidden(tx: Database, sessionId: string): Promise<boolean> {
  const [row] = rowsOf<{ hidden: boolean }>(
    await tx.execute(
      sql`SELECT ${sessionCleanedUp(sql`${sessionId}::uuid`)} AS hidden`,
    ),
  );
  return row?.hidden === true;
}

/**
 * A scheduler from before a close stood whatever its worker left put the
 * session back to waiting for a decision and failed the close. It is closed
 * here, as that exit would now, unless anything was asked of the session
 * since. False when the session is no longer this ending's.
 */
async function closeAgain(
  tx: Database,
  parts: SessionEndingParts,
  session: SessionRow,
  ending: EndingRow,
  now: Date,
): Promise<boolean> {
  if (
    session.executionId !== null ||
    (session.admissionState !== "recovery_required" &&
      session.admissionState !== "active")
  ) {
    return false;
  }
  const [receipt] = await tx
    .select()
    .from(receipts)
    .where(eq(receipts.id, ending.receiptId))
    .for("update");
  if (receipt?.status !== "failed") return false;
  const [since] = rowsOf<{ used: boolean }>(
    await tx.execute(sql`
      SELECT (
        EXISTS (SELECT 1 FROM turns t
          WHERE t.session_id = ${session.id}::uuid
            AND t.created_at > ${receipt.createdAt.toISOString()}::timestamptz)
        OR EXISTS (SELECT 1 FROM attempts a
          WHERE a.session_id = ${session.id}::uuid
            AND a.started_at > ${receipt.createdAt.toISOString()}::timestamptz)
        OR EXISTS (SELECT 1 FROM receipts r
          WHERE r.owner_id = ${receipt.ownerId}
            AND r.created_at > ${receipt.createdAt.toISOString()}::timestamptz
            AND r.operation IN ('pause', 'close', 'resume', 'terminate', 'recovery_decision')
            AND r.target_ref->>'session_id' = ${session.id})
      ) AS used`),
  );
  if (since?.used !== false) return false;
  await tx
    .update(sessions)
    .set({
      revision: sql`${sessions.revision} + 1`,
      ...closedSession("cut_drain"),
      ...(await retainedIfUnsaved(tx, session)),
      updatedAt: now,
    })
    .where(eq(sessions.id, session.id));
  await tx
    .update(receipts)
    .set({
      status: "succeeded",
      error: null,
      result: await finishClose(tx, session, { receiptId: receipt.id, now }),
      updatedAt: now,
    })
    .where(eq(receipts.id, receipt.id));
  await recordStatus(tx, {
    sessionId: session.id,
    phase: "stopped",
    extra: { admission_state: "closed" },
    turnRowId: null,
    now,
  });
  await parts.workClosed(tx, session.id);
  if (!(await recordDrainedTaskClose(tx, session, receipt.id))) {
    await parts.stoppedOutside(tx, {
      sessionId: session.id,
      kind: "ended",
      actorUserId:
        receiptActorSchema.safeParse(receipt.actor).data?.actor_user_id ?? null,
      key: receipt.id,
    });
  }
  return true;
}

type Call = {
  server_id: string;
  workspace_server_id: string | null;
  tool: string;
  /** Whose connection each went out on, as its receipt names it. */
  accounts: (
    | { connection_owner: null }
    | Parameters<typeof usedSubjectOf>[0]
  )[];
  /** When it went out, of the only call no receipt says the end of. */
  only_at: Date | string | null;
  /** The requests of those no receipt says the end of, if all have one. */
  request_ids: string[] | null;
};

const OPEN_PULL_REQUEST = "open_pull_request";

/**
 * The calls the turn the ending cut had sent out and no result came back
 * for, by name: MCP tools, save those their server marks read-only, and
 * `other` for a request of the agent's own to an allowed address, unless
 * public web read opened every one. None for a turn that ended by itself.
 * Null while the stream's calls are not all in `tool_calls` yet, unless
 * `late`.
 */
async function cutTurnCalls(
  tx: Database,
  session: SessionRow,
  turnId: number | null,
  late: boolean,
): Promise<EndingWork[] | null> {
  if (turnId === null) return [];
  const [turn] = await tx.select().from(turns).where(eq(turns.id, turnId));
  if (
    !turn ||
    !(
      turn.status === "outcome_unknown" ||
      // What a scheduler from before a kill's turn read unknown wrote.
      (turn.status === "failed" &&
        (turn.terminalReason === WORKER_OWNERSHIP_LOST_REASON ||
          turn.terminalReason === TURN_WORKER_GONE_REASON))
    )
  ) {
    return [];
  }
  const [progress] = rowsOf<{ read: boolean }>(
    await tx.execute(sql`
      SELECT coalesce((SELECT applied_through FROM tool_call_progress), 0)
        >= coalesce((SELECT max(e.id) FROM events e WHERE e.session_id = ${session.id}::uuid), 0) AS read`),
  );
  if (!progress?.read && !late && (await calledOut(tx, session, turn))) {
    return null;
  }
  return unfinishedCalls(
    tx,
    session,
    turn,
    sql`
      SELECT c.name, e.created_at AS result_at,
        c.attempt_key = ${turn.attemptId ?? ""}
          AND c.created_at >= ${turn.createdAt.toISOString()}::timestamptz AS in_turn
      FROM tool_calls c LEFT JOIN events e ON e.id = c.result_event_id
      WHERE c.session_id = ${session.id}::uuid`,
  );
}

/**
 * The same, of a turn its worker interrupted because a request it waited on
 * expired, as that turn is finalized: its frames are all in, the projection
 * may not have read them. A call asked for and never let run went nowhere.
 * What the engine says of a call it dropped is a failed result, so one from
 * after the expiry says nothing of the call unless it succeeded.
 */
async function expiredTurnCalls(
  tx: Database,
  session: SessionRow,
  turn: TurnRow,
): Promise<EndingWork[]> {
  const [ranOut] = await tx
    .select({ at: min(pendingRequests.expiresAt) })
    .from(pendingRequests)
    .where(
      and(
        eq(pendingRequests.turnId, turn.id),
        ranOutLive(pendingRequests, await dbNow(tx)),
      ),
    );
  return unfinishedCalls(
    tx,
    session,
    turn,
    callsInEvents(session, turn, ranOut?.at ?? (await dbNow(tx))),
  );
}

/**
 * SQL: the turn's calls and when each came back, read from its frames, which
 * the caller knows are all in. A failed result from after `cutAt` is not one:
 * the engine writes it for the call it dropped.
 */
function callsInEvents(
  session: SessionRow,
  turn: TurnRow,
  cutAt: Date | null,
): SQL {
  const ofTurn = sql`e.session_id = ${session.id}::uuid AND e.turn_id = ${turn.id}`;
  const fields = eventWithNeutralFields(sql`e`);
  return sql`
      SELECT used.name, true AS in_turn, (
        SELECT min(back.created_at) FROM (
          SELECT e.created_at, ${fields}->'tool_result' AS result
          FROM events e WHERE ${ofTurn} AND e.type = 'tool_result'
        ) back
        WHERE back.result->>'tool_call_id' = used.id
          AND (${cutAt === null ? sql`true` : sql`back.created_at < ${cutAt.toISOString()}::timestamptz`}
            OR back.result->'is_error' = 'false'::jsonb)
      ) AS result_at
      FROM (
        SELECT ${fields}->'tool_call'->>'id' AS id,
          ${fields}->'tool_call'->>'name' AS name
        FROM events e WHERE ${ofTurn} AND e.type = 'tool_use'
      ) used
      WHERE NOT EXISTS (SELECT 1 FROM ${pendingRequests} p
        WHERE p.turn_id = ${turn.id} AND p.tool_use_id = used.id
          AND (p.answer->>'decision' IS DISTINCT FROM 'allow'
            OR p.settled_outcome = 'cancelled'))`;
}

/** The outcome of a push as the platform's own record of it has it. */
const pushOutcome = (push: EndedPush, known?: EndingWork) =>
  push.state !== "lost"
    ? push.state
    : known === undefined || known.outcome === "open"
      ? ("unread" as const)
      : known.outcome;

/**
 * What a turn its worker left was doing outside, as that worker is seen gone:
 * its pushes with the end the platform knows, and its calls with no result.
 * The one call to open a pull request is GitHub's to say the end of; of two
 * nobody could tell which one it answers for.
 */
export async function goneTurnWork(
  tx: Database,
  session: SessionRow,
  turn: TurnRow,
): Promise<{ work: EndingWork[]; pushIds: string[] }> {
  const [interrupt] = await tx
    .select({ at: min(controlIntents.issuedAt) })
    .from(controlIntents)
    .where(
      and(
        eq(controlIntents.targetTurnId, turn.id),
        eq(controlIntents.kind, "interrupt"),
      ),
    );
  const calls = await unfinishedCalls(
    tx,
    session,
    turn,
    callsInEvents(session, turn, interrupt?.at ?? null),
    { asksGitHub: true },
  );
  const pushIds = await pushIdsOfTurn(tx, session.id, turn.sequence);
  const pushes = await endedPushesOf(tx, {
    sessionId: session.id,
    ids: pushIds,
    since: await dbNow(tx),
  });
  return {
    work: [
      ...pushes.map(
        (push): EndingWork => ({
          kind: "push",
          pushId: push.id,
          outcome: pushOutcome(push),
        }),
      ),
      ...calls,
    ],
    pushIds,
  };
}

/**
 * SQL: the receipts of the turn's MCP calls, each from before it went out. Not
 * Werft's own server's: it writes one in the transaction that does the work,
 * so nothing is left to confirm.
 */
const callsOf = (session: SessionRow, turn: TurnRow) => sql`
    SELECT r.request_id, r.created_at,
      r.result->>'server_id' AS server_id,
      r.result->>'workspace_server_id' AS workspace_server_id,
      r.result->>'tool' AS tool,
      jsonb_build_object(
        'connection_owner', r.result->'connection_owner',
        'agent_id', r.result->'agent_id',
        'connection_user_id', r.result->'connection_user_id') AS account
    FROM receipts r
    WHERE r.owner_id = ${session.ownerId}
      AND r.created_at >= ${turn.createdAt.toISOString()}::timestamptz
      AND r.operation = 'call_mcp' AND r.status = 'accepted'
      AND r.result->>'server_id' IS DISTINCT FROM ${WERFT_MCP_SERVER}
      AND r.target_ref->>'session_id' = ${session.id}
      AND r.target_ref->>'turn_id' = ${String(turn.sequence)}`;

async function calledOut(tx: Database, session: SessionRow, turn: TurnRow) {
  return (
    rowsOf(await tx.execute(sql`${callsOf(session, turn)} LIMIT 1`)).length > 0
  );
}

/**
 * The calls whose tool the server marks read-only to every account they went
 * out on: it lists an agent's or a person's own connection tools of its own.
 * A receipt that names no account is read as the workspace's.
 */
async function readOnlyCalls(
  tx: Database,
  calls: readonly Call[],
): Promise<Set<Call>> {
  const ids = calls.flatMap(({ workspace_server_id: id }) => id ?? []);
  if (ids.length === 0) return new Set();
  const servers = await tx
    .select()
    .from(workspaceMcpServers)
    .where(inArray(workspaceMcpServers.id, ids));
  const subjectOf = (account: Call["accounts"][number]) =>
    account.connection_owner === null
      ? WORKSPACE_MCP_WORKSPACE_REF
      : usedSubjectOf(account);
  const connections = await tx
    .select()
    .from(workspaceMcpConnections)
    .where(
      and(
        inArray(workspaceMcpConnections.serverId, ids),
        inArray(
          workspaceMcpConnections.subject,
          calls.flatMap(({ accounts }) => accounts.map(subjectOf)),
        ),
      ),
    );
  return new Set(
    calls.filter(({ workspace_server_id, tool, accounts }) => {
      const server = servers.find(({ id }) => id === workspace_server_id);
      return (
        server !== undefined &&
        accounts.every((account) => {
          const subject = subjectOf(account);
          if (subject === WORKSPACE_MCP_WORKSPACE_REF)
            return toolRulesOf(server).readOnly.includes(tool);
          const connection = connections.find(
            (own) => own.serverId === server.id && own.subject === subject,
          );
          return (
            connection !== undefined &&
            toolRulesOf(listedTo(server, connection)).readOnly.includes(tool)
          );
        })
      );
    }),
  );
}

/**
 * The turn's calls out with no result, by name. `streamed` is what its
 * stream has of the session's: `name`, `result_at`, and `in_turn` for one
 * this turn made.
 */
async function unfinishedCalls(
  tx: Database,
  session: SessionRow,
  turn: TurnRow,
  streamed: SQL,
  { asksGitHub = false }: { asksGitHub?: boolean } = {},
): Promise<EndingWork[]> {
  const other: EndingWork[] =
    turn.forwardAllowedAt === null || (await onlyReadTheWeb(tx, turn))
      ? []
      : [{ kind: "other", outcome: "unknown" }];
  if (!(await calledOut(tx, session, turn))) return other;
  // A call came back when its tool has a result from after the last receipt
  // and no use without one; a GitHub call also when the service wrote the
  // receipt of its end. A git push's end is told by its own row.
  const unfinished = rowsOf<Call>(
    await tx.execute(sql`
      WITH called AS (
        SELECT c.*, (c.request_id IS NOT NULL AND (EXISTS (
            SELECT 1 FROM receipts s
            WHERE s.request_id = c.request_id
              AND ${tellsGitHubCallEnd}
              AND s.target_ref->>'session_id' = ${session.id})
          OR EXISTS (SELECT 1 FROM session_pushes p
            WHERE p.request_id = c.request_id
              AND p.session_id = ${session.id}::uuid))) AS recorded
        FROM (${callsOf(session, turn)}) c
      ),
      streamed AS (${streamed}),
      tools AS (
        SELECT server_id, workspace_server_id, tool, max(created_at) AS last_at,
          jsonb_agg(DISTINCT account) AS accounts,
          bool_and(recorded) AS recorded,
          CASE WHEN count(*) FILTER (WHERE NOT recorded) = 1
            THEN max(created_at) FILTER (WHERE NOT recorded) END AS only_at,
          CASE WHEN bool_and(request_id IS NOT NULL)
            THEN jsonb_agg(request_id) FILTER (WHERE NOT recorded) END AS request_ids
        FROM called GROUP BY server_id, workspace_server_id, tool
      )
      SELECT server_id, workspace_server_id, tool, accounts, only_at, request_ids
      FROM tools
      WHERE NOT recorded AND (
        EXISTS (SELECT 1 FROM streamed c
          WHERE c.in_turn AND c.result_at IS NULL
            AND right(c.name, length(tools.tool) + 2) = '__' || tools.tool)
        OR NOT EXISTS (SELECT 1 FROM streamed c
          WHERE c.result_at >= tools.last_at
            AND right(c.name, length(tools.tool) + 2) = '__' || tools.tool))
      ORDER BY server_id, tool`),
  );
  const onlyRead = await readOnlyCalls(tx, unfinished);
  const tools = unfinished.flatMap((call): EndingWork[] => {
    if (onlyRead.has(call)) return [];
    const github = call.server_id === GITHUB_MCP_SERVER;
    const named = {
      kind: "tool" as const,
      server: github ? "GitHub" : call.server_id,
      tool: call.tool,
      ...(github &&
        LATE_WORK_OF_TOOL[call.tool] !== undefined &&
        call.request_ids !== null && { requestIds: call.request_ids }),
    };
    return asksGitHub &&
      github &&
      call.tool === OPEN_PULL_REQUEST &&
      call.only_at !== null
      ? [
          {
            ...named,
            outcome: "unread",
            calledAt: new Date(call.only_at).toISOString(),
          },
        ]
      : [{ ...named, outcome: "unknown" }];
  });
  return [...tools, ...other];
}

/**
 * A turn that ended on a request that expired is told of in one line to
 * whoever its park's line goes to (tellParkExpired). When that cut off work
 * outside whose end nobody can confirm the line says so, and whoever the work
 * was for is noted as told: by that line, which their inbox stands in for if
 * it does not reach them, or as of a closed session's. In the transaction
 * that ends the turn, which holds the session row.
 */
export async function tellWaitEnded(
  tx: Database,
  parts: SessionEndingParts & {
    approvals: Parameters<typeof tellParkExpired>[1];
  },
  at: { sessionId: string; turnRowId: number },
): Promise<void> {
  const [session] = await tx
    .select()
    .from(sessions)
    .where(eq(sessions.id, at.sessionId));
  const [turn] = await tx
    .select()
    .from(turns)
    .where(eq(turns.id, at.turnRowId));
  if (!session || !turn) return;
  const left = await expiredTurnCalls(tx, session, turn);
  const cut = left.length > 0;
  await tellParkExpired(tx, parts.approvals, at, { stage: "ended", cut });
  if (!cut || (await hidden(tx, session.id))) return;
  const now = await dbNow(tx);
  const [ending] = await tx
    .insert(sessionEndings)
    .values({
      receiptId: randomUUID(),
      sessionId: session.id,
      turnId: turn.id,
      openPushIds: [],
      work: left,
      toldAt: now,
      nextLookAt: null,
      createdAt: now,
    })
    .returning();
  if (ending) await tell(tx, parts, session, ending, left, []);
}

/**
 * Tells whoever the work another agent handed the session was for, once, that
 * nobody can say yet whether it finished: its worker is silent and was not
 * seen gone (`silentSince`). Nothing is ended by it. True when it told anyone.
 */
export async function tellSilentHanded(
  db: Database,
  parts: SessionEndingParts,
  sessionId: string,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [session] = await tx
      .select()
      .from(sessions)
      .where(eq(sessions.id, sessionId))
      .for("update");
    if (!session) return false;
    const [silent] = await tx
      .select({ since: silentSince(sessionAlias("sessions")) })
      .from(sessions)
      .where(
        and(
          eq(sessions.id, sessionId),
          sql`NOT ${toldSilent(sessionAlias("sessions"))}`,
        ),
      );
    const [turn] = await tx
      .select({ id: turns.id })
      .from(turns)
      .where(eq(turns.sessionId, sessionId))
      .orderBy(desc(turns.sequence))
      .limit(1);
    if (!silent?.since || !turn || (await hidden(tx, sessionId))) return false;
    const [ending] = await tx
      .insert(sessionEndings)
      .values({
        receiptId: randomUUID(),
        sessionId,
        turnId: turn.id,
        openPushIds: [],
        toldAt: DB_NOW,
        nextLookAt: null,
        createdAt: silent.since,
      })
      .returning();
    return ending !== undefined && tell(tx, parts, session, ending, [], []);
  });
}

/**
 * Tells whoever the work that is left was for (`askersOf`): one notice each,
 * however much of it was theirs. One who reads an expired request's line has
 * that for their message; while nobody can say whether they do, the inbox
 * judges it as they open it.
 */
async function tell(
  tx: Database,
  parts: SessionEndingParts,
  session: SessionRow,
  ending: EndingRow,
  left: readonly EndingWork[],
  pushes: readonly EndedPush[],
): Promise<boolean> {
  const turnOfPush = new Map(pushes.map((push) => [push.id, push.turnId]));
  const turnIds = new Set(
    left.flatMap((item) => {
      const turnId =
        item.kind === "push"
          ? (turnOfPush.get(item.pushId) ?? ending.turnId)
          : ending.turnId;
      return turnId === null ? [] : [turnId];
    }),
  );
  const cause = causeOf({ ...session, ...ending });
  if (cause === "handed_unconfirmed" && ending.turnId !== null) {
    turnIds.add(ending.turnId);
  }
  const people = new Map<UserId, EndingAskedAs>();
  for (const turnId of turnIds) {
    for (const { as, userId } of await askersOf(tx, turnId)) {
      if (people.get(userId) !== "requester") people.set(userId, as);
    }
  }
  const { workspaceId } = session;
  if (people.size === 0 || workspaceId === null) return false;
  const [facts] = await tx
    .select({
      agentName: agentNameOfRelease(sql`${sessions}.agent_release_id`),
      agentId: sql<
        string | null
      >`(SELECT r.agent_id FROM agent_releases r WHERE r.id = ${sessions}.agent_release_id)`,
    })
    .from(sessions)
    .where(eq(sessions.id, session.id));
  const agentId = facts?.agentId ?? null;
  const named =
    ending.savedAt !== null
      ? await namedWork(tx, left)
      : await unconfirmedWorkOf(tx, session.id);
  const urls = named.flatMap((item) =>
    "url" in item && item.url !== null ? [item.url] : [],
  );
  const { subjects, members } = parts.people(tx);
  const note = async (
    userId: UserId,
    askedAs: EndingAskedAs,
    way: "slack" | "inbox",
  ) => {
    await tx
      .insert(sessionEndingNotices)
      .values({ receiptId: ending.receiptId, userId, askedAs, way })
      .onConflictDoNothing();
  };
  for (const [userId, as] of people) {
    const { sees, unconfirmed, memberOf } = await seesSession(tx, members, {
      session,
      workspaceId,
      agentId,
      userId,
    });
    const [line] = rowsOf<{ read: boolean | null }>(
      await tx.execute(
        sql`SELECT ${parts.readsExpiredLine(
          {
            sessionId: sql`${session.id}::uuid`,
            turnId: sql`${ending.turnId}::bigint`,
            userId: sql`${userId}::uuid`,
          },
          sql`${unconfirmed ? null : sees}::boolean`,
        )} AS read`,
      ),
    );
    if (line?.read !== false) {
      await note(userId, as, line?.read === true ? "slack" : "inbox");
      continue;
    }
    const subject =
      agentId === null || as === "workspace_admin"
        ? null
        : await subjects({ workspaceId, agentId, userId });
    const [told] = await tx
      .select({
        title: sql<string | null>`${parts.servedTitle("sessions", {
          db: tx,
          viewer: { userId, apiKeyId: null },
        })}`,
      })
      .from(sessions)
      .where(eq(sessions.id, session.id));
    const sent =
      agentId === null || as === "workspace_admin" || subject === null
        ? "no_app"
        : await parts.endingDm(tx, {
            receiptId: ending.receiptId,
            sessionId: sees ? session.id : null,
            workspaceId,
            agentId,
            userId,
            as,
            subject,
            ...(memberOf === undefined ? {} : { memberOf }),
            tells: ENDING_TELLS[cause],
            text: (locale) =>
              endingNoticeText(locale, {
                cause,
                as,
                agentName: facts?.agentName ?? "",
                session: sees ? { title: told?.title ?? null } : null,
                sessionId: session.id,
                endedAt: slackDateTime(ending.createdAt),
                kinds: kindsOf(left),
              }),
            urls: sees ? urls : [],
          });
    await note(userId, as, sent === "no_app" ? "inbox" : "slack");
  }
  return true;
}

type Told = { as: EndingAskedAs; userId: UserId };

/**
 * Who asked for the turn's work while they are a member; else the agent's
 * managers: it was the agent's own, or nobody who asked is left to tell; else,
 * for an agent with none, the workspace's.
 */
export async function askersOf(tx: Database, turnId: number): Promise<Told[]> {
  const place = await turnRowPlace(tx, async () => [], turnId);
  if (place === null || place.workspaceId === null) return [];
  const requester =
    place.place === "scheduled"
      ? null
      : (place.requesterUserId?.toLowerCase() ?? null);
  const admins: Told[] = [];
  const workspaceAdmins: Told[] = [];
  // The requester comes first, if at all.
  for await (const page of approverCandidatePages(
    tx,
    place.workspaceId,
    place.agentId,
    requester,
  )) {
    for (const candidate of page) {
      const userId = parseUserId(candidate.userId.toLowerCase());
      if (userId === requester) return [{ as: "requester", userId }];
      // The pages name no one else but the workspace's owners.
      if (relationHolds("agent", candidate.agentRelation, "team_member"))
        admins.push({ as: "agent_admin", userId });
      else workspaceAdmins.push({ as: "workspace_admin", userId });
    }
  }
  return admins.length > 0 ? admins : workspaceAdmins;
}

/**
 * Whether the person sees the session now, as the session list judges it.
 * `memberOf` names the private channels they have to be in still as a direct
 * message goes; `unconfirmed`, only Slack can say whether they are in now.
 */
async function seesSession(
  tx: Database,
  members: AnswerMembershipCheck,
  at: {
    session: SessionRow;
    workspaceId: string;
    agentId: string | null;
    userId: string;
  },
): Promise<{
  sees: boolean;
  unconfirmed?: boolean;
  memberOf?: { agentId: string; channelId: string }[];
}> {
  const { session, workspaceId, agentId, userId } = at;
  const who = await turnSubmitter(tx, workspaceId, userId, null, null);
  if (who === null) return { sees: false };
  const usable =
    agentId !== null &&
    (await usageOf(tx, { workspaceId, agentId, who, lock: false })).allowed;
  const shares = createPostgresSessionShareStore(tx);
  const channels = await shares.privateChannels(session.ownerId, session.id);
  const answers = await Promise.all(
    channels.map((channel) =>
      members.answerMembership({
        workspaceId,
        agentId: channel.agentId,
        channelId: channel.channelId,
        userId,
      }),
    ),
  );
  const sees = await shares.visibleTo(session.ownerId, session.id, {
    userId,
    apiKeyId: null,
    agentIds: usable ? [agentId] : [],
    privateChannels: channels.flatMap(({ conversationId }, index) =>
      answers[index] === "member" || answers[index] === "unconfirmed"
        ? [conversationId]
        : [],
    ),
  });
  // Someone who sees it from outside a channel is its holder, asked of nobody.
  const inChannels = answers.every(
    (answer) => answer === "member" || answer === "unconfirmed",
  );
  if (!sees || channels.length === 0 || !inChannels) return { sees };
  return {
    sees,
    unconfirmed: answers.includes("unconfirmed"),
    memberOf: channels.map((channel) => ({
      agentId: channel.agentId,
      channelId: channel.channelId,
    })),
  };
}
