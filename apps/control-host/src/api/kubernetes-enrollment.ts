import { createPublicKey, verify } from "node:crypto";
import { readFileSync } from "node:fs";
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

/** Whose Pods may ask, and with a token made out to whom. */
export type PodSeat = {
  audience: string;
  /** The installation's component, which names the Pods' service account. */
  component: string;
  /** Where those Pods run; the API's own namespace when absent. */
  namespaces?: readonly string[];
};

export const RUNTIME_SEAT: PodSeat = {
  audience: CONVERSATION_RUNTIME_ENROLL_AUDIENCE,
  component: "conversation-runtime",
};

/** A component's service account, by the API's own: `<release>-api` names `<release>-<component>`. */
export function accountOf(
  apiAccount: string,
  component: string,
): string | null {
  return apiAccount.endsWith("-api")
    ? `${apiAccount.slice(0, -"-api".length)}-${component}`
    : null;
}

/**
 * Whether `token` is the cluster's word that a Pod of `seat` in this
 * installation is asking: signed by one of `keys`, issued by the issuer of
 * the API's own token, made out to that seat's enrolment alone, not run out,
 * for the seat's service account in a namespace of its own, and bound to a
 * Pod, whose name is the answer's. `unknown_key`: no key has its id.
 */
export function verifyServiceAccountToken(input: {
  token: string;
  keys: readonly SigningKey[];
  own: KubernetesIdentity;
  seat: PodSeat;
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
  if (audiences.length !== 1 || audiences[0] !== input.seat.audience) {
    return { ok: false, reason: "audience" };
  }
  if (
    typeof claims.exp !== "number" ||
    claims.exp * 1_000 <= input.now.getTime()
  ) {
    return { ok: false, reason: "expired" };
  }
  const kubernetes = record(claims["kubernetes.io"]);
  const account = accountOf(input.own.account, input.seat.component);
  const namespaces = input.seat.namespaces ?? [input.own.namespace];
  if (
    account === null ||
    typeof kubernetes.namespace !== "string" ||
    !namespaces.includes(kubernetes.namespace) ||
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

/** The cluster's keys could not be read, and why: no verdict either way. */
export type SigningKeysUnavailable = { readonly unavailable: string };

/** A token's verdict, or none while the keys cannot be read. */
export type RuntimeTokenCheck = (
  token: string,
) => Promise<RuntimeTokenVerdict | SigningKeysUnavailable>;

/**
 * Checks a Pod's service account token against the cluster's signing keys,
 * read with the API's own token and kept in memory; a key id not among them
 * has them read again.
 */
export function createKubernetesEnrollment(deps: {
  own: KubernetesIdentity;
  /** The conversation runtime's unless given. */
  seat?: PodSeat;
  /** The cluster's signing keys now. */
  readKeys: () => Promise<readonly SigningKey[] | SigningKeysUnavailable>;
  now?: () => Date;
}): RuntimeTokenCheck {
  const now = deps.now ?? (() => new Date());
  let keys: readonly SigningKey[] | undefined;
  let readAt = Number.NEGATIVE_INFINITY;
  let reading: ReturnType<typeof deps.readKeys> | undefined;
  // One read at a time, whoever asks. A failed read keeps what was read
  // before.
  const read = () => {
    reading ??= deps
      .readKeys()
      .then((fresh) => {
        if (!("unavailable" in fresh)) {
          keys = fresh;
          readAt = now().getTime();
        }
        return fresh;
      })
      .finally(() => {
        reading = undefined;
      });
    return reading;
  };
  return async (token) => {
    const check = (known: readonly SigningKey[]) =>
      verifyServiceAccountToken({
        token,
        keys: known,
        own: deps.own,
        seat: deps.seat ?? RUNTIME_SEAT,
        now: now(),
      });
    const known = keys ?? (await read());
    if ("unavailable" in known) return known;
    const first = check(known);
    if (first !== "unknown_key") return first;
    if (now().getTime() - readAt < KEYS_REREAD_MS) {
      return { ok: false, reason: "signature" };
    }
    const fresh = await read();
    if ("unavailable" in fresh) return fresh;
    const again = check(fresh);
    return again === "unknown_key" ? { ok: false, reason: "signature" } : again;
  };
}

/**
 * The checker for the cluster this API runs in, or null outside Kubernetes
 * (no service account is mounted). The API's own token is read from its
 * file at each read of the keys, as the kubelet replaces it. Who the API is
 * is read off the mounted files at once, so the start waits on nothing.
 */
export function kubernetesEnrollmentFromServiceAccount(
  dir = SERVICE_ACCOUNT_DIR,
  seat = RUNTIME_SEAT,
): RuntimeTokenCheck | null {
  const ownToken = () => readFile(`${dir}/token`, "utf8");
  let claims: Record<string, unknown> | null;
  let ca: string;
  try {
    claims = decoded(readFileSync(`${dir}/token`, "utf8").trim().split(".")[1]);
    ca = readFileSync(`${dir}/ca.crt`, "utf8");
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
    seat,
    async readKeys() {
      let response: Response;
      try {
        response = await fetch(SIGNING_KEYS_URL, {
          headers: { authorization: `Bearer ${(await ownToken()).trim()}` },
          tls: { ca },
          signal: AbortSignal.timeout(5_000),
        } as RequestInit);
      } catch (error) {
        return {
          unavailable: error instanceof Error ? error.name : "request failed",
        };
      }
      if (!response.ok) return { unavailable: `status ${response.status}` };
      const body = record(await response.json().catch(() => null));
      if (!Array.isArray(body.keys)) {
        return { unavailable: "no keys in the answer" };
      }
      return body.keys as SigningKey[];
    },
  });
}
