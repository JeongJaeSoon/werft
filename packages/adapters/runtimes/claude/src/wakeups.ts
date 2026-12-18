/** The engine's tool that sets a wakeup for its main thread. */
export const WAKEUP_TOOL = "ScheduleWakeup";

/**
 * The wakeup the engine's main thread has pending, as its ScheduleWakeup
 * results say: each call sets the next one in place of the last, and a call
 * that stops the loop cancels it. Nothing here reads the engine's timer, so
 * a wakeup it dropped on its own still shows until the host learns of it.
 */
export class PendingWakeups {
  private at: number | undefined;

  /**
   * Takes one ScheduleWakeup result. False when it names no time it set and
   * does not say it stopped: what is pending stays as it was.
   */
  record(response: unknown): boolean {
    if (typeof response !== "object" || response === null) return false;
    const { scheduledFor, stopped } = response as Record<string, unknown>;
    if (stopped === true) {
      this.at = undefined;
      return true;
    }
    if (
      typeof scheduledFor !== "number" ||
      !Number.isFinite(scheduledFor) ||
      scheduledFor <= 0
    ) {
      return false;
    }
    this.at = scheduledFor;
    return true;
  }

  /**
   * The engine began an answer no input asked for at `now`: a wakeup due by
   * then is the one that woke it. One not due yet is still pending, since a
   * background task's end or a watched line begins such an answer too.
   */
  answerBegan(now: number): void {
    if (this.at !== undefined && this.at <= now) this.at = undefined;
  }

  times(): readonly number[] {
    return this.at === undefined ? [] : [this.at];
  }
}
