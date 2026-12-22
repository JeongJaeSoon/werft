export const DEFAULT_LEASE_TTL_MS = 30_000;
/**
 * The lease an api that is leaving gives. A worker lets go 10 s before the
 * lease it holds ends (WORKER_LEASE_SAFETY_MARGIN_MS), so the last long beat
 * carries it 65 s: past the 60 s its event and input retries run, and past a
 * stop of the api (drain and close, 43 s at most) plus its start. The server
 * and the worker read the same value from one answer, so the fence holds.
 */
export const RESTART_LEASE_TTL_MS = 75_000;

export type LeaseOptions = {
  /** How long a heartbeat extends the lease; DEFAULT_LEASE_TTL_MS if unset. */
  leaseTtlMs?: number;
  /**
   * True while the api is leaving. Heartbeats and claims answered then carry
   * RESTART_LEASE_TTL_MS instead, so a worker rides out the restart.
   */
  leaving?: () => boolean;
};

/** Asked at each grant, since an api can start leaving at any time. */
export function leaseTtlOf({
  leaseTtlMs = DEFAULT_LEASE_TTL_MS,
  leaving,
}: LeaseOptions): () => number {
  return () => (leaving?.() === true ? RESTART_LEASE_TTL_MS : leaseTtlMs);
}
