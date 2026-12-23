import { DEFAULT_DRAIN_CAP_MS } from "./drain-limits.ts";
import type { ProxyLogger } from "./logger.ts";

/**
 * What a forward connection gets once those are over: its bytes are TLS, so
 * one that is idle looks like one at work.
 */
export const DEFAULT_TUNNEL_GRACE_MS = 10_000;

export type Drainable = {
  /** Takes no new work; resolves once nothing is under way. */
  drain(): Promise<unknown>;
  /** How many are still under way. */
  open(): number;
  /** Cuts what is left. */
  stop(): void;
};

async function within(work: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    work,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, Math.max(0, ms));
    }),
  ]);
  clearTimeout(timer);
}

export async function drainThenStop(proxy: {
  /** The credential routes, the model calls' way; null when off. */
  credential: Drainable | null;
  forward: Drainable;
  logger: ProxyLogger;
  capMs?: number | undefined;
  tunnelGraceMs?: number;
  /** Said once the wait is over, with the listeners still up. */
  beforeClose?: () => Promise<void>;
}): Promise<void> {
  const { credential, forward, logger } = proxy;
  const capMs = proxy.capMs ?? DEFAULT_DRAIN_CAP_MS;
  const deadline = performance.now() + capMs;
  const forwarded = forward.drain();
  if (credential !== null) await within(credential.drain(), capMs);
  await within(
    forwarded,
    Math.min(
      proxy.tunnelGraceMs ?? DEFAULT_TUNNEL_GRACE_MS,
      deadline - performance.now(),
    ),
  );
  const cut = {
    credential_requests: credential?.open() ?? 0,
    forward_connections: forward.open(),
  };
  if (cut.credential_requests > 0 || cut.forward_connections > 0) {
    logger.warn("Proxy stopping cut what was still open", cut);
  }
  await proxy.beforeClose?.();
  credential?.stop();
  forward.stop();
}
