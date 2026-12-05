import { eventEngineEvent } from "@werft-ai/contracts";
import type { EventCodec, RuntimeEvent } from "@werft-ai/runtime-core";

/**
 * While something waits on a person the clock cannot run out, and it is
 * looked at this often, so the wait's end starts it over within this much.
 */
export const STALL_WAIT_RECHECK_MS = 1_000;

export type StallWatch = {
  /** Engine activity: the clock starts over. */
  touch(): void;
  stop(): void;
};

/**
 * Calls `onStall` once `afterMs` passes with no `touch`. While `waiting`
 * holds, the time does not run out: it starts over from when the wait ends.
 */
export function watchStall(options: {
  afterMs: number;
  waiting: () => boolean;
  onStall: () => void;
}): StallWatch {
  let lastActivity = performance.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = (ms: number) => {
    timer = setTimeout(check, ms);
  };
  const check = () => {
    const now = performance.now();
    if (options.waiting()) {
      lastActivity = now;
      arm(Math.min(options.afterMs, STALL_WAIT_RECHECK_MS));
      return;
    }
    const left = lastActivity + options.afterMs - now;
    if (left > 0) {
      arm(left);
      return;
    }
    timer = undefined;
    options.onStall();
  };
  arm(options.afterMs);
  return {
    touch: () => {
      lastActivity = performance.now();
    },
    stop: () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
    },
  };
}

/**
 * Whether an engine event is activity. A running tool's progress beat, sent
 * every half minute or so, says only that the tool has not returned: nothing
 * came out of it, so it does not hold the clock off. Without the runtime's
 * codec the beat cannot be told apart, and every event counts. A piece of a
 * model answer still streaming does count: bytes came, unlike a request
 * that stays open with nothing arriving.
 */
export function isActivity(
  event: RuntimeEvent,
  codec: EventCodec | undefined,
): boolean {
  if (event.type !== "public" || codec === undefined) return true;
  const neutral = codec.withNeutralFields(event.event);
  return eventEngineEvent(neutral.data)?.name !== "tool_progress";
}
