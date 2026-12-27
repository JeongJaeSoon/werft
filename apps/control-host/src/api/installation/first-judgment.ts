import type { ReadyDetail } from "@werft-ai/contracts";

/** What an authorization still waits on. */
export type AuthorizationPending = NonNullable<
  ReadyDetail["authorization_pending"]
>;

/**
 * How long readiness is held back for the first judgment. The console is
 * where an owner fixes what keeps it from coming, so it opens all the same.
 */
export const FIRST_JUDGMENT_WAIT_MS = 20_000;

/**
 * Holds readiness back from the process's start until an outbound request
 * can be judged, so one sent to a ready API is not answered "ask again" for
 * what the API has yet to learn. It opens once and never closes: what is lost
 * later is waited out by the egress proxy.
 */
export function createFirstJudgment(deps: {
  /** Asks at once for what is missing. */
  ask: () => Promise<unknown>;
  /** What is missing as of the last ask, null when a request can be judged. */
  pending: () => AuthorizationPending | null;
  /** Whether what is missing can come only once this API is ready. */
  needsReady: () => boolean;
  gaveUp: (pending: AuthorizationPending | null, afterMs: number) => void;
  waitMs?: number;
  everyMs?: number;
}): { holding: () => boolean } {
  const waitMs = deps.waitMs ?? FIRST_JUDGMENT_WAIT_MS;
  let holding = true;
  // Apart from the asks, one of which may hang.
  const timer = setTimeout(() => {
    holding = false;
    deps.gaveUp(deps.pending(), waitMs);
  }, waitMs);
  void (async () => {
    while (holding) {
      const asked = await deps.ask().then(
        () => true,
        () => false,
      );
      if (asked && (deps.pending() === null || deps.needsReady())) {
        clearTimeout(timer);
        holding = false;
        return;
      }
      await Bun.sleep(deps.everyMs ?? 500);
    }
  })();
  return { holding: () => holding };
}
