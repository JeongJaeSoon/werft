import { createGate } from "../../checkpoints/index.ts";

/**
 * `atOnce` slots for all sessions, of which a session holds one at a time.
 * What a session starts meanwhile waits in the session's own line, not in the
 * one for the slots, so no session keeps the others out.
 */
export function createSessionLine(atOnce: number) {
  const slot = createGate(atOnce);
  const lines = new Map<
    string,
    { next: ReturnType<typeof createGate>; tasks: number }
  >();

  /** Runs `task` once nothing else of the session's does, handing it `slot`. */
  return async function inLine<T>(
    sessionId: string,
    signal: AbortSignal,
    task: (inSlot: <U>(work: () => Promise<U>) => Promise<U>) => Promise<T>,
  ): Promise<T> {
    const line = lines.get(sessionId) ?? { next: createGate(1), tasks: 0 };
    lines.set(sessionId, line);
    line.tasks += 1;
    try {
      return await line.next(() => task((work) => slot(work, { signal })), {
        signal,
      });
    } finally {
      line.tasks -= 1;
      if (line.tasks === 0) lines.delete(sessionId);
    }
  };
}
