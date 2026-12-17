import type { ClaimInput } from "@werft-ai/platform";
import type { sessions } from "../schema.ts";

/**
 * What a claim sets on its attempt from the session as it stands and from
 * what the worker was handed: the model and release, the package list it
 * announced, and the fingerprints of the authorities its claim carries.
 */
export function claimedColumns(
  session: Pick<typeof sessions.$inferSelect, "model" | "agentReleaseId">,
  input: Pick<ClaimInput, "imagePackagesDigest" | "egressCaFingerprints">,
) {
  return {
    model: session.model,
    agentReleaseId: session.agentReleaseId,
    imagePackagesDigest: input.imagePackagesDigest ?? null,
    egressCaFingerprints: input.egressCaFingerprints ?? null,
  };
}
