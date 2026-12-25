import {
  type EndingAskedAs,
  endingNoticeText,
  GITHUB_MCP_SERVER,
  parseUserId,
  receiptActorSchema,
  slackDateTime,
  TURN_WORKER_GONE_REASON,
  type UserId,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  type AnswerMembershipCheck,
  type EndingWork,
  WORKER_OWNERSHIP_LOST_REASON,
} from "@werft-ai/platform";
import { and, asc, eq, inArray, lte, sql } from "drizzle-orm";
import {
  approverCandidatePages,
  createPostgresSessionShareStore,
  turnRowPlace,
  turnSubmitter,
} from "../access-control/index.ts";
import { type EndedPush, endedPushesOf } from "../action/index.ts";
import { agentNameOfRelease } from "../agents/index.ts";
import { DB_NOW, dbNow } from "../db-clock.ts";
import { toolRulesOf } from "../extensions/index.ts";
import type { Database } from "../queries.ts";
import {
  receipts,
  sessionEndingNotices,
  sessionEndings,
  sessions,
  turns,
  workspaceMcpServers,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { usageOf } from "../usage/index.ts";
import type { ApprovalWaitSubjects } from "./approval-reminders.ts";
import {
  finishClose,
  recordDrainedTaskClose,
  retainedIfUnsaved,
} from "./close-control.ts";
import { closedSession } from "./closed-session.ts";
import { onlyReadTheWeb } from "./egress-accesses.ts";
import { kindsOf, unconfirmedOf, unconfirmedWorkOf } from "./ending-rows.ts";
import { sessionHidden } from "./hidden-session.ts";
import type { OutsideStopParticipation } from "./outside-stop.ts";
import { recordStatus } from "./session-events.ts";
import type { SessionSourceParticipation } from "./source-participation.ts";

/**
 * How long an ending waits, from its execution's end, for the platform to
 * finish a push it had begun and for GitHub to answer, before the person is
 * told that nobody could confirm it: a push runner's lease, after which the
 * platform itself stops counting on it.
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
  /** A workspace's admins are told in the console alone. */
  as: Exclude<EndingAskedAs, "workspace_admin">;
  subject: { installationId: string; slackUserId: string };
  /** As `ApprovalWaitNotices.dm` has it. */
  memberOf?: { agentId: string; channelId: string }[];
  text: (locale: UserLocale) => string;
  /** Where on GitHub they can look; none for one who cannot see it. */
  urls: readonly string[];
};

export type SessionEndingParts = OutsideStopParticipation &
  Pick<SessionSourceParticipation, "servedTitle"> & {
    /** Read on the pass's own transaction, never a second connection. */
    people(tx: Database): {
      subjects: ApprovalWaitSubjects;
      members: AnswerMembershipCheck;
    };
    endingDm(
      tx: Database,
      notice: EndingNotice,
    ): Promise<"enqueued" | "duplicate" | "no_app">;
  };

type EndingRow = typeof sessionEndings.$inferSelect;
type SessionRow = typeof sessions.$inferSelect;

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
      : ending.work.filter(
          (item) => item.kind === "tool" || item.kind === "other",
        );
  // The stream's last calls are not all read yet.
  if (calls === null) {
    await save({ goneAt, nextLookAt: inMs(LOOK_AGAIN_MS) });
    return false;
  }
  const pushes = await endedPushesOf(tx, {
    sessionId: session.id,
    ids: ending.openPushIds,
    since: ending.createdAt,
  });
  const before = new Map(
    (ending.work ?? []).flatMap((item) =>
      "pushRequestId" in item ? [[item.pushRequestId, item] as const] : [],
    ),
  );
  const read = pushes.map((push): EndingWork => {
    const known = before.get(push.id);
    return {
      kind: push.step,
      pushRequestId: push.id,
      outcome:
        push.state !== "lost"
          ? push.state
          : known === undefined ||
              known.kind !== push.step ||
              known.outcome === "open"
            ? "unread"
            : known.outcome,
    };
  });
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
  // says after this changes the record alone.
  const settled = work.map(
    (item): EndingWork =>
      item.outcome === "unread" ? { ...item, outcome: "unknown" } : item,
  );
  const left = unconfirmedOf(settled);
  const tells = ending.toldAt === null && left.length > 0;
  await save({
    goneAt,
    work: settled,
    toldAt: ending.toldAt ?? (tells ? now : null),
    nextLookAt: open ? inMs(LOOK_AGAIN_TOLD_MS) : null,
    readDueAt: unread ? (ending.readDueAt ?? now) : null,
  });
  if (!tells || (await hidden(tx, session.id))) return false;
  return tell(tx, parts, session, ending, left, pushes);
}

async function hidden(tx: Database, sessionId: string): Promise<boolean> {
  const [row] = rowsOf(
    await tx.execute(
      sql`SELECT 1 FROM sessions s WHERE s.id = ${sessionId}::uuid AND ${sessionHidden("s")}`,
    ),
  );
  return row !== undefined;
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
};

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
  const other: EndingWork[] =
    turn.forwardAllowedAt === null || (await onlyReadTheWeb(tx, turn))
      ? []
      : [{ kind: "other", outcome: "unknown" }];
  const since = turn.createdAt.toISOString();
  const called = sql`
    SELECT r.request_id, r.created_at,
      r.result->>'server_id' AS server_id,
      r.result->>'workspace_server_id' AS workspace_server_id,
      r.result->>'tool' AS tool
    FROM receipts r
    WHERE r.owner_id = ${session.ownerId}
      AND r.created_at >= ${since}::timestamptz
      AND r.operation = 'call_mcp' AND r.status = 'accepted'
      AND r.target_ref->>'session_id' = ${session.id}
      AND r.target_ref->>'turn_id' = ${String(turn.sequence)}`;
  const [progress] = rowsOf<{ any: boolean; read: boolean }>(
    await tx.execute(sql`
      SELECT EXISTS (${called}) AS any,
        coalesce((SELECT applied_through FROM tool_call_progress), 0)
          >= coalesce((SELECT max(e.id) FROM events e WHERE e.session_id = ${session.id}::uuid), 0) AS read`),
  );
  if (progress?.any !== true) return other;
  if (!progress.read && !late) return null;
  // A call has its receipt before it goes out. It came back when its tool
  // has a result from after the last receipt and no use without one; a
  // GitHub call also when the service wrote its own receipt of it.
  const unfinished = rowsOf<Call>(
    await tx.execute(sql`
      WITH called AS (${called}),
      tools AS (
        SELECT server_id, workspace_server_id, tool, max(created_at) AS last_at,
          bool_and(request_id IS NOT NULL AND EXISTS (
            SELECT 1 FROM receipts s
            WHERE s.request_id = called.request_id
              AND s.operation <> 'call_mcp'
              AND s.target_ref->>'session_id' = ${session.id})) AS recorded
        FROM called GROUP BY server_id, workspace_server_id, tool
      )
      SELECT server_id, workspace_server_id, tool FROM tools
      WHERE NOT recorded AND (
        EXISTS (SELECT 1 FROM tool_calls c
          WHERE c.session_id = ${session.id}::uuid
            AND c.attempt_key = ${turn.attemptId ?? ""}
            AND c.created_at >= ${since}::timestamptz
            AND right(c.name, length(tools.tool) + 2) = '__' || tools.tool
            AND c.result_event_id IS NULL)
        OR NOT EXISTS (SELECT 1 FROM tool_calls c
          JOIN events e ON e.id = c.result_event_id
          WHERE c.session_id = ${session.id}::uuid
            AND right(c.name, length(tools.tool) + 2) = '__' || tools.tool
            AND e.created_at >= tools.last_at))
      ORDER BY server_id, tool`),
  );
  const ids = unfinished.flatMap(({ workspace_server_id: id }) => id ?? []);
  const servers = new Map(
    ids.length === 0
      ? []
      : (
          await tx
            .select()
            .from(workspaceMcpServers)
            .where(inArray(workspaceMcpServers.id, ids))
        ).map((server) => [server.id, server]),
  );
  const tools = unfinished.flatMap((call): EndingWork[] => {
    const server = servers.get(call.workspace_server_id ?? "");
    if (server && toolRulesOf(server).readOnly.includes(call.tool)) return [];
    return [
      {
        kind: "tool",
        server:
          call.server_id === GITHUB_MCP_SERVER ? "GitHub" : call.server_id,
        tool: call.tool,
        outcome: "unknown",
      },
    ];
  });
  return [...tools, ...other];
}

/**
 * Tells whoever the work that is left was for (`askersOf`): one notice each,
 * however much of it was theirs.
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
        "pushRequestId" in item
          ? (turnOfPush.get(item.pushRequestId) ?? ending.turnId)
          : ending.turnId;
      return turnId === null ? [] : [turnId];
    }),
  );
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
      title: sql<string | null>`${parts.servedTitle("sessions")}`,
      agentName: agentNameOfRelease(sql`${sessions}.agent_release_id`),
      agentId: sql<
        string | null
      >`(SELECT r.agent_id FROM agent_releases r WHERE r.id = ${sessions}.agent_release_id)`,
    })
    .from(sessions)
    .where(eq(sessions.id, session.id));
  const agentId = facts?.agentId ?? null;
  const urls = (await unconfirmedWorkOf(tx, session.id)).flatMap((item) =>
    "url" in item && item.url !== null ? [item.url] : [],
  );
  const { subjects, members } = parts.people(tx);
  for (const [userId, as] of people) {
    const { sees, memberOf } = await seesSession(tx, members, {
      session,
      workspaceId,
      agentId,
      userId,
    });
    const subject =
      agentId === null || as === "workspace_admin"
        ? null
        : await subjects({ workspaceId, agentId, userId });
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
            text: (locale) =>
              endingNoticeText(locale, {
                as,
                agentName: facts?.agentName ?? "",
                session: sees ? { title: facts?.title ?? null } : null,
                sessionId: session.id,
                endedAt: slackDateTime(ending.createdAt),
                kinds: kindsOf(left),
              }),
            urls: sees ? urls : [],
          });
    await tx
      .insert(sessionEndingNotices)
      .values({
        receiptId: ending.receiptId,
        userId,
        askedAs: as,
        way: sent === "no_app" ? "inbox" : "slack",
      })
      .onConflictDoNothing();
  }
  return true;
}

type Told = { as: EndingAskedAs; userId: UserId };

/**
 * Who asked for the turn's work while they are a member; else the agent's
 * admins: it was the agent's own, or nobody who asked is left to tell; else,
 * for an agent with none, the workspace's.
 */
async function askersOf(tx: Database, turnId: number): Promise<Told[]> {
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
      // The pages name no one else but the workspace's admins.
      if (candidate.agentAdmin) admins.push({ as: "agent_admin", userId });
      else workspaceAdmins.push({ as: "workspace_admin", userId });
    }
  }
  return admins.length > 0 ? admins : workspaceAdmins;
}

/**
 * Whether the person sees the session now, as the session list judges it.
 * `memberOf` names the private channels only Slack can say they are still
 * in: they see it if they are.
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
  if (!sees || !answers.includes("unconfirmed")) return { sees };
  return {
    sees,
    memberOf: channels.map((channel) => ({
      agentId: channel.agentId,
      channelId: channel.channelId,
    })),
  };
}
