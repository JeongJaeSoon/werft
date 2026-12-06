import { readSetting, type Setting } from "../limits/index.ts";
import type { SeatSettings } from "../ports/worker-unit-of-work.ts";

/** The settings the gateway reads when a worker asks for its next turn. */
export type TurnSettingOptions = {
  /**
   * How long a turn may go with no engine activity, handed out with each
   * input. Read when there is input to hand; one that cannot read it is a
   * retryable 503. Absent, no input carries one and workers watch nothing.
   */
  turnStallAfterSec?: Setting<number>;
  /**
   * What a session's hold on its slot is judged with when its turn has
   * ended and another is queued. Read as `turnStallAfterSec`. Absent, a
   * session keeps its slot for as long as it has turns.
   */
  seats?: Setting<SeatSettings>;
};

/**
 * Each read as the next-input that asks for it sees it: a save reaches the
 * next turn, and a read that fails is the caller's `unreadable` error,
 * raised before anything is handed out, so the input stays where it was.
 */
export function turnSettingsOf(
  options: TurnSettingOptions,
  unreadable: (what: string, error: unknown) => Error,
) {
  const read = async <T>(
    setting: Setting<T> | undefined,
    what: string,
  ): Promise<T | undefined> => {
    if (setting === undefined) return undefined;
    try {
      return await readSetting(setting);
    } catch (error) {
      throw unreadable(what, error);
    }
  };
  return {
    stallAfterSec: () =>
      read(
        options.turnStallAfterSec,
        "How long a turn may go with no activity",
      ),
    seats: () =>
      read(options.seats, "How the execution slots are shared between owners"),
  };
}
