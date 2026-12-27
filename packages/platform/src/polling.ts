export type Polling = { stop(): Promise<void> };

export function delay(ms: number): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

/** `delay`, ended early by `signal`; it never rejects. */
export function delayOrAbort(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

/**
 * Runs `pass` `intervalMs` after start and then `intervalMs` after each pass
 * ends, so passes never overlap. A pass that throws goes to `onError` and
 * the next one is still scheduled. `wake` runs the next pass now, or as soon
 * as the one in flight ends. `stop` cancels the next pass and waits for
 * the one in flight, which can read `stopped` to end early.
 */
export function startPolling(
  intervalMs: number,
  pass: (stopped: () => boolean) => Promise<unknown>,
  onError: (error: unknown) => void,
): Polling & { wake(): void } {
  let stopped = false;
  let woken = false;
  // Undefined while a pass is in flight.
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> = Promise.resolve();
  const tick = () => {
    timer = undefined;
    running = (async () => {
      do {
        woken = false;
        try {
          await pass(() => stopped);
        } catch (error) {
          onError(error);
        }
      } while (woken && !stopped);
      if (!stopped) timer = setTimeout(tick, intervalMs);
    })();
  };
  timer = setTimeout(tick, intervalMs);
  return {
    wake() {
      if (stopped) return;
      if (timer === undefined) {
        woken = true;
        return;
      }
      clearTimeout(timer);
      tick();
    },
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await running;
    },
  };
}
