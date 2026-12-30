// Which stopped sessions take a retry_restore: one whose resume failed does,
// and every other stop is refused, by the decision and by the session detail.
import { beforeAll, expect, test } from "bun:test";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, isNull } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { events, sessionEndings, sessions } from "../schema.ts";
import {
  type LifecycleSession,
  type LifecycleStep,
  sessionLifecycle,
} from "../testing/session-lifecycle.ts";
import { availableActions } from "./available-actions.ts";
import { continuesFromSave } from "./cut-turn-wait.ts";

const RUNS = ["worker_claimed", "input_taken"] as const;
const IDLE = [...RUNS, "turn_ended", "worker_gone"] as const;
const DIES = ["worker_claimed", "worker_gone"] as const;
const RESUME_FAILED = [
  ...IDLE,
  "pause",
  "resume",
  ...DIES,
  ...DIES,
  ...DIES,
] as const;
/** Failed to resume once, brought back, and at work on its next turn. */
const AT_WORK_AGAIN = [
  ...RESUME_FAILED,
  "retry_restore",
  "input",
  ...RUNS,
] as const;

let lifecycle: Awaited<ReturnType<typeof sessionLifecycle>>;
beforeAll(async () => {
  lifecycle = await sessionLifecycle(await migratedPGlite());
});

/** What the console shows of the session detail, and what the decision then answers. */
async function retried(tx: Database, session: LifecycleSession) {
  const row = await lifecycle.rowOf(tx, session.sessionId);
  const detail = await availableActions(
    tx,
    row,
    0,
    await continuesFromSave(tx, row),
  );
  const { observed } = await lifecycle.fire(tx, "retry_restore", session);
  return {
    // The console draws no button of a session either of these speaks for.
    offered:
      detail.available_actions?.includes("retry_restore") === true &&
      detail.continues_from_save === null &&
      detail.stopped_before_answer === null,
    refused: observed?.refused,
  };
}

test.each<[string, readonly LifecycleStep[]]>([
  ["", RESUME_FAILED],
  [
    ", though the row of a wait at its save outlived that wait",
    [
      ...IDLE,
      "input",
      ...RUNS,
      "push_sent",
      "turn_unknown_saved",
      "worker_gone",
      "confirm_completed",
      "resume",
      "pause",
      "resume",
      ...DIES,
      ...DIES,
      ...DIES,
    ],
  ],
])(
  "a session whose resume failed takes it on the row an earlier release left, its events archived%s",
  async (_, steps) => {
    await lifecycle.undone(lifecycle.db, async (tx) => {
      const session = await lifecycle.reach(tx, steps);
      const stopped = await lifecycle.rowOf(tx, session.sessionId);
      // All that v0.8.0 and v0.9.0 write of a failed resume, too.
      expect(stopped).toMatchObject({
        admissionState: "recovery_required",
        status: "failed",
        checkpointPendingReason: null,
        restoreFailureCount: 0,
        restoreFailureReason: null,
      });
      const open = await tx
        .select({ id: sessionEndings.receiptId })
        .from(sessionEndings)
        .where(
          and(
            eq(sessionEndings.sessionId, session.sessionId),
            isNull(sessionEndings.continuedAt),
          ),
        );
      expect(open).toHaveLength(steps === RESUME_FAILED ? 0 : 1);
      await tx.delete(events).where(eq(events.sessionId, session.sessionId));

      expect(await retried(tx, session)).toEqual({
        offered: true,
        refused: null,
      });
      expect(await lifecycle.rowOf(tx, session.sessionId)).toMatchObject({
        admissionState: "active",
        checkpointRevision: stopped.checkpointRevision,
      });
    });
  },
);

const SENT = ["push_sent", "call_sent"] as const;
const GOES = [["worker_gone"], ["lease_expired", "worker_gone"]] as const;
const AT_WORK = [[...IDLE, "input", ...RUNS], AT_WORK_AGAIN] as const;
test.each(
  AT_WORK.flatMap((work) =>
    SENT.flatMap((sent) =>
      GOES.map((goes): [string, LifecycleStep[]] => [
        [
          sent,
          ...goes,
          ...(work === AT_WORK_AGAIN ? ["after a failed resume"] : []),
        ].join(", "),
        [...work, sent, ...goes],
      ]),
    ),
  ),
)(
  "refused and not offered while it waits at its save for what it left outside, its people told or not: %s",
  async (_, steps) => {
    await lifecycle.undone(lifecycle.db, async (tx) => {
      const session = await lifecycle.reach(tx, steps);
      const row = await lifecycle.rowOf(tx, session.sessionId);
      expect((await continuesFromSave(tx, row))?.waits).toBe(true);
      const refused = { offered: false, refused: "not_restore_failed" };
      expect(await retried(tx, session)).toEqual(refused);
      await tx
        .update(sessionEndings)
        .set({ toldAt: new Date(), nextLookAt: null })
        .where(eq(sessionEndings.sessionId, session.sessionId));
      expect(await retried(tx, session)).toEqual(refused);
    });
  },
);

type Case = [
  why: string,
  refused: string,
  steps: readonly LifecycleStep[],
  held: Partial<typeof sessions.$inferInsert> | null,
];
test.each<Case>([
  ["it is only paused", "not_restore_failed", [...IDLE, "pause"], null],
  [
    "it never had a checkpoint to restore",
    "not_restore_failed",
    [...DIES, ...DIES, ...DIES],
    null,
  ],
  [
    "a turn ran after the checkpoint",
    "not_restore_failed",
    [...IDLE, "input", ...RUNS, "turn_failed", "worker_gone", "older_gap"],
    null,
  ],
  [
    "a turn's outcome is unknown, though the checkpoint has it",
    "not_restore_failed",
    [
      ...IDLE,
      "input",
      ...RUNS,
      "push_sent",
      "turn_unknown_saved",
      "worker_gone",
    ],
    null,
  ],
  [
    "after a failed resume and a retry, a turn ran past the checkpoint",
    "not_restore_failed",
    [...AT_WORK_AGAIN, "turn_failed", "worker_gone", "older_gap"],
    null,
  ],
  [
    "after a failed resume and a retry, a turn's outcome is unknown",
    "not_restore_failed",
    [...AT_WORK_AGAIN, "push_sent", "turn_unknown_saved", "worker_gone"],
    null,
  ],
  [
    "its transcript takes no more work",
    "not_restore_failed",
    RESUME_FAILED,
    { checkpointPendingReason: "transcript_too_large" },
  ],
  [
    "the worker that failed to resume it is not confirmed gone",
    "execution_unconfirmed",
    [...IDLE, "pause", "resume", "worker_claimed", "restore_mismatch"],
    null,
  ],
  [
    "its execution is revoked",
    "execution_revoked",
    RESUME_FAILED,
    { executionRevokedAt: new Date(), executionRevokedReason: "test" },
  ],
  [
    "the post it came from is deleted",
    "source_deleted",
    RESUME_FAILED,
    { sourceDeletedAt: new Date() },
  ],
  [
    "an owner stopped it",
    "terminated",
    RESUME_FAILED,
    { adminStop: { at: new Date().toISOString(), reason: "test" } },
  ],
  [
    "its workspace is being reclaimed",
    "workspace_reclaiming",
    RESUME_FAILED,
    { workspaceReclaimId: "reclaim-1" },
  ],
])("refused and not offered when %s: %s", async (_, refused, steps, held) => {
  await lifecycle.undone(lifecycle.db, async (tx) => {
    const session = await lifecycle.reach(tx, steps);
    if (held !== null) {
      await tx
        .update(sessions)
        .set(held)
        .where(eq(sessions.id, session.sessionId));
    }
    const { admissionState } = await lifecycle.rowOf(tx, session.sessionId);
    expect(admissionState).toBe(
      steps.at(-1) === "pause" ? "paused" : "recovery_required",
    );
    expect(await retried(tx, session)).toEqual({ offered: false, refused });
  });
});
