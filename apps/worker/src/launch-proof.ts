import { existsSync, readFileSync } from "node:fs";
import { ENV, WORKER_ENROLL_TOKEN_PATH } from "@werft-ai/contracts/execution";

/** The Pod a worker runs in, as it registers by it. */
export type PodLaunch = {
  /** Which launch the Pod was made for (`werft.bootstrap-fingerprint`). */
  fingerprint: string;
  /** The Pod's own account token now: the kubelet replaces it in its file. */
  token(): string;
};

/**
 * What a worker proves its launch with until the claim hands it a session
 * credential: the nonce in its environment, or its Pod.
 */
export type LaunchProof =
  | { bootstrapNonce: string; pod?: undefined }
  | { bootstrapNonce?: undefined; pod: PodLaunch };

/** Reads the Pod's token now; throws where none is mounted. */
export const podTokenAt =
  (path: string = WORKER_ENROLL_TOKEN_PATH) =>
  (): string =>
    readFileSync(path, "utf8").trim();

/** The Pod's token where one is mounted, the nonce elsewhere. */
export function launchProofFromEnv(
  environment: Record<string, string | undefined>,
  tokenPath: string = WORKER_ENROLL_TOKEN_PATH,
): LaunchProof {
  const required = (name: string) => {
    const value = environment[name];
    if (!value) throw new Error(`${name} is required`);
    return value;
  };
  if (!existsSync(tokenPath)) {
    return { bootstrapNonce: required(ENV.bootstrapNonce) };
  }
  return {
    pod: {
      fingerprint: required(ENV.launchFingerprint),
      token: podTokenAt(tokenPath),
    },
  };
}

/** What the gateway client sends as its bearer until the claim. */
export const launchBearer = (proof: LaunchProof): string | (() => string) =>
  proof.pod === undefined ? proof.bootstrapNonce : proof.pod.token;

/** What the claim says it is made with. */
export const launchCredential = (proof: LaunchProof) =>
  proof.pod === undefined
    ? ({ kind: "launch_nonce", nonce: proof.bootstrapNonce } as const)
    : ({ kind: "workload_identity", launch: proof.pod.fingerprint } as const);
