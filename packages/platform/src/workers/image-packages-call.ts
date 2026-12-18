import { createHash } from "node:crypto";
import {
  type BootstrapClaimRequest,
  type ImagePackagesRequest,
  type ImagePackagesResponse,
  imagePackagesSchema,
} from "@werft-ai/contracts";
import type { ImagePackagesStore } from "./ports/image-packages.ts";
import type { WorkerFence } from "./ports/worker-unit-of-work.ts";
import { rejected, WorkerGatewayError } from "./worker-gateway-heartbeat.ts";

export type ImagePackagesDeps = {
  store: ImagePackagesStore;
  logger: { warn(message: string, fields: Record<string, unknown>): void };
};

const ANNOUNCE_REFUSALS = {
  not_announced: "This attempt's claim announced no package list",
  other_digest: "This attempt's claim announced another package list",
} as const;

/**
 * The image's package list as the worker handed it in, kept when its bytes
 * hash to the digest and the attempt's claim announced that digest. A refusal
 * is logged by digest and attempt; the list itself never is.
 */
export async function keepImagePackages(
  deps: ImagePackagesDeps,
  fence: WorkerFence,
  request: ImagePackagesRequest,
): Promise<ImagePackagesResponse> {
  const refuse = (
    reason: string,
    status: 400 | 403,
    message: string,
  ): never => {
    deps.logger.warn("Image package list refused", {
      reason,
      digest: request.digest,
      session_id: fence.sessionId,
      attempt_id: fence.attemptId,
    });
    throw new WorkerGatewayError(
      status,
      status === 403 ? "FORBIDDEN" : "BAD_REQUEST",
      message,
    );
  };
  const hashed = createHash("sha256").update(request.text).digest("hex");
  if (hashed !== request.digest) {
    refuse("digest_mismatch", 400, "The list does not hash to its digest");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(request.text);
  } catch {
    return refuse("unreadable", 400, "The list is not JSON");
  }
  const packages = imagePackagesSchema.safeParse(parsed);
  if (!packages.success) {
    return refuse("unreadable", 400, "The list is not a package list");
  }
  const kept = await deps.store.keep(fence, request.digest, packages.data);
  if (kept.outcome === "ok") return { stored: kept.stored };
  if (kept.outcome === "not_announced" || kept.outcome === "other_digest") {
    return refuse(kept.outcome, 403, ANNOUNCE_REFUSALS[kept.outcome]);
  }
  return rejected(kept);
}

/**
 * The gateway's part: the digest a claim announced, for its attempt row; the
 * claim's ask for the list when none is kept under it; and the list's route.
 * Absent, nothing is asked for and a list handed in is not kept.
 */
export function imagePackagesCalls(deps: ImagePackagesDeps | undefined) {
  return {
    claimInput: (claim: BootstrapClaimRequest) =>
      claim.image_packages === undefined
        ? {}
        : { imagePackagesDigest: claim.image_packages.digest },
    // After the claim committed: a lookup that fails asks for nothing rather
    // than fail a claim the session is already bound by.
    async wanted(
      claim: BootstrapClaimRequest,
    ): Promise<{ image_packages_wanted?: true }> {
      const digest = claim.image_packages?.digest;
      if (deps === undefined || digest === undefined) return {};
      try {
        return (await deps.store.holds(digest))
          ? {}
          : { image_packages_wanted: true };
      } catch (error) {
        deps.logger.warn("Image package list not looked up at claim", {
          digest,
          reason: error instanceof Error ? error.message : String(error),
        });
        return {};
      }
    },
    keep: async (
      fence: WorkerFence,
      request: ImagePackagesRequest,
    ): Promise<ImagePackagesResponse> =>
      deps === undefined
        ? { stored: false }
        : keepImagePackages(deps, fence, request),
  };
}
