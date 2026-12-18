// Test fixtures only.
import { generateKeyPairSync, type KeyObject, sign } from "node:crypto";
import { CONVERSATION_RUNTIME_ENROLL_AUDIENCE } from "@werft-ai/contracts";
import type {
  KubernetesIdentity,
  SigningKey,
} from "../api/kubernetes-enrollment.ts";

/** A cluster signing key made by the test: no cluster signs these tokens. */
export function clusterSigner(kind: "rsa" | "ec" = "rsa") {
  const kid = crypto.randomUUID();
  const { publicKey, privateKey } =
    kind === "rsa"
      ? generateKeyPairSync("rsa", { modulusLength: 2048 })
      : generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk: SigningKey = { ...publicKey.export({ format: "jwk" }), kid };
  return { kid, privateKey, jwk, alg: kind === "rsa" ? "RS256" : "ES256" };
}

export const tokenPart = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

/** A service account token of these claims, signed by `by`. */
export function mintServiceAccountToken(
  by: { kid: string; privateKey: KeyObject; alg: string },
  claims: Record<string, unknown>,
): string {
  const signedPart = `${tokenPart({ alg: by.alg, kid: by.kid })}.${tokenPart(claims)}`;
  const signature =
    by.alg === "RS256"
      ? sign("RSA-SHA256", Buffer.from(signedPart), by.privateKey)
      : sign("sha256", Buffer.from(signedPart), {
          key: by.privateKey,
          dsaEncoding: "ieee-p1363",
        });
  return `${signedPart}.${signature.toString("base64url")}`;
}

/** The API's own identity in the test's cluster. */
export const TEST_CLUSTER_IDENTITY: KubernetesIdentity = {
  issuer: "https://oidc.example.test/id/cluster",
  namespace: "werft",
  account: "werft-api",
};

const seconds = (date: Date) => Math.floor(date.getTime() / 1_000);

/**
 * The claims of a runtime Pod's enrolment token as the kubelet makes it at
 * `now`, good for ten minutes, with `change` on top.
 */
export function runtimePodClaims(
  now: Date,
  pod: { name: string; uid: string },
  change: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    iss: TEST_CLUSTER_IDENTITY.issuer,
    aud: [CONVERSATION_RUNTIME_ENROLL_AUDIENCE],
    exp: seconds(now) + 600,
    iat: seconds(now),
    nbf: seconds(now),
    sub: "system:serviceaccount:werft:werft-conversation-runtime",
    "kubernetes.io": {
      namespace: "werft",
      pod,
      serviceaccount: {
        name: "werft-conversation-runtime",
        uid: crypto.randomUUID(),
      },
    },
    ...change,
  };
}
