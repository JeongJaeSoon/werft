import type { BootstrapClaimRequest } from "@werft-ai/contracts";
import { API_ERROR_DEFINITIONS } from "@werft-ai/contracts/errors";
import { hashToken } from "../token-hash.ts";
import type { ResolvedCredential } from "./ports/worker-unit-of-work.ts";
import {
  WorkerGatewayError,
  type WorkerGatewayStatus,
} from "./worker-gateway-heartbeat.ts";

/** Why a worker's own account token registered nothing; for the log alone. */
export type WorkerPodRefusal =
  | "credential"
  | "signature"
  | "issuer"
  | "audience"
  | "expired"
  | "account"
  /** A token that names no Pod, or another launch's. */
  | "pod"
  | "revoked_seat"
  /** A launch whose fingerprint is no longer this one. */
  | "launch";

/** A caller whose Pod the cluster vouches for, by the Pod's name. */
export type WorkerPodPrincipal = { kind: "pod"; name: string };

/** How a worker registers as the Pod it runs in. */
export type WorkerPodEnrollment = {
  /** The worker Pod `token` was made for, or why it is none. */
  podOf(
    token: string,
  ): Promise<
    | { ok: true; name: string }
    | { ok: false; reason: WorkerPodRefusal }
    | { readonly unavailable: string }
  >;
  /** The Pod the scheduler makes for a launch; null for a launch it can make none for. */
  podNameFor(launch: {
    executionId: string;
    generation: number;
  }): string | null;
  /** The launch's stored credential hash while it still has `fingerprint`. */
  nonceHashOf(launch: {
    executionId: string;
    fingerprint: string;
  }): Promise<Uint8Array | null>;
  refused(reason: WorkerPodRefusal, pod: string | null): void;
};

/** A bearer the cluster signed; none the platform mints has this shape. */
const signedByCluster = (token: string) => token.split(".").length === 3;

/** The Pod a bearer stands for, or null when it is a credential of the platform's own. */
export async function podPrincipalOf(
  pods: WorkerPodEnrollment | undefined,
  token: string | null,
): Promise<WorkerPodPrincipal | null> {
  if (pods === undefined || token === null || !signedByCluster(token)) {
    return null;
  }
  const verdict = await pods.podOf(token);
  if ("unavailable" in verdict) {
    throw refusal(
      "BACKEND_UNAVAILABLE",
      "The cluster's signing keys could not be read",
    );
  }
  if (!verdict.ok) {
    pods.refused(verdict.reason, null);
    throw launchRefused();
  }
  return { kind: "pod", name: verdict.name };
}

const refusal = (
  code: "BACKEND_UNAVAILABLE" | "UNAUTHORIZED" | "FORBIDDEN",
  message: string,
) =>
  new WorkerGatewayError(
    API_ERROR_DEFINITIONS[code].status as WorkerGatewayStatus,
    code,
    message,
  );

const launchRefused = () =>
  refusal(
    "UNAUTHORIZED",
    "Launch credential is unknown, expired or bound to another execution",
  );

/**
 * The stored hash of the launch a claim is for. A nonce is its own proof. A
 * Pod proves who it is, and is given the launch it was made for alone: the
 * one its name says, as long as the fingerprint is that launch's current
 * one, so an earlier Pod of the same name registers nothing.
 */
export async function claimedLaunch(
  pods: WorkerPodEnrollment | undefined,
  principal: Exclude<ResolvedCredential, null> | WorkerPodPrincipal,
  request: BootstrapClaimRequest,
): Promise<Uint8Array> {
  const { credential } = request;
  if (credential.kind === "launch_nonce") {
    if (principal.kind !== "bootstrap") {
      throw refusal(
        "FORBIDDEN",
        "bootstrapClaim requires the launch nonce as bearer token",
      );
    }
    return hashToken(credential.nonce);
  }
  if (principal.kind !== "pod" || pods === undefined) {
    throw refusal(
      "FORBIDDEN",
      "workload_identity bootstrap requires the worker Pod's own token as bearer token",
    );
  }
  const expected = pods.podNameFor({
    executionId: request.execution_id,
    generation: request.execution_generation,
  });
  if (principal.name !== expected) {
    pods.refused("pod", principal.name);
    throw launchRefused();
  }
  const nonceHash = await pods.nonceHashOf({
    executionId: request.execution_id,
    fingerprint: credential.launch,
  });
  if (nonceHash === null) {
    pods.refused("launch", principal.name);
    throw launchRefused();
  }
  return nonceHash;
}
