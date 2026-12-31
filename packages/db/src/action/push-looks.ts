import type { ReceiptActor, SessionPushFoundReason } from "@werft-ai/contracts";
import type { PushLook, PushLookStore } from "@werft-ai/platform";
import { and, eq, inArray, type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sessionPushes } from "../schema.ts";
import { savePullRequest } from "./pull-requests.ts";
import { insertPushReceipt } from "./push-receipt.ts";
import {
  answerLost,
  heldPush,
  type PushRow,
  TAKEN_UNCONFIRMED,
  takenUnconfirmed,
} from "./push-state.ts";

const BRANCH_REF = "refs/heads/";

/** Past this GitHub is not asked again: a person says it. */
const ASKED_FOR = sql`interval '30 days'`;

/** One an update ended has the id of the request it was; it tells of itself. */
const ownPush = sql`${sessionPushes.requestId} <> ${sessionPushes.id}::text`;

const openingLost = sql`(${sessionPushes.pullRequestSentAt} IS NOT NULL AND ${sessionPushes.pullRequestSentAt} <= now() - interval '1 minute')`;

/** Whether a person may say how the push ended: GitHub did not settle it. */
export const pushUnconfirmed = sql<boolean>`(${answerLost} AND (
  ${sessionPushes.askedAt} IS NOT NULL
  OR NOT ${ownPush}
  OR ${sessionPushes.sentAt} <= now() - ${ASKED_FOR}))`;

/** Ever more rarely: after a tenth of the time since it was sent. */
const dueAgain = sql`(${sessionPushes.askedAt} IS NULL OR ${sessionPushes.askedAt} <= now() - greatest(
  interval '1 minute',
  (now() - greatest(${sessionPushes.sentAt}, ${sessionPushes.pullRequestSentAt})) / 10))`;

/**
 * `tell` has the session's people told of a pull request that was opened and
 * whose call never answered, in the transaction that records it.
 */
export function createPostgresPushLooks(
  db: Database,
  tell: (
    tx: Database,
    found: { sessionId: string; number: number; url: string },
  ) => Promise<void>,
): PushLookStore {
  /** Whether a push that is held is, as it stands now, one `is` holds for. */
  const holds = async (tx: Database, pushId: string, is: SQL<boolean>) => {
    const [row] = await tx
      .select({ id: sessionPushes.id })
      .from(sessionPushes)
      .where(and(eq(sessionPushes.id, pushId), is));
    return row !== undefined;
  };

  /** Writes how a `sent` push ended, with a receipt by `actor`. */
  const end = async (
    tx: Database,
    row: PushRow,
    by: { pushed: boolean; reason: SessionPushFoundReason | null },
    actor: ReceiptActor,
  ) => {
    await tx
      .update(sessionPushes)
      .set({
        state: by.pushed ? "pushed" : "refused",
        reason: by.reason,
        endedAt: sql`now()`,
      })
      .where(eq(sessionPushes.id, row.id));
    await insertPushReceipt(tx, {
      ownerId: row.ownerId,
      sessionId: row.sessionId,
      turnId: row.turnSequence === null ? null : String(row.turnSequence),
      actor,
      requestId: row.requestId,
      repositoryId: row.repositoryId,
      policyApproval: null,
      policyFields: null,
      command: {
        ref: row.ref,
        previous: row.previousCommit,
        commit: row.commit,
      },
      outcome: by.pushed
        ? {
            state: "pushed",
            previousCommit: row.previousCommit,
            remoteRef: row.ref,
          }
        : { state: "failed", refusal: "push_failed" },
      reason: by.reason,
    });
  };

  return {
    async claim(limit) {
      const rows = await db.transaction(async (tx) => {
        const due = await tx
          .select({ id: sessionPushes.id })
          .from(sessionPushes)
          .where(
            and(
              ownPush,
              sql`greatest(${sessionPushes.sentAt}, ${sessionPushes.pullRequestSentAt}) > now() - ${ASKED_FOR}`,
              sql`(${answerLost} OR ${takenUnconfirmed} OR ${openingLost})`,
              dueAgain,
            ),
          )
          .orderBy(sql`${sessionPushes.askedAt} NULLS FIRST`)
          .limit(limit)
          .for("update", { skipLocked: true });
        if (due.length === 0) return [];
        return tx
          .update(sessionPushes)
          .set({ askedAt: sql`now()` })
          .where(
            inArray(
              sessionPushes.id,
              due.map(({ id }) => id),
            ),
          )
          .returning({
            row: sessionPushes,
            push: sql<boolean>`(${answerLost} OR ${takenUnconfirmed})`,
            opening: sql<boolean>`${openingLost}`,
          });
      });
      return rows.flatMap(({ row, push, opening }): PushLook[] => {
        const at = {
          pushId: row.id,
          sessionId: row.sessionId,
          repositoryId: row.repositoryId,
        };
        return [
          ...(push
            ? [
                {
                  ...at,
                  of: "push" as const,
                  ref: row.ref,
                  previous: row.previousCommit,
                  commit: row.commit,
                },
              ]
            : []),
          ...(opening && row.pullRequestSentAt !== null
            ? [
                {
                  ...at,
                  of: "pull_request" as const,
                  branch: row.ref.slice(BRANCH_REF.length),
                  sentAt: row.pullRequestSentAt,
                },
              ]
            : []),
        ];
      });
    },

    endPush: (pushId, pushed) =>
      db.transaction(async (tx) => {
        const row = await heldPush(tx, pushId);
        if (row?.laterAnswer === TAKEN_UNCONFIRMED) {
          // Not there any more, it says nothing beside the end written.
          await tx
            .update(sessionPushes)
            .set({ laterAnswer: pushed ? "pushed" : null })
            .where(eq(sessionPushes.id, pushId));
          return;
        }
        // Its sender may have been heard of again since it was claimed.
        if (row === null || !(await holds(tx, pushId, answerLost))) return;
        const reason = pushed ? null : ("not_on_github" as const);
        await end(tx, row, { pushed, reason }, row.actor as ReceiptActor);
      }),

    endPullRequest: (pushId, found) =>
      db.transaction(async (tx) => {
        const row = await heldPush(tx, pushId);
        if (row === null || row.pullRequestSentAt === null) return;
        if (found === null) {
          await tx
            .update(sessionPushes)
            .set({ pullRequestSentAt: null })
            .where(eq(sessionPushes.id, pushId));
          return;
        }
        const { sessionId } = row;
        // Clears the mark too.
        const saved = await savePullRequest(tx, {
          ownerId: row.ownerId,
          sessionId,
          actor: row.actor as ReceiptActor,
          repositoryId: row.repositoryId,
          number: found.number,
          url: found.url,
          title: found.title,
          head: row.ref.slice(BRANCH_REF.length),
          base: found.base,
          created: true,
          // Whether the call asked not to is not kept: it is what one does.
          follow: true,
          turnSequence: row.turnSequence,
        });
        if (!saved.created) return;
        await tell(tx, { sessionId, number: found.number, url: found.url });
      }),

    endByPerson: ({ ownerId, sessionId, pushId, pushed, actor }) =>
      db.transaction(async (tx) => {
        const row = await heldPush(tx, pushId);
        if (row?.ownerId !== ownerId || row.sessionId !== sessionId) {
          return null;
        }
        if (!(await holds(tx, pushId, pushUnconfirmed))) return "settled";
        await end(tx, row, { pushed, reason: "said_by_person" }, actor);
        return "ended";
      }),
  };
}
