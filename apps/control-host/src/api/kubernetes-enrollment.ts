import { createPublicKey, verify } from "node:crypto";
import { readFile } from "node:fs/promises";
import { CONVERSATION_RUNTIME_ENROLL_AUDIENCE } from "@werft-ai/contracts";
import type { ConversationRuntimeEnrollmentRefusal } from "@werft-ai/platform";

/** Where Kubernetes mounts a Pod's own service account: its token, the cluster's CA, its namespace. */
export const SERVICE_ACCOUNT_DIR =
  "/var/run/secrets/kubernetes.io/serviceaccount";
/** The cluster's signing keys, as every service account may read them. */
const SIGNING_KEYS_URL = "https://kubernetes.default.svc/openid/v1/jwks";
/**
 * A key id the API has not seen has it read the keys again, but no sooner
 * than this after the last read: a caller cannot make each of its requests
 * one to the cluster.
 */
const KEYS_REREAD_MS = 10_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type SigningKey = JsonWebKey & { kid?: string };

/** Who this API is in its cluster, read off its own service account token. */
export type KubernetesIdentity = {
  issuer: string;
  namespace: string;
  /** The API's service account, `<release>-api`. */
  account: string;
};

export type RuntimeTokenVerdict =
  | { ok: true; seat: string; podUid: string }
  | { ok: false; reason: ConversationRuntimeEnrollmentRefusal };

function decoded(part: string | undefined): Record<string, unknown> | null {
  if (part === undefined || part === "") return null;
  try {
    const value: unknown = JSON.parse(
      Buffer.from(part, "base64url").toString("utf8"),
    );
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};

function signed(
  key: SigningKey,
  algorithm: unknown,
  data: Buffer,
  signature: Buffer,
): boolean {
  try {
    const publicKey = createPublicKey({ key, format: "jwk" });
    if (algorithm === "RS256" && key.kty === "RSA") {
      return verify("RSA-SHA256", data, publicKey, signature);
    }
    if (algorithm === "ES256" && key.kty === "EC" && key.crv === "P-256") {
      return verify(
        "sha256",
        data,
        { key: publicKey, dsaEncoding: "ieee-p1363" },
        signature,
      );
    }
    return false;
  } catch {
    return false;
  }
}

/** The runtime's service account, by the API's own: `<release>-api` names `<release>-conversation-runtime`. */
export function runtimeAccountOf(apiAccount: string): string | null {
  return apiAccount.endsWith("-api")
    ? `${apiAccount.slice(0, -"-api".length)}-conversation-runtime`
    : null;
}

/**
 * Whether `token` is the cluster's word that a conversation runtime's Pod
 * of this installation is asking: signed by one of `keys`, issued by the
 * issuer of the API's own token, made out to enrolment alone, not run out,
 * for the runtime's service account in the API's namespace, and bound to a
 * Pod. The Pod's name is the seat. `unknown_key`: no key has its id.
 */
export function verifyRuntimeServiceAccountToken(input: {
  token: string;
  keys: readonly SigningKey[];
  own: KubernetesIdentity;
  now: Date;
}): RuntimeTokenVerdict | "unknown_key" {
  const [head, body, signature, ...rest] = input.token.split(".");
  const header = decoded(head);
  const claims = decoded(body);
  if (
    header === null ||
    claims === null ||
    signature === undefined ||
    signature === "" ||
    rest.length > 0
  ) {
    return { ok: false, reason: "credential" };
  }
  const key = input.keys.find(
    (candidate) => candidate.kid !== undefined && candidate.kid === header.kid,
  );
  if (key === undefined) return "unknown_key";
  if (
    !signed(
      key,
      header.alg,
      Buffer.from(`${head}.${body}`),
      Buffer.from(signature, "base64url"),
    )
  ) {
    return { ok: false, reason: "signature" };
  }
  if (claims.iss !== input.own.issuer) return { ok: false, reason: "issuer" };
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (
    audiences.length !== 1 ||
    audiences[0] !== CONVERSATION_RUNTIME_ENROLL_AUDIENCE
  ) {
    return { ok: false, reason: "audience" };
  }
  if (
    typeof claims.exp !== "number" ||
    claims.exp * 1_000 <= input.now.getTime()
  ) {
    return { ok: false, reason: "expired" };
  }
  const kubernetes = record(claims["kubernetes.io"]);
  const account = runtimeAccountOf(input.own.account);
  if (
    account === null ||
    kubernetes.namespace !== input.own.namespace ||
    record(kubernetes.serviceaccount).name !== account
  ) {
    return { ok: false, reason: "account" };
  }
  const pod = record(kubernetes.pod);
  if (
    typeof pod.name !== "string" ||
    pod.name.length < 1 ||
    pod.name.length > 253 ||
    typeof pod.uid !== "string" ||
    !UUID.test(pod.uid)
  ) {
    return { ok: false, reason: "pod" };
  }
  return { ok: true, seat: pod.name, podUid: pod.uid };
}

/** Thrown when the cluster's keys cannot be read: no verdict either way. */
export class SigningKeysUnavailable extends Error {
  constructor(readonly reason: string) {
    super(`The cluster's signing keys could not be read: ${reason}`);
  }
}

/**
 * Checks a runtime's service account token against the cluster's signing
 * keys, read with the API's own token and kept in memory; a key id not
 * among them has them read again. Throws `SigningKeysUnavailable` when they
 * cannot be read.
 */
export function createKubernetesEnrollment(deps: {
  own: KubernetesIdentity;
  /** The cluster's signing keys now. */
  readKeys: () => Promise<readonly SigningKey[]>;
  now?: () => Date;
}): (token: string) => Promise<RuntimeTokenVerdict> {
  const now = deps.now ?? (() => new Date());
  let keys: readonly SigningKey[] | undefined;
  let readAt = Number.NEGATIVE_INFINITY;
  let reading: Promise<readonly SigningKey[]> | undefined;
  // One read at a time, whoever asks.
  const read = () => {
    reading ??= deps
      .readKeys()
      .then((fresh) => {
        keys = fresh;
        readAt = now().getTime();
        return fresh;
      })
      .finally(() => {
        reading = undefined;
      });
    return reading;
  };
  return async (token) => {
    const check = (known: readonly SigningKey[]) =>
      verifyRuntimeServiceAccountToken({
        token,
        keys: known,
        own: deps.own,
        now: now(),
      });
    const first = check(keys ?? (await read()));
    if (first !== "unknown_key") return first;
    if (now().getTime() - readAt < KEYS_REREAD_MS) {
      return { ok: false, reason: "signature" };
    }
    const again = check(await read());
    return again === "unknown_key" ? { ok: false, reason: "signature" } : again;
  };
}

/**
 * The checker for the cluster this API runs in, or null outside Kubernetes
 * (no service account is mounted). The API's own token is read from its
 * file at each read of the keys, as the kubelet replaces it.
 */
export async function kubernetesEnrollmentFromServiceAccount(
  dir = SERVICE_ACCOUNT_DIR,
): Promise<((token: string) => Promise<RuntimeTokenVerdict>) | null> {
  const ownToken = () => readFile(`${dir}/token`, "utf8");
  let claims: Record<string, unknown> | null;
  let ca: string;
  try {
    claims = decoded((await ownToken()).trim().split(".")[1]);
    ca = await readFile(`${dir}/ca.crt`, "utf8");
  } catch {
    return null;
  }
  const kubernetes = record(claims?.["kubernetes.io"]);
  const issuer = claims?.iss;
  const namespace = kubernetes.namespace;
  const account = record(kubernetes.serviceaccount).name;
  if (
    typeof issuer !== "string" ||
    typeof namespace !== "string" ||
    typeof account !== "string"
  ) {
    return null;
  }
  return createKubernetesEnrollment({
    own: { issuer, namespace, account },
    async readKeys() {
      let response: Response;
      try {
        response = await fetch(SIGNING_KEYS_URL, {
          headers: { authorization: `Bearer ${(await ownToken()).trim()}` },
          tls: { ca },
          signal: AbortSignal.timeout(5_000),
        } as RequestInit);
      } catch (error) {
        throw new SigningKeysUnavailable(
          error instanceof Error ? error.name : "request failed",
        );
      }
      if (!response.ok) {
        throw new SigningKeysUnavailable(`status ${response.status}`);
      }
      const body = record(await response.json().catch(() => null));
      if (!Array.isArray(body.keys)) {
        throw new SigningKeysUnavailable("no keys in the answer");
      }
      return body.keys as SigningKey[];
    },
  });
}
