import type { SessionBudget } from "../installation-limits.ts";

/** Installation-wide figures, summed across every owner. */
export type InstallationUsage = {
  /** When the database read them; each figure comes from the same statement. */
  readAt: Date;
  executionSlotsUsed: number;
  /** Sessions waiting in the scheduler's line for a slot. */
  sessionsInLine: number;
  /** Of those, the ones that gave a slot back with work still queued. */
  sessionsAfterSlotReturn: number;
  queuedInputCount: number;
  /**
   * Mention tries still in their queue `MENTION_TURN_LATE_LINE_MS` after
   * their mention came in, and when the oldest's came in (null with none).
   */
  mentionsWaiting: number;
  mentionsWaitingSince: Date | null;
  storageUsedBytes: number;
  /** null until the storage counter row exists. */
  storageUpdatedAt: Date | null;
  /** Distinct output objects named by an uncollected checkpoint. */
  outputsUsedBytes: number;
  /** null while no checkpoint has recorded an output. */
  outputsUpdatedAt: Date | null;
  /** false while an uncollected checkpoint predates output recording. */
  outputsComplete: boolean;
  /** Archived event chunks as stored in the object store. */
  archivedEventsBytes: number;
  /** null while no chunk was archived. */
  archivedEventsUpdatedAt: Date | null;
  sessions: InstallationSessionCounts;
};

/** Every owner's sessions not cleaned up, by the status their lists show. */
export type InstallationSessionCounts = {
  queued: number;
  running: number;
  needsInput: number;
  /** Each counted at this read up to one past SESSION_COUNT_EXACT_UP_TO. */
  counted: Record<PiledSessionFigure, number>;
  /**
   * Each counted to the end at the last minute the scheduler sampled; null
   * when no recent enough sample holds it.
   */
  sampled: Record<PiledSessionFigure, number | null>;
};

/** The installation figures that pile up rather than end. */
export type PiledSessionFigure = "idle" | "failed" | "stopped" | "total";

/** The execution queue over the window ending at `readAt`, read at once. */
export type ExecutionQueueFlowRecord = {
  readAt: Date;
  /** Turns a worker ran that ended in the window. */
  endedTurns: number;
  /** Over the turns a worker took in the window; null when it took none. */
  claimWaitP95Ms: number | null;
  history: ExecutionQueueHistoryRecord;
  /**
   * Every agent with a session running, waiting for an answer or idle, or
   * with something waiting in either line: the longest wait first, then the
   * most sessions running or waiting for an answer.
   */
  agents: ExecutionQueueAgentRecord[];
};

type LineWaitRecord = { waiting: number; oldestWaitSec: number };

/**
 * One agent's sessions by status now, its sessions in the scheduler's line
 * and its model calls in a provider's line, a line null with none; `agent`
 * null for no agent.
 */
export type ExecutionQueueAgentRecord = {
  agent: { id: string; slug: string; name: string } | null;
  sessions: { running: number; needsInput: number; idle: number };
  seatLine: LineWaitRecord | null;
  modelLine: LineWaitRecord | null;
};

/**
 * The scheduler's per-minute samples from `from`, one entry a minute up to
 * the current one; null where no pass wrote that minute.
 */
export type ExecutionQueueHistoryRecord = {
  from: Date;
  sessionsInLine: (number | null)[];
  executionSlotsUsed: (number | null)[];
  executionSlotLimit: (number | null)[];
};

export interface LimitsReader {
  /** `budget` judges which sessions the scheduler's line holds. */
  installationUsage(budget: SessionBudget): Promise<InstallationUsage>;
  /** `budget` judges which sessions the scheduler's line holds. */
  executionQueueFlow(
    windowSec: number,
    budget: SessionBudget,
  ): Promise<ExecutionQueueFlowRecord>;
}
