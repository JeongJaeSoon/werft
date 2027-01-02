import type { ClaimInput } from "@werft-ai/platform";
import type { Database } from "../queries.ts";
import type { sessions } from "../schema.ts";
import { agentBuiltinToolsOf } from "./builtin-tools.ts";

/**
 * What a claim sets on its attempt from the session as it stands and from
 * what the worker was handed: the model and release, its agent's values of
 * the engine's own tools, the package list it announced, and the
 * fingerprints of the authorities its claim carries.
 */
export async function claimedColumns(
  tx: Database,
  session: Pick<typeof sessions.$inferSelect, "model" | "agentReleaseId">,
  input: Pick<ClaimInput, "imagePackagesDigest" | "egressCaFingerprints">,
) {
  return {
    model: session.model,
    agentReleaseId: session.agentReleaseId,
    builtinTools: await agentBuiltinToolsOf(tx, session),
    imagePackagesDigest: input.imagePackagesDigest ?? null,
    egressCaFingerprints: input.egressCaFingerprints ?? null,
  };
}
