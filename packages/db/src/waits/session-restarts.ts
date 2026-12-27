import type { WaitId } from "@werft-ai/contracts";
import {
  type SessionRestart,
  type SessionRestartStore,
  sessionWorkClosed,
} from "@werft-ai/platform";
import { and, desc, eq, isNotNull } from "drizzle-orm";
import { lockSessionWriter, requesterAuthOf } from "../access-control/index.ts";
import { transactionWithBindingRetry } from "../control-shared.ts";
import { rearmFollowUp, restartedFollowUps } from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { sessionStops, sessions, users } from "../schema.ts";
import {
  lockSessionForControl,
  requesterRootOf,
  sessionClosedUnstarted,
  sessionHidingOf,
} from "../sessions/index.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";
import { rearmWait, restartedWaits } from "./wait-restart.ts";
import type { WaitNotices } from "./wait-store.ts";

export function createPostgresSessionRestartStore(
  db: Database,
  tell: WaitNotices,
): SessionRestartStore {
  return {
    async list(workspaceId, sessionId): Promise<SessionRestart[]> {
      const restarts = await db
        .select({
          at: sessionStops.createdAt,
          throughTurn: sessionStops.throughTurn,
          runningTurnId: sessionStops.runningTurnId,
          requestsCancelled: sessionStops.requestsCancelled,
          byUserId: sessionStops.byUserId,
          byName: users.displayName,
        })
        .from(sessionStops)
        .innerJoin(sessions, eq(sessions.id, sessionStops.sessionId))
        .leftJoin(users, eq(users.id, sessionStops.byUserId))
        .where(
          and(
            eq(sessionStops.sessionId, sessionId),
            eq(sessions.workspaceId, workspaceId),
            isNotNull(sessionStops.throughTurn),
          ),
        )
        .orderBy(desc(sessionStops.createdAt));
      if (restarts.length === 0) return [];
      const [waits, followUps, closed] = await Promise.all([
        restartedWaits(db, sessionId),
        restartedFollowUps(db, sessionId),
        sessionClosedUnstarted(db, sessionId),
      ]);
      return restarts.map(
        ({ at, throughTurn, runningTurnId, byUserId, byName, ...restart }) => ({
          ...restart,
          at,
          throughTurn: throughTurn ?? 0,
          closed,
          stoppedTurn: runningTurnId !== null,
          by: byUserId === null ? null : { userId: byUserId, name: byName },
          items: [
            ...waits
              .filter(({ wait }) => wait.endedAt?.getTime() === at.getTime())
              .map(({ wait, repository, block }) => ({
                type: "wait" as const,
                id: wait.id,
                until:
                  wait.target.kind === "time"
                    ? wait.target.dueAt
                    : wait.expiresAt,
                block,
                target:
                  wait.target.kind === "slack_reply" ||
                  wait.target.kind === "time"
                    ? {
                        kind: wait.target.kind,
                        repository: null,
                        pullRequestNumber: null,
                        commitSha: null,
                        branch: null,
                      }
                    : {
                        kind: wait.target.kind,
                        repository,
                        pullRequestNumber: wait.target.pullRequestNumber,
                        commitSha: wait.target.commitSha ?? null,
                        branch: wait.target.push?.branch ?? null,
                      },
              })),
            ...followUps
              .filter(({ endedAt }) => endedAt.getTime() === at.getTime())
              .map(({ id, until, block }) => ({
                type: "follow_up" as const,
                id,
                until,
                block,
              })),
          ],
        }),
      );
    },

    rearm: ({ principal, sessionId, type, id, receiptId }) =>
      transactionWithBindingRetry(db, async (tx, attempt) => {
        const writer = await lockSessionWriter(tx, {
          principal,
          action: "session.submit",
        });
        const session = await lockSessionForControl(tx, {
          sessionId,
          ownerId: principal.ownerId,
          attempt,
        });
        if (session === null) return { outcome: "not_found" };
        const refused =
          (await sessionHidingOf(tx, sessionId)) !== null
            ? "not_found"
            : await writer.refusal(session);
        const userId = writer.requester?.userId ?? null;
        if (refused !== null || writer.requester === null || userId === null) {
          return { outcome: refused ?? "actor_inactive" };
        }
        if (
          sessionWorkClosed(session.admissionState) &&
          !(await sessionClosedUnstarted(tx, sessionId))
        ) {
          return { outcome: "closed" };
        }
        const armed =
          type === "wait"
            ? await rearmWait(
                tx,
                {
                  sessionId,
                  id: id as WaitId,
                  userId,
                  askerRoot: requesterRootOf({
                    requesterKind: "user",
                    requesterId: userId,
                    requesterAuth: await requesterAuthOf(
                      tx,
                      principal.actor,
                      writer.requester,
                    ),
                  }),
                },
                tell,
              )
            : await rearmFollowUp(tx, { sessionId, id, userId });
        if (armed === null) return { outcome: "not_found" };
        if ("block" in armed) return { outcome: "blocked", block: armed.block };
        await writeSucceededReceipt(tx, principal, {
          id: receiptId,
          operation: "rearm_wait",
          resource: { kind: "session", id: sessionId },
          workspaceId: session.workspaceId ?? principal.ownerId,
          result: { type, id, rearmed_as: armed.id },
        });
        return { outcome: "armed", id: armed.id, receiptId };
      }),
  };
}
