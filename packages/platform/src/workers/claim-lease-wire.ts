import type { WorkerBinding } from "./ports/worker-unit-of-work.ts";

/** What a claim's answer says of its lease, its times and its workspace. */
export const claimLeaseOnWire = (binding: WorkerBinding) => ({
  lease_expires_at: binding.leaseExpiresAt.toISOString(),
  lease_remaining_ms: binding.leaseRemainingMs,
  ...(binding.workspaceId == null ? {} : { workspace_id: binding.workspaceId }),
  launched_at: binding.launchedAt?.toISOString(),
  claimed_at: binding.claimedAt?.toISOString(),
});
