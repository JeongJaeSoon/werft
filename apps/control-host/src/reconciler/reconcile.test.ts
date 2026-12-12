import { describe, expect, test } from "bun:test";
import { MemoryLogSink, StructuredLogger } from "@werft-ai/observability";
import { runReconciler } from "./reconcile.ts";

describe("reconciler run", () => {
  test("runs one bounded batch and logs the affected session IDs", async () => {
    const sink = new MemoryLogSink();
    let calls = 0;
    const result = await runReconciler({
      environment: {
        RECONCILER_BATCH_SIZE: "12",
        RECONCILER_DRY_RUN: "false",
      },
      logger: new StructuredLogger({ sinks: [sink] }),
      now: new Date("2026-09-14T00:00:00Z"),
      reconcileLeases: async (options) => {
        calls += 1;
        expect(options).toEqual({
          dryRun: false,
          limit: 12,
          now: new Date("2026-09-14T00:00:00Z"),
        });
        return [];
      },
      reconcileInterrupts: async (options) => {
        expect(options).toEqual({
          dryRun: false,
          limit: 12,
          now: new Date("2026-09-14T00:00:00Z"),
        });
        return [
          {
            attemptId: "attempt-c",
            dryRun: false,
            executionId: "exec-c",
            sessionId: "session-c",
          },
        ];
      },
      expireInterrupts: async (options) => {
        expect(options).toEqual({
          dryRun: false,
          limit: 12,
          now: new Date("2026-09-14T00:00:00Z"),
        });
        return 3;
      },
      expireTerminations: async (options) => {
        expect(options).toEqual({
          dryRun: false,
          limit: 12,
          now: new Date("2026-09-14T00:00:00Z"),
        });
        return 2;
      },
      parkDue: async (options) => {
        expect(options).toEqual({ dryRun: false, limit: 12 });
        return ["session-p"];
      },
      expireParked: async (options) => {
        expect(options).toEqual({ dryRun: false, limit: 12 });
        return ["session-f"];
      },
      remindParked: async (options) => {
        expect(options).toEqual({ dryRun: false, limit: 12 });
        return ["session-r"];
      },
      announceInputReturns: async (options) => {
        expect(options).toEqual({ dryRun: false, limit: 12 });
        return [{ sessionId: "session-e", phase: "running" }];
      },
      expireDecisions: async (options) => {
        expect(options).toEqual({ dryRun: false, limit: 12 });
        return 5;
      },
      expireToolAudits: async (options) => {
        expect(options).toEqual({ dryRun: false, limit: 12 });
        return 7;
      },
      expireEgressDenials: async (options) => {
        expect(options).toEqual({ dryRun: false, limit: 12 });
        return 9;
      },
      deleteExpiredWebSessions: async (options) => {
        expect(options).toEqual({ dryRun: false, limit: 12 });
        return 6;
      },
      purgeExpiredEnvStart: async (options) => {
        expect(options).toEqual({ dryRun: false, limit: 12 });
        return 4;
      },
      purgeFailedSlackInboundPayloads: async (options) => {
        expect(options).toEqual({ dryRun: false, limit: 12 });
        return 8;
      },
      purgeJudgmentBuffer: async (options) => {
        expect(options).toEqual({ dryRun: false, limit: 12 });
        return {
          expired: 9,
          unjudged: 4,
          unlistened: 1,
          diskDropped: 6,
          diskRead: true,
          batches: 3,
        };
      },
      purgeSlackSourceMarks: async (options) => {
        expect(options).toEqual({ dryRun: false, limit: 12 });
        return { deleted: 3, edited: 2 };
      },
      pruneChannelSummaryHistory: async (options) => {
        expect(options).toEqual({ dryRun: false, limit: 12 });
        return { channels: 2, versions: 5, lines: 4 };
      },
      purgeSlackChannelMembers: async (options) => {
        expect(options).toEqual({ dryRun: false, limit: 12 });
        return 3;
      },
      purgeAuthAttemptWindows: async (options) => {
        expect(options).toEqual({ dryRun: false, limit: 12 });
        return 4;
      },
      syncHandOffClosing: async (options) => {
        expect(options).toEqual({ dryRun: false, limit: 12 });
        return { filled: 2, cleared: 1 };
      },
      applyTaskTimeRules: async (limit) => {
        // Its own cap, not the batch size.
        expect(limit).toBe(50);
        return { dormant: 3, closed: 2, held: 1 };
      },
      applySessionCleanup: async () => ({
        periodDays: 30,
        notified: 4,
        released: 3,
        deleted: 2,
        closed: 1,
        deferred: 8,
        held: 5,
        waiting: 6,
        failed: 7,
      }),
      reconcileOwnership: async (options) => {
        expect(options).toEqual({ dryRun: false, limit: 12 });
        return { flagged: ["agent-a"], cleared: ["agent-b", "agent-c"] };
      },
      projectToolCalls: async () => ({
        eventsRead: 40,
        batches: 2,
        appliedThrough: 31,
        caughtUp: true,
        timedOut: 1,
        heldByFillSeconds: null,
      }),
    });

    expect(calls).toBe(1);
    expect(result.leases).toEqual([]);
    expect(result.interrupts).toHaveLength(1);
    expect(result.interruptsOverdue).toBe(3);
    expect(result.terminationsOverdue).toBe(2);
    expect(result.parkedDue).toEqual(["session-p"]);
    expect(result.parkedExpired).toEqual(["session-f"]);
    expect(result.reminded).toEqual(["session-r"]);
    expect(result.decisionsExpired).toBe(5);
    expect(result.toolAuditsExpired).toBe(7);
    expect(result.egressDenialsExpired).toBe(9);
    expect(result.webSessionsDeleted).toBe(6);
    expect(result.envStartsPurged).toBe(4);
    expect(result.slackInboundPayloadsPurged).toBe(8);
    expect(result.judgmentBufferPurged).toEqual({
      expired: 9,
      unjudged: 4,
      unlistened: 1,
      diskDropped: 6,
      diskRead: true,
      batches: 3,
    });
    expect(result.slackSourceMarksPurged).toEqual({ deleted: 3, edited: 2 });
    expect(result.channelSummaryHistoryPruned).toEqual({
      channels: 2,
      versions: 5,
      lines: 4,
    });
    expect(result.slackMembersPurged).toBe(3);
    expect(result.handOffClosing).toEqual({ filled: 2, cleared: 1 });
    expect(result.taskTimeRules).toEqual({ dormant: 3, closed: 2, held: 1 });
    expect(result.sessionCleanup).toMatchObject({ notified: 4, deleted: 2 });
    expect(sink.records).toEqual([
      expect.objectContaining({
        level: "info",
        message: "Expired lease reconciliation completed",
        fields: {
          dry_run: false,
          ended_count: 0,
          fenced_count: 0,
          fenced_session_ids: [],
          reconciled_count: 0,
          session_ids: [],
        },
      }),
      expect.objectContaining({
        level: "info",
        message: "Overdue interrupt executions sent to terminate",
        fields: {
          dry_run: false,
          fenced_count: 1,
          session_ids: ["session-c"],
        },
      }),
      expect.objectContaining({
        level: "info",
        message: "Overdue interrupt receipts marked unknown",
        fields: { dry_run: false, overdue_count: 3 },
      }),
      expect.objectContaining({
        level: "info",
        message: "Overdue terminate receipts marked unknown",
        fields: { dry_run: false, overdue_count: 2 },
      }),
      expect.objectContaining({
        level: "info",
        message: "Unanswered requests parked",
        fields: { dry_run: false, session_ids: ["session-p"] },
      }),
      expect.objectContaining({
        level: "info",
        message: "Expired parked requests settled",
        fields: { dry_run: false, session_ids: ["session-f"] },
      }),
      expect.objectContaining({
        level: "info",
        message: "Parked approval waits reminded",
        fields: { dry_run: false, session_ids: ["session-r"] },
      }),
      expect.objectContaining({
        level: "info",
        message: "Ended input waits announced",
        fields: {
          dry_run: false,
          announced_count: 1,
          session_ids: ["session-e"],
        },
      }),
      expect.objectContaining({
        level: "info",
        message: "Expired authorization decisions deleted",
        fields: { dry_run: false, deleted_count: 5 },
      }),
      expect.objectContaining({
        level: "info",
        message: "Expired tool call audits deleted",
        fields: { dry_run: false, deleted_count: 7 },
      }),
      expect.objectContaining({
        level: "info",
        message: "Expired egress denials deleted",
        fields: { dry_run: false, deleted_count: 9 },
      }),
      expect.objectContaining({
        level: "info",
        message: "Expired web sessions deleted",
        fields: { dry_run: false, deleted_count: 6 },
      }),
      expect.objectContaining({
        level: "info",
        message: "Expired session variable values purged",
        fields: { dry_run: false, purged_count: 4 },
      }),
      expect.objectContaining({
        level: "info",
        message: "Failed Slack inbound payloads purged",
        fields: { dry_run: false, purged_count: 8 },
      }),
      expect.objectContaining({
        level: "info",
        message: "Judgment buffer purged",
        fields: {
          dry_run: false,
          expired_count: 9,
          unjudged_count: 4,
          unlistened_count: 1,
          disk_dropped_count: 6,
          batches_count: 3,
        },
      }),
      expect.objectContaining({
        level: "info",
        message: "Unknown Slack source marks purged",
        fields: { dry_run: false, deleted_count: 3, edited_count: 2 },
      }),
      expect.objectContaining({
        level: "info",
        message: "Old channel summary versions pruned",
        fields: {
          dry_run: false,
          channel_count: 2,
          version_count: 5,
          line_count: 4,
        },
      }),
      expect.objectContaining({
        level: "info",
        message: "Expired Slack channel member lists deleted",
        fields: { dry_run: false, deleted_count: 3 },
      }),
      expect.objectContaining({
        level: "info",
        message: "Ended sign-in attempt windows deleted",
        fields: { dry_run: false, deleted_count: 4 },
      }),
      expect.objectContaining({
        level: "info",
        message: "Hand-off closing rules synced",
        fields: { dry_run: false, filled_count: 2, cleared_count: 1 },
      }),
      expect.objectContaining({
        level: "info",
        message: "Task time rules applied",
        fields: {
          dry_run: false,
          dormant_count: 3,
          closed_count: 2,
          held_count: 1,
        },
      }),
      // Counts alone: no session id, title or name.
      expect.objectContaining({
        level: "info",
        message: "Inactive session cleanup applied",
        fields: {
          dry_run: false,
          period_days: 30,
          notified_count: 4,
          released_count: 3,
          deleted_count: 2,
          closed_count: 1,
          deferred_count: 8,
          held_count: 5,
          waiting_count: 6,
          failed_count: 7,
        },
      }),
      expect.objectContaining({
        level: "info",
        message: "Agent ownership reconciled",
        fields: {
          dry_run: false,
          flagged_count: 1,
          cleared_count: 2,
          flagged_agent_ids: ["agent-a"],
        },
      }),
      expect.objectContaining({
        level: "info",
        message: "Tool calls projected",
        fields: {
          dry_run: false,
          events_read: 40,
          batches: 2,
          applied_through: 31,
          caught_up: true,
          timed_out_batches: 1,
        },
      }),
    ]);
    expect(result.inputReturns).toEqual([
      { sessionId: "session-e", phase: "running" },
    ]);
  });

  test("a dry run asks every pass not to write and logs what it would do", async () => {
    const sink = new MemoryLogSink();
    const seen: boolean[] = [];
    const run = await runReconciler({
      environment: { RECONCILER_DRY_RUN: "1" },
      logger: new StructuredLogger({ sinks: [sink] }),
      reconcileLeases: async ({ dryRun }) => {
        seen.push(dryRun);
        return [];
      },
      reconcileInterrupts: async ({ dryRun }) => {
        seen.push(dryRun);
        return [
          {
            attemptId: "attempt-d",
            dryRun,
            executionId: "exec-d",
            sessionId: "session-d",
          },
        ];
      },
      expireInterrupts: async ({ dryRun }) => {
        seen.push(dryRun);
        return 4;
      },
      expireTerminations: async ({ dryRun }) => {
        seen.push(dryRun);
        return 0;
      },
      parkDue: async ({ dryRun }) => {
        seen.push(dryRun);
        return [];
      },
      expireParked: async ({ dryRun }) => {
        seen.push(dryRun);
        return [];
      },
      remindParked: async ({ dryRun }) => {
        seen.push(dryRun);
        return [];
      },
      announceInputReturns: async ({ dryRun }) => {
        seen.push(dryRun);
        return [];
      },
      expireDecisions: async ({ dryRun }) => {
        seen.push(dryRun);
        return 0;
      },
      expireToolAudits: async ({ dryRun }) => {
        seen.push(dryRun);
        return 0;
      },
      expireEgressDenials: async ({ dryRun }) => {
        seen.push(dryRun);
        return 0;
      },
      deleteExpiredWebSessions: async ({ dryRun }) => {
        seen.push(dryRun);
        return 0;
      },
      purgeExpiredEnvStart: async ({ dryRun }) => {
        seen.push(dryRun);
        return 2;
      },
      purgeFailedSlackInboundPayloads: async ({ dryRun }) => {
        seen.push(dryRun);
        return 1;
      },
      purgeJudgmentBuffer: async ({ dryRun }) => {
        seen.push(dryRun);
        return {
          expired: 2,
          unjudged: 0,
          unlistened: 0,
          diskDropped: 0,
          diskRead: true,
          batches: 0,
        };
      },
      purgeSlackSourceMarks: async ({ dryRun }) => {
        seen.push(dryRun);
        return { deleted: 1, edited: 0 };
      },
      pruneChannelSummaryHistory: async ({ dryRun }) => {
        seen.push(dryRun);
        return { channels: 0, versions: 0, lines: 0 };
      },
      purgeSlackChannelMembers: async ({ dryRun }) => {
        seen.push(dryRun);
        return 1;
      },
      purgeAuthAttemptWindows: async ({ dryRun }) => {
        seen.push(dryRun);
        return 1;
      },
      syncHandOffClosing: async ({ dryRun }) => {
        seen.push(dryRun);
        return { filled: 1, cleared: 0 };
      },
      applyTaskTimeRules: async () => {
        throw new Error("a dry run sets aside or closes no task");
      },
      applySessionCleanup: async () => {
        throw new Error("a dry run tells, deletes or closes no session");
      },
      reconcileOwnership: async ({ dryRun }) => {
        seen.push(dryRun);
        return { flagged: [], cleared: [] };
      },
      projectToolCalls: async () => {
        throw new Error("a dry run projects nothing");
      },
    });

    expect(seen).toEqual([
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
    ]);
    expect(run.toolCalls).toBeNull();
    expect(run.taskTimeRules).toBeNull();
    expect(run.sessionCleanup).toBeNull();
    expect(sink.records.map((record) => record.message)).not.toContain(
      "Inactive session cleanup applied",
    );
    expect(run.envStartsPurged).toBe(2);
    expect(run.slackInboundPayloadsPurged).toBe(1);
    expect(sink.records).toContainEqual(
      expect.objectContaining({
        message: "Expired session variable values purged",
        fields: { dry_run: true, purged_count: 2 },
      }),
    );
    expect(sink.records).toContainEqual(
      expect.objectContaining({
        message: "Failed Slack inbound payloads purged",
        fields: { dry_run: true, purged_count: 1 },
      }),
    );
    expect(sink.records).toContainEqual(
      expect.objectContaining({
        message: "Tool calls projected",
        fields: { dry_run: true },
      }),
    );
    expect(sink.records).toContainEqual(
      expect.objectContaining({
        message: "Overdue interrupt receipts marked unknown",
        fields: { dry_run: true, overdue_count: 4 },
      }),
    );
    expect(sink.records).toContainEqual(
      expect.objectContaining({
        message: "Overdue interrupt executions sent to terminate",
        fields: {
          dry_run: true,
          fenced_count: 1,
          session_ids: ["session-d"],
        },
      }),
    );
  });

  describe("its warnings", () => {
    const records = async (
      heldByFillSeconds: number | null,
      diskRead = true,
    ) => {
      const sink = new MemoryLogSink();
      await runReconciler({
        logger: new StructuredLogger({ sinks: [sink] }),
        reconcileLeases: async () => [],
        reconcileInterrupts: async () => [],
        expireInterrupts: async () => 0,
        expireTerminations: async () => 0,
        parkDue: async () => [],
        expireParked: async () => [],
        remindParked: async () => [],
        announceInputReturns: async () => [],
        expireDecisions: async () => 0,
        expireToolAudits: async () => 0,
        expireEgressDenials: async () => 0,
        deleteExpiredWebSessions: async () => 0,
        purgeExpiredEnvStart: async () => 0,
        purgeFailedSlackInboundPayloads: async () => 0,
        purgeJudgmentBuffer: async () => ({
          expired: 0,
          unjudged: 0,
          unlistened: 0,
          diskDropped: 0,
          diskRead,
          batches: 0,
        }),
        purgeSlackSourceMarks: async () => ({ deleted: 0, edited: 0 }),
        pruneChannelSummaryHistory: async () => ({
          channels: 0,
          versions: 0,
          lines: 0,
        }),
        purgeSlackChannelMembers: async () => 0,
        purgeAuthAttemptWindows: async () => 0,
        syncHandOffClosing: async () => ({ filled: 0, cleared: 0 }),
        applyTaskTimeRules: async () => ({ dormant: 0, closed: 0, held: 0 }),
        applySessionCleanup: async () => null,
        reconcileOwnership: async () => ({ flagged: [], cleared: [] }),
        projectToolCalls: async () => ({
          eventsRead: 10,
          batches: 1,
          appliedThrough: 7,
          caughtUp: true,
          timedOut: 0,
          heldByFillSeconds,
        }),
      });
      return sink.records.filter((record) => record.level === "warn");
    };

    test("warns when the tool call projection has waited long on the neutral field fill", async () => {
      expect(await records(null)).toEqual([]);
      expect(await records(30)).toEqual([]);
      expect(await records(900.4)).toEqual([
        expect.objectContaining({
          message:
            "Tool call projection is waiting on the event neutral field fill",
          fields: { applied_through: 7, fill_idle_seconds: 900 },
        }),
      ]);
    });

    test("warns when the judgment buffer's size was not read, so nothing went for the disk", async () => {
      expect(await records(null, false)).toEqual([
        expect.objectContaining({
          message:
            "Judgment buffer size not read; no overheard message removed for the disk",
        }),
      ]);
    });
  });

  test("a failed timed-park stage parks nothing and the stages after it still run", async () => {
    const sink = new MemoryLogSink();
    const later: string[] = [];
    const result = await runReconciler({
      logger: new StructuredLogger({ sinks: [sink] }),
      reconcileLeases: async () => [],
      reconcileInterrupts: async () => [],
      expireInterrupts: async () => 0,
      expireTerminations: async () => 0,
      parkDue: async () => {
        throw new Error("installation settings unreadable");
      },
      expireParked: async () => {
        later.push("expireParked");
        return [];
      },
      remindParked: async () => {
        later.push("remindParked");
        throw new Error("approver table unreadable");
      },
      announceInputReturns: async () => {
        later.push("announceInputReturns");
        return [];
      },
      expireDecisions: async () => 0,
      expireToolAudits: async () => 0,
      expireEgressDenials: async () => 0,
      deleteExpiredWebSessions: async () => 0,
      purgeExpiredEnvStart: async () => 0,
      purgeFailedSlackInboundPayloads: async () => 0,
      purgeJudgmentBuffer: async () => ({
        expired: 0,
        unjudged: 0,
        unlistened: 0,
        diskDropped: 0,
        diskRead: true,
        batches: 0,
      }),
      purgeSlackSourceMarks: async () => ({ deleted: 0, edited: 0 }),
      pruneChannelSummaryHistory: async () => ({
        channels: 0,
        versions: 0,
        lines: 0,
      }),
      purgeSlackChannelMembers: async () => 0,
      purgeAuthAttemptWindows: async () => 0,
      syncHandOffClosing: async () => ({ filled: 0, cleared: 0 }),
      applyTaskTimeRules: async () => ({ dormant: 0, closed: 0, held: 0 }),
      // Not its hour, or off with nothing to see to: no line is logged.
      applySessionCleanup: async () => null,
      reconcileOwnership: async () => ({ flagged: [], cleared: [] }),
      projectToolCalls: async () => ({
        eventsRead: 0,
        batches: 0,
        appliedThrough: 0,
        caughtUp: true,
        timedOut: 0,
        heldByFillSeconds: null,
      }),
    });
    expect(result.parkedDue).toEqual([]);
    expect(result.reminded).toEqual([]);
    expect(result.sessionCleanup).toBeNull();
    expect(sink.records.map((record) => record.message)).not.toContain(
      "Inactive session cleanup applied",
    );
    expect(later).toEqual([
      "expireParked",
      "remindParked",
      "announceInputReturns",
    ]);
    expect(sink.records.filter((record) => record.level === "warn")).toEqual([
      expect.objectContaining({
        message: "Unanswered requests not parked",
        fields: { dry_run: false, error: "installation settings unreadable" },
      }),
      expect.objectContaining({
        message: "Parked approval waits not reminded",
        fields: { dry_run: false, error: "approver table unreadable" },
      }),
    ]);
  });

  test("refuses HEARTBEAT_TTL_SEC outright, and invalid batch or dry-run settings", async () => {
    const logger = new StructuredLogger({ sinks: [] });
    const reconcileLeases = async () => [];
    const reconcileInterrupts = async () => [];
    const expireInterrupts = async () => 0;
    const expireTerminations = async () => 0;
    const parkDue = async () => [];
    const expireParked = async () => [];
    const remindParked = async () => [];
    const announceInputReturns = async () => [];
    const expireDecisions = async () => 0;
    const expireToolAudits = async () => 0;
    const expireEgressDenials = async () => 0;
    const deleteExpiredWebSessions = async () => 0;
    const purgeExpiredEnvStart = async () => 0;
    const purgeFailedSlackInboundPayloads = async () => 0;
    const purgeJudgmentBuffer = async () => ({
      expired: 0,
      unjudged: 0,
      unlistened: 0,
      diskDropped: 0,
      diskRead: true,
      batches: 0,
    });
    const purgeSlackSourceMarks = async () => ({ deleted: 0, edited: 0 });
    const pruneChannelSummaryHistory = async () => ({
      channels: 0,
      versions: 0,
      lines: 0,
    });
    const purgeSlackChannelMembers = async () => 0;
    const purgeAuthAttemptWindows = async () => 0;
    const syncHandOffClosing = async () => ({ filled: 0, cleared: 0 });
    const applyTaskTimeRules = async () => ({ dormant: 0, closed: 0, held: 0 });
    const applySessionCleanup = async () => null;
    const reconcileOwnership = async () => ({ flagged: [], cleared: [] });
    const projectToolCalls = async () => ({
      eventsRead: 0,
      batches: 0,
      appliedThrough: 0,
      caughtUp: true,
      timedOut: 0,
      heldByFillSeconds: null,
    });
    // Valid or not: the reconciler has no TTL to be told, so a value here is
    // an operator who believes it does. It must not start and quietly
    // judge by the deadlines the API wrote with a different one.
    for (const value of ["120", "30", "0"]) {
      let reconciled = 0;
      await expect(
        runReconciler({
          environment: { HEARTBEAT_TTL_SEC: value },
          logger,
          reconcileLeases: async () => {
            reconciled += 1;
            return [];
          },
          reconcileInterrupts,
          expireInterrupts,
          expireTerminations,
          parkDue,
          expireParked,
          remindParked,
          announceInputReturns,
          expireDecisions,
          expireToolAudits,
          expireEgressDenials,
          deleteExpiredWebSessions,
          purgeExpiredEnvStart,
          purgeFailedSlackInboundPayloads,
          purgeJudgmentBuffer,
          purgeSlackSourceMarks,
          pruneChannelSummaryHistory,
          purgeSlackChannelMembers,
          purgeAuthAttemptWindows,
          syncHandOffClosing,
          applyTaskTimeRules,
          applySessionCleanup,
          reconcileOwnership,
          projectToolCalls,
        }),
      ).rejects.toThrow("HEARTBEAT_TTL_SEC is read by the API only");
      expect(reconciled).toBe(0);
    }
    await expect(
      runReconciler({
        environment: { RECONCILER_BATCH_SIZE: "1.5" },
        logger,
        reconcileLeases,
        reconcileInterrupts,
        expireInterrupts,
        expireTerminations,
        parkDue,
        expireParked,
        remindParked,
        announceInputReturns,
        expireDecisions,
        expireToolAudits,
        expireEgressDenials,
        deleteExpiredWebSessions,
        purgeExpiredEnvStart,
        purgeFailedSlackInboundPayloads,
        purgeJudgmentBuffer,
        purgeSlackSourceMarks,
        pruneChannelSummaryHistory,
        purgeSlackChannelMembers,
        purgeAuthAttemptWindows,
        syncHandOffClosing,
        applyTaskTimeRules,
        applySessionCleanup,
        reconcileOwnership,
        projectToolCalls,
      }),
    ).rejects.toThrow("RECONCILER_BATCH_SIZE");
    await expect(
      runReconciler({
        environment: { RECONCILER_DRY_RUN: "yes" },
        logger,
        reconcileLeases,
        reconcileInterrupts,
        expireInterrupts,
        expireTerminations,
        parkDue,
        expireParked,
        remindParked,
        announceInputReturns,
        expireDecisions,
        expireToolAudits,
        expireEgressDenials,
        deleteExpiredWebSessions,
        purgeExpiredEnvStart,
        purgeFailedSlackInboundPayloads,
        purgeJudgmentBuffer,
        purgeSlackSourceMarks,
        pruneChannelSummaryHistory,
        purgeSlackChannelMembers,
        purgeAuthAttemptWindows,
        syncHandOffClosing,
        applyTaskTimeRules,
        applySessionCleanup,
        reconcileOwnership,
        projectToolCalls,
      }),
    ).rejects.toThrow("RECONCILER_DRY_RUN");
  });
});
