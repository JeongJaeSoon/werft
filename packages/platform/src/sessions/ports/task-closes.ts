import type { TaskClosedReason } from "@werft-ai/contracts";
import type { Principal } from "../../access-control/index.ts";

/** The reasons a task's requester closes it with. */
export type RequesterCloseReason = Extract<
  TaskClosedReason,
  "completed" | "cancelled"
>;

/**
 * What closing a task did: `closing` while its worker drains, `closed`
 * at once; `refused` when the session may not close now (it needs a
 * recovery decision, has no checkpoint to end on, or runs on a legacy pod);
 * `not_permitted` when the caller may not control it.
 */
export type TaskCloseOutcome =
  | "not_permitted"
  | "closing"
  | "closed"
  | "already_closed"
  | "not_task"
  | "not_found"
  | "refused";

/**
 * What one pass of a task's time rules did: tasks set aside, tasks left to
 * a recovery decision whose close started, and tasks due but left as they
 * are because their workspace holds work no checkpoint covers.
 */
export type TaskTimeRulesApplied = {
  dormant: number;
  closed: number;
  held: number;
};

export interface TaskCloses {
  /** Closes a task for its requester with the reason they chose. */
  close(input: {
    principal: Principal;
    sessionId: string;
    reason: RequesterCloseReason;
  }): Promise<TaskCloseOutcome>;
  /**
   * Closes the open tasks whose pull requests settled, the event rules
   * of their closing rules on: completed once one merged; cancelled once
   * one closed and none is open or merged. Returns how many it closed.
   */
  closeOnPullRequests(limit: number): Promise<number>;
  /**
   * Applies their time rules to at most `limit` open tasks that come due:
   * idle for the idle days of their closing rules, or quiet for the quiet
   * days once they reached their limits. One left to a recovery decision
   * nobody made closes as abandoned after its idle days; any other is set
   * aside, open, until a turn is queued for it.
   */
  applyTimeRules(limit: number): Promise<TaskTimeRulesApplied>;
}
