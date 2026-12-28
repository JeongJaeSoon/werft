import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  type BootstrapClaimResponse,
  IMAGE_PACKAGES_TEXT_MAX_BYTES,
  type ImagePackagesDigest,
  type ImagePackagesRequest,
  type ImagePackagesResponse,
  imagePackagesDigestSchema,
  imagePackagesSchema,
} from "@werft-ai/contracts";
import { loggedMessageOf } from "./message-of.ts";
import { within } from "./worker-host-types.ts";

/** The image's package list file, as read at start. */
export type ImagePackagesFile = { digest: ImagePackagesDigest; text: string };

type Warn = (message: string, fields: Record<string, unknown>) => void;

// Handing the list in waits on the gateway before the engine starts; past
// this, the session starts without it and a later claim asks again.
export const IMAGE_PACKAGES_SEND_MS = 5_000;

/**
 * The list file and its digest, or nothing when the image holds none or one
 * that is not a list: the claim then announces no list and goes on.
 */
export function readImagePackages(
  path: string,
  warn: Warn,
): ImagePackagesFile | undefined {
  let bytes: Buffer;
  try {
    bytes = readFileSync(path);
  } catch (error) {
    warn("worker.image_packages.unread", {
      path,
      reason: loggedMessageOf(error),
    });
    return undefined;
  }
  const text = bytes.toString("utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    warn("worker.image_packages.unread", { path, reason: "not JSON" });
    return undefined;
  }
  if (
    bytes.byteLength > IMAGE_PACKAGES_TEXT_MAX_BYTES ||
    !imagePackagesSchema.safeParse(parsed).success
  ) {
    warn("worker.image_packages.unread", {
      path,
      reason: "not a package list the gateway takes",
    });
    return undefined;
  }
  const digest = imagePackagesDigestSchema.parse(
    createHash("sha256").update(bytes).digest("hex"),
  );
  return { digest, text };
}

/**
 * Hands the list in when the claim asked for it. Never throws: a list that
 * did not reach the gateway is logged, and the session starts without it.
 */
export async function handInImagePackages(
  send: (request: ImagePackagesRequest) => Promise<ImagePackagesResponse>,
  list: ImagePackagesFile,
  claim: BootstrapClaimResponse,
  warn: Warn,
): Promise<void> {
  if (claim.image_packages_wanted !== true) return;
  const answered = await within(
    send({
      session_id: claim.session_id,
      turn_id: claim.turn_id,
      attempt_id: claim.attempt_id,
      lease_epoch: claim.lease_epoch,
      execution_generation: claim.execution_generation,
      auth_revision: claim.auth_revision,
      digest: list.digest,
      text: list.text,
    }).then(
      () => true,
      (error: unknown) => {
        warn("worker.image_packages.not_sent", {
          digest: list.digest,
          reason: loggedMessageOf(error),
        });
        return true;
      },
    ),
    IMAGE_PACKAGES_SEND_MS,
  );
  if (answered === undefined) {
    warn("worker.image_packages.not_sent", {
      digest: list.digest,
      reason: `no answer within ${IMAGE_PACKAGES_SEND_MS} ms`,
    });
  }
}
