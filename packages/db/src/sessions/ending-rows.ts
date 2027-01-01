import {
  CUT_OFF_TURN_REASONS,
  checkpointBlockReasonSchema,
  type EndingCause,
  LATE_WORK_RESULT_VALUES,
  type LateWorkResult,
  parseSessionId,
  type UnconfirmedWork,
} from "@werft-ai/contracts";
import {
  type EndingLook,
  type EndingNoticeStore,
  type EndingWork,
  repoRefOf,
  type SessionEndingReadStore,
} from "@werft-ai/platform";
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lte,
  type SQL,
  sql,
} from "drizzle-orm";
import {
  agentsNamedInSessions,
  noticeRecipientHolds,
  sessionVisibleTo,
} from "../access-control/index.ts";
import {
  endedPushesOf,
  openPushIdsOf,
  pushedBranchesOf,
} from "../action/index.ts";
import { agentIdOfRelease, agentNameOfRelease } from "../agents/index.ts";
import { OPEN_TURN_STATUSES } from "../control-shared.ts";
import { DB_NOW, fromDbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  catalogRepositories,
  sessionEndingNotices,
  sessionEndings,
  sessionPushes,
  sessions,
  turns,
} from "../schema.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf, withoutJit } from "../statement-rows.ts";
import { sessionCleanedUp } from "./cleanup-hidden.ts";
import { sessionAlias } from "./session-fragments.ts";
import { silentSince } from "./silent-worker.ts";
import type { SessionSourceParticipation } from "./source-participation.ts";

/**
 * Notes that a person ended the session while an execution was still bound
 * to it: what it was doing outside is judged once that execution is gone
 * (settleSessionEndings). In the transaction that ends it, which holds the
 * session row, `session` as it was before; nothing for a session with no
 * execution. Asked again before then, however it is asked, it is the same
 * ending: its work is told once.
 */
export async function recordEnding(
  tx: Database,
  session: { id: string; executionId: string | null },
  receiptId: string,
): Promise<void> {
  if (session.executionId === null) return;
  // The turn still open, else one an earlier exit left unknown.
  const [turn] = await tx
    .select({ id: turns.id })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, session.id),
        inArray(turns.status, [...OPEN_TURN_STATUSES, "outcome_unknown"]),
      ),
    )
    .orderBy(desc(turns.sequence))
    .limit(1);
  const noted = await tx
    .update(sessionEndings)
    .set({ turnId: turn?.id ?? sql`${sessionEndings.turnId}` })
    .where(
      and(
        eq(sessionEndings.sessionId, session.id),
        isNull(sessionEndings.toldAt),
        isNull(sessionEndings.savedAt),
        isNotNull(sessionEndings.nextLookAt),
      ),
    )
    .returning({ id: sessionEndings.receiptId });
  if (noted.length > 0) return;
  await tx.insert(sessionEndings).values({
    receiptId,
    sessionId: session.id,
    turnId: turn?.id ?? null,
    openPushIds: await openPushIdsOf(tx, session.id),
  });
}

/** The session the ending `receiptId` ended. */
export const sessionOfEnding = (receiptId: SQL) =>
  sql`(SELECT se.session_id FROM session_endings se WHERE se.receipt_id = ${receiptId})`;

/** The place in its session of the turn the ending `receiptId` is of. */
export const turnOfEnding = (receiptId: SQL) =>
  sql`(SELECT gt.sequence FROM session_endings se
    JOIN turns gt ON gt.id = se.turn_id WHERE se.receipt_id = ${receiptId})`;

/** The endings whose pushes GitHub is asked about, and what it said. */
export function createPostgresSessionEndingReadStore(
  db: Database,
): SessionEndingReadStore {
  return {
    async claimUnread({ limit, leaseMs }) {
      const claimed = await db.transaction(async (tx) => {
        const due = await tx
          .select({ id: sessionEndings.receiptId })
          .from(sessionEndings)
          .where(lte(sessionEndings.readDueAt, DB_NOW))
          .orderBy(asc(sessionEndings.readDueAt))
          .limit(limit)
          .for("update", { skipLocked: true });
        if (due.length === 0) return [];
        return tx
          .update(sessionEndings)
          .set({ readDueAt: fromDbNow(leaseMs) })
          .where(
            inArray(
              sessionEndings.receiptId,
              due.map(({ id }) => id),
            ),
          )
          .returning();
      });
      return Promise.all(
        claimed.map(async (ending) => {
          const pushes = await endedPushesOf(db, {
            sessionId: ending.sessionId,
            ids: ending.openPushIds,
            since: ending.createdAt,
          });
          const looks = pushes.flatMap((push): EndingLook[] =>
            push.state === "lost"
              ? [
                  {
                    of: "push",
                    pushId: push.id,
                    repositoryId: push.repositoryId,
                    branch: branchOf(push.ref),
                    commit: push.commit,
                  },
                ]
              : [],
          );
          for (const item of ending.work ?? []) {
            if (item.kind !== "tool" || item.outcome !== "unread") continue;
            looks.push({
              of: "pull_request",
              calledAt: new Date(item.calledAt ?? ending.createdAt),
              branches: await pushedBranchesOf(db, ending.sessionId),
            });
          }
          return {
            endingId: ending.receiptId,
            sessionId: ending.sessionId,
            looks,
          };
        }),
      );
    },

    async record(endingId, answers, againInMs) {
      await db.transaction(async (tx) => {
        const [ending] = await tx
          .select()
          .from(sessionEndings)
          .where(eq(sessionEndings.receiptId, endingId))
          .for("update");
        if (!ending) return;
        const work = (ending.work ?? []).map((item): EndingWork => {
          if (item.kind === "other") return item;
          const outcome = answers.find((answer) =>
            answer.of === "push"
              ? item.kind === "push" && answer.pushId === item.pushId
              : item.kind === "tool" && item.calledAt !== undefined,
          )?.outcome;
          return outcome !== undefined &&
            (item.outcome === "unread" || item.outcome === "unknown")
            ? { ...item, outcome }
            : item;
        });
        const unread = work.some((item) => item.outcome === "unread");
        // Its people were told, or a person's message took the session on:
        // the answer changes the record alone.
        const over = ending.toldAt !== null || ending.continuedAt !== null;
        await tx
          .update(sessionEndings)
          .set({
            work,
            readDueAt: unread ? fromDbNow(againInMs) : null,
            // Every answer is in: the reconciler need not wait to see it.
            ...(unread || over ? {} : { nextLookAt: DB_NOW }),
          })
          .where(eq(sessionEndings.receiptId, endingId));
      });
    },
  };
}

const isUnconfirmed = (item: EndingWork) =>
  item.outcome === "open" || item.outcome === "unknown";

/** Of an ending's work, what is left unconfirmed. */
export const unconfirmedOf = (work: readonly EndingWork[] | null) =>
  (work ?? []).filter(isUnconfirmed);

/** The tools whose calls' ends could still come once people were told. */
const lateTools = (work: readonly EndingWork[] | null) =>
  (work ?? []).flatMap((item) =>
    item.kind === "tool" && item.requestIds !== undefined ? [item] : [],
  );

/**
 * How work its people were told is unconfirmed came out since: `tools` once
 * each tool of it did, in every way one of them did; `all` once nothing is
 * left and it all came out the same.
 */
export function lateResultsOf(work: readonly EndingWork[] | null): {
  tools: LateWorkResult[];
  all?: LateWorkResult;
} {
  const left = unconfirmedOf(work);
  if (left.some(({ kind }) => kind === "tool")) return { tools: [] };
  const came = new Set(lateTools(work).map(({ outcome }) => outcome));
  const tools = LATE_WORK_RESULT_VALUES.filter((result) => came.has(result));
  const [all, other] = tools;
  return left.length > 0 || all === undefined || other !== undefined
    ? { tools }
    : { tools, all };
}

/** And what was confirmed as done. */
export const confirmedOf = (work: readonly EndingWork[] | null) =>
  (work ?? []).filter((item) => item.outcome === "done");

/**
 * Whether a push to GitHub can keep what a session cannot save: not without
 * a repository, and not what is too large, which the push's own check
 * refuses too.
 */
export const pushKeepsWork = (
  session: Pick<
    typeof sessions.$inferSelect,
    "repositoryMode" | "checkpointPendingReason"
  >,
): boolean =>
  session.repositoryMode === "repository" &&
  session.checkpointPendingReason !==
    checkpointBlockReasonSchema.enum.workspace_too_large;

/** What an ending whose person was told tells of. */
export const causeOf = (ending: {
  goneAt: Date | null;
  savedAt: Date | null;
  work: readonly EndingWork[] | null;
  /** The agent that handed the session its work. */
  handedByAgentId: string | null;
}): EndingCause =>
  ending.savedAt !== null
    ? ending.handedByAgentId === null
      ? "cut_off"
      : "handed_cut_off"
    : ending.goneAt !== null
      ? "closed"
      : ending.work?.length === 0
        ? "saves_failing"
        : ending.work === null
          ? "handed_unconfirmed"
          : "wait_expired";

/** `causeOf` a `session_endings` row is `saves_failing`, in SQL. */
const tellsSavesFail = () => sql`COALESCE(${sessionEndings.goneAt} IS NULL
  AND ${sessionEndings.savedAt} IS NULL
  AND jsonb_array_length(${sessionEndings.work}) = 0, false)`;

/**
 * `causeOf` a `session_endings` row that was told is `handed_unconfirmed`,
 * in SQL.
 */
export const tellsHandedUnconfirmed =
  () => sql`(${sessionEndings.goneAt} IS NULL
  AND ${sessionEndings.savedAt} IS NULL
  AND ${sessionEndings.work} IS NULL
  AND ${sessionEndings.toldAt} IS NOT NULL)`;

/**
 * Over a `session_endings` row joined to its session: it tells that saves
 * fail, and they have since: nothing was saved, given up or started over.
 */
export const savesStillFail = () => sql`(${tellsSavesFail()}
  AND ${sessions.admissionState} = 'active'
  AND ${sessionEndings.createdAt} > COALESCE(${sessions.checkpointCommittedAt}, '-infinity')
  AND EXISTS (SELECT 1 FROM ${turns}
    WHERE ${turns.id} = ${sessionEndings.turnId}
      AND ${turns.sequence} > GREATEST(${sessions.unsavedTurnSequence}, ${sessions.contextResetTurnSequence}, 0)))`;

/** Each kind of the work once. */
export const kindsOf = (work: readonly EndingWork[]) => [
  ...new Set(work.map(({ kind }) => kind)),
];

const GITHUB_WEB = "https://github.com";

/** A branch by its name; a tag by its whole ref, so it is not taken for one. */
const branchOf = (ref: string) => ref.replace(/^refs\/heads\//, "");

/**
 * What a closed session was doing outside that nobody could confirm, for
 * whoever may see the session. None before the ending is settled.
 */
export async function unconfirmedWorkOf(
  db: Database,
  sessionId: string,
): Promise<UnconfirmedWork[]> {
  const endings = await db
    .select({ work: sessionEndings.work })
    .from(sessionEndings)
    .where(
      and(
        eq(sessionEndings.sessionId, sessionId),
        isNotNull(sessionEndings.toldAt),
        // Not what was cut off while it was open (`causeOf`).
        isNotNull(sessionEndings.goneAt),
        isNull(sessionEndings.savedAt),
      ),
    )
    .orderBy(asc(sessionEndings.createdAt));
  return namedWork(
    db,
    endings.flatMap(({ work }) => unconfirmedOf(work)),
  );
}

/**
 * Of sessions as they stood at `at`, those whose last turn to run was cut off
 * midway, each with the work outside that nobody could confirm; none of
 * it for one that nothing was noted of.
 */
export async function cutOffWork(
  db: Database,
  of: readonly { sessionId: string; at: Date }[],
): Promise<Map<string, EndingWork[]>> {
  if (of.length === 0) return new Map();
  const rows = rowsOf<{ session_id: string; work: EndingWork[] | null }>(
    await db.execute(sql`
      SELECT s.id AS session_id, cut.work
      FROM jsonb_to_recordset(${JSON.stringify(
        of.map(({ sessionId, at }) => ({ id: sessionId, at })),
      )}::jsonb) AS s(id uuid, at timestamptz)
      JOIN LATERAL (
        SELECT gone.sequence, se.work FROM session_endings se
          JOIN turns gone ON gone.id = se.turn_id
        WHERE se.session_id = s.id AND se.saved_at IS NOT NULL
          AND se.created_at <= s.at
        UNION ALL
        SELECT t.sequence, NULL FROM turns t
        WHERE t.session_id = s.id AND (t.status = 'outcome_unknown'
          OR t.terminal_reason IN (${sqlLiterals(CUT_OFF_TURN_REASONS)}))
        ORDER BY 1 DESC, 2 NULLS LAST LIMIT 1) cut ON NOT EXISTS (
          SELECT 1 FROM turns later WHERE later.session_id = s.id
            AND later.sequence > cut.sequence
            AND later.delivery_started_at <= s.at)`),
  );
  return new Map(
    rows.map(({ session_id, work }) => [session_id, unconfirmedOf(work)]),
  );
}

/** That work by the names people know it by. */
export async function namedWork(
  db: Database,
  left: readonly EndingWork[],
): Promise<UnconfirmedWork[]> {
  const pushIds = left.flatMap((item) =>
    item.kind === "push" ? [item.pushId] : [],
  );
  const pushes = new Map(
    pushIds.length === 0
      ? []
      : (
          await db
            .select({
              id: sessionPushes.id,
              ref: sessionPushes.ref,
              repositoryId: sessionPushes.repositoryId,
              owner: catalogRepositories.owner,
              name: catalogRepositories.name,
              url: catalogRepositories.url,
            })
            .from(sessionPushes)
            .leftJoin(
              catalogRepositories,
              eq(catalogRepositories.id, sessionPushes.repositoryId),
            )
            .where(inArray(sessionPushes.id, pushIds))
        ).map((push) => [push.id, push]),
  );
  return left.flatMap((item): UnconfirmedWork[] => {
    if (item.kind === "tool") {
      return [{ kind: "tool", server: item.server, tool: item.tool }];
    }
    if (item.kind === "other") return [{ kind: "other" }];
    const push = pushes.get(item.pushId);
    if (push === undefined) return [];
    const ref =
      push.url?.startsWith(`${GITHUB_WEB}/`) === true
        ? repoRefOf(push.url)
        : null;
    // GitHub shows a branch and a tag at one address.
    const name = push.ref.replace(/^refs\/(heads|tags)\//, "");
    const at = name.split("/").map(encodeURIComponent).join("/");
    return [
      {
        kind: item.kind,
        repository: push.owner
          ? `${push.owner}/${push.name}`
          : push.repositoryId,
        branch: branchOf(push.ref),
        url:
          ref === null
            ? null
            : `${GITHUB_WEB}/${ref.owner}/${ref.name}/tree/${at}`,
      },
    ];
  });
}

/** One person's notice of one ending, in SQL. */
export type EndingNoticeOf = Record<
  "receiptId" | "userId" | "sessionId" | "turnId",
  SQL
>;

/** The surface's part, of the message that told them. */
export type EndingMessages = {
  /** It was given up, and never read. */
  messageFailed(of: EndingNoticeOf): SQL;
  /**
   * Whether they can read the line that told of the turn's expired request;
   * false when none did, or it was given up. A direct message is theirs. A
   * thread's is read by one with a linked Slack account who `sees` the
   * session: null when that is all nobody can say.
   */
  readsExpiredLine(of: Omit<EndingNoticeOf, "receiptId">, sees: SQL): SQL;
};

/**
 * The endings a person is told of in the console, a turn's cut off by an
 * expired request included: those with no Slack account to take a message,
 * those whose message Slack did not take, and those who cannot read the line
 * that went to a thread. Only while they are still who it was for, as the
 * message is judged when it goes.
 */
export function createPostgresEndingNoticeStore(
  db: Database,
  parts: Pick<SessionSourceParticipation, "servedTitle"> & EndingMessages,
): EndingNoticeStore {
  const { receiptId, userId, seenAt, way, toldAt } = sessionEndingNotices;
  const notice: EndingNoticeOf = {
    receiptId: sql`${receiptId}`,
    userId: sql`${userId}`,
    sessionId: sql`${sessionEndings.sessionId}`,
    turnId: sql`${sessionEndings.turnId}`,
  };
  return {
    async list(input) {
      const visible = sessionVisibleTo(db, input.viewer);
      const agentId = agentIdOfRelease(sql`${sessions}.agent_release_id`);
      const rows = await withoutJit(db, (tx) =>
        tx
          .select({
            id: receiptId,
            sessionId: sessionEndings.sessionId,
            as: sessionEndingNotices.askedAs,
            agentId,
            agentName: agentNameOfRelease(sql`${sessions}.agent_release_id`),
            visible: sql<boolean>`${visible}`,
            title: sql<
              string | null
            >`CASE WHEN ${visible} THEN ${parts.servedTitle("sessions", { db, viewer: input.viewer })} END`,
            endedAt: sessionEndings.createdAt,
            goneAt: sessionEndings.goneAt,
            savedAt: sessionEndings.savedAt,
            work: sessionEndings.work,
            handedByAgentId: sessions.handedByAgentId,
            repositoryMode: sessions.repositoryMode,
            checkpointPendingReason: sessions.checkpointPendingReason,
            toldAt,
          })
          .from(sessionEndingNotices)
          .innerJoin(sessionEndings, eq(sessionEndings.receiptId, receiptId))
          .innerJoin(sessions, eq(sessions.id, sessionEndings.sessionId))
          .where(
            and(
              eq(userId, input.userId),
              isNull(seenAt),
              eq(sessions.workspaceId, input.workspaceId),
              sql`NOT ${sessionCleanedUp(sessions.id)}`,
              sql`(NOT ${tellsSavesFail()} OR ${savesStillFail()})`,
              sql`(NOT ${tellsHandedUnconfirmed()}
              OR ${silentSince(sessionAlias("sessions"))} IS NOT NULL)`,
              sql`((${way} = 'inbox' AND ${parts.readsExpiredLine(notice, visible)} IS NOT TRUE)
              OR ${parts.messageFailed(notice)})`,
              noticeRecipientHolds(db, {
                workspaceId: sql`${sessions.workspaceId}`,
                agentId: sql`${agentId}`,
                userId: sql`${userId}`,
                as: sql`${sessionEndingNotices.askedAs}`,
              }),
            ),
          )
          .orderBy(asc(toldAt), asc(receiptId))
          .limit(input.limit),
      );
      const named = await agentsNamedInSessions(
        db,
        input.viewer,
        rows.map((row) => row.agentId),
      );
      return rows.map(
        ({
          visible: sees,
          title,
          work,
          goneAt,
          savedAt,
          handedByAgentId,
          repositoryMode,
          checkpointPendingReason,
          agentId: ofAgent,
          ...row
        }) => {
          // Told in the place of whoever asked, who has its id to go by.
          const unseen = !sees && row.as !== "requester";
          return {
            ...row,
            cause: causeOf({ goneAt, savedAt, work, handedByAgentId }),
            pushable: pushKeepsWork({
              repositoryMode,
              checkpointPendingReason,
            }),
            sessionId: unseen ? null : parseSessionId(row.sessionId),
            agentName:
              ofAgent !== null && named.has(ofAgent) ? row.agentName : null,
            session: sees ? { title } : null,
            workKinds: unseen
              ? kindsOf([...unconfirmedOf(work), ...lateTools(work)])
              : [],
            result: lateResultsOf(work).all,
          };
        },
      );
    },

    async markSeen(input) {
      const rows = await db
        .update(sessionEndingNotices)
        .set({ seenAt: sql`coalesce(${seenAt}, ${DB_NOW})` })
        .where(and(eq(receiptId, input.id), eq(userId, input.userId)))
        .returning({ id: receiptId });
      return rows.length > 0;
    },
  };
}
