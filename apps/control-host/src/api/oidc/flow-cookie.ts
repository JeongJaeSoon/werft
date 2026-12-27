import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { type ReauthAction, reauthActionSchema } from "@werft-ai/contracts";

const ALGORITHM = "aes-256-gcm";
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const FORMAT_VERSION = 1;

/**
 * What a flow may end in. `login` signs someone in; the others (an invite
 * sign-up, linking to a signed-in account, an admin's test sign-in, signing
 * in again to do one thing) carry more than this and are checked again by
 * the callback that handles them.
 */
export type FlowPurpose = "login" | "invite" | "link" | "test" | "reauth";

/**
 * What a `link` flow is bound to: who links, the session they started it from
 * and what they proved themselves with before it.
 */
export type LinkStart = {
  userId: string;
  sessionId: string;
  proof:
    | { kind: "password_entered" }
    | {
        kind: "provider";
        sessionId: string;
        issuer: string;
        subject: string;
        confirmationId: string;
        /** Whether the provider said when they signed in. */
        timed: boolean;
      };
};

/** One sign-in flow, from the start request to the callback. */
export type LoginFlow = {
  purpose: FlowPurpose;
  /** The provider the flow was started for, and its settings then. */
  providerId: string;
  configRevision: number;
  // The three values the browser must bring back; never logged.
  state: string;
  nonce: string;
  verifier: string;
  /** Milliseconds since the epoch, on this server's clock. */
  startedAt: number;
  /**
   * A `test` flow: the admin who started it, their session, and the stored
   * secret it tries (the row and its version: a slot emptied and filled
   * again counts from 1 on another row).
   */
  test?: {
    userId: string;
    sessionId: string;
    secretSlot: "current" | "next";
    secretId: string;
    secretVersion: number;
  };
  /** An `invite` flow: the one invite it was started with. */
  invite?: { inviteId: string };
  link?: LinkStart;
  /**
   * A `reauth` flow: who signs in again, from which session, to do what, and
   * the id the database knows this one confirmation by once it is used.
   */
  reauth?: {
    userId: string;
    sessionId: string;
    action: ReauthAction;
    /** Of the password `create_password` sets: the person typed it before. */
    passwordHash?: string;
    confirmationId: string;
  };
};

const PURPOSES: readonly string[] = [
  "login",
  "invite",
  "link",
  "test",
  "reauth",
];

function testOf(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const test = value as Record<string, unknown>;
  return (
    typeof test.userId === "string" &&
    test.userId !== "" &&
    typeof test.sessionId === "string" &&
    test.sessionId !== "" &&
    (test.secretSlot === "current" || test.secretSlot === "next") &&
    typeof test.secretId === "string" &&
    test.secretId !== "" &&
    Number.isInteger(test.secretVersion)
  );
}

/** An object whose named values are all non-empty text. */
function textsOf(value: unknown, names: readonly string[]): boolean {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return names.every(
    (name) => typeof record[name] === "string" && record[name] !== "",
  );
}

function linkOf(value: unknown): boolean {
  if (!textsOf(value, ["userId", "sessionId"])) return false;
  const proof = (value as { proof?: Partial<LinkStart["proof"]> }).proof;
  return (
    proof?.kind === "password_entered" ||
    (proof?.kind === "provider" &&
      textsOf(proof, ["sessionId", "issuer", "subject", "confirmationId"]) &&
      typeof proof.timed === "boolean")
  );
}

function reauthOf(value: unknown): boolean {
  if (!textsOf(value, ["userId", "sessionId", "confirmationId"])) return false;
  const { action, passwordHash } = value as Record<string, unknown>;
  const parsed = reauthActionSchema.safeParse(action);
  return (
    parsed.success &&
    (parsed.data.kind === "create_password"
      ? textsOf(value, ["passwordHash"])
      : passwordHash === undefined)
  );
}

function flowOf(value: unknown): LoginFlow | null {
  if (typeof value !== "object" || value === null) return null;
  const flow = value as Record<string, unknown>;
  const text = (name: string) =>
    typeof flow[name] === "string" && flow[name] !== "";
  if (
    typeof flow.purpose !== "string" ||
    !PURPOSES.includes(flow.purpose) ||
    !text("providerId") ||
    !text("state") ||
    !text("nonce") ||
    !text("verifier") ||
    !Number.isInteger(flow.configRevision) ||
    !Number.isFinite(flow.startedAt) ||
    // A test and a reauthentication name who runs them; no other flow
    // carries either.
    (flow.purpose === "test") !== (flow.test !== undefined) ||
    (flow.test !== undefined && !testOf(flow.test)) ||
    (flow.purpose === "reauth") !== (flow.reauth !== undefined) ||
    (flow.reauth !== undefined && !reauthOf(flow.reauth)) ||
    // What an invite or a link flow is bound to rides only on that flow.
    // That it is there is for the callback that ends the flow to require.
    (flow.invite !== undefined &&
      (flow.purpose !== "invite" || !textsOf(flow.invite, ["inviteId"]))) ||
    (flow.link !== undefined && (flow.purpose !== "link" || !linkOf(flow.link)))
  ) {
    return null;
  }
  return value as LoginFlow;
}

/**
 * Seals a value into a cookie value and opens it again (AES-256-GCM). The
 * browser holds the value and can neither read nor change it: what the
 * callback opens is exactly what the start request sealed. The cookie's
 * name and the format version are bound in, so a value sealed for anything
 * else does not open here. `shapeOf` turns what opened into a `T` or null.
 *
 * `key` is 32 bytes kept for this use alone.
 */
export function createCookieSealer<T>(
  key: Buffer,
  cookieName: string,
  shapeOf: (value: unknown) => T | null,
) {
  const aad = Buffer.from(`${cookieName}|v${FORMAT_VERSION}`, "utf8");
  return {
    seal(flow: T): string {
      const nonce = randomBytes(NONCE_BYTES);
      const cipher = createCipheriv(ALGORITHM, key, nonce, {
        authTagLength: TAG_BYTES,
      });
      cipher.setAAD(aad);
      return Buffer.concat([
        nonce,
        cipher.update(JSON.stringify(flow), "utf8"),
        cipher.final(),
        cipher.getAuthTag(),
      ]).toString("base64url");
    },

    /** Null for a value that does not open or is not a `T`. */
    open(value: string | undefined): T | null {
      if (!value) return null;
      const bytes = Buffer.from(value, "base64url");
      if (bytes.length < NONCE_BYTES + TAG_BYTES) return null;
      try {
        const decipher = createDecipheriv(
          ALGORITHM,
          key,
          bytes.subarray(0, NONCE_BYTES),
          { authTagLength: TAG_BYTES },
        );
        decipher.setAAD(aad);
        decipher.setAuthTag(bytes.subarray(-TAG_BYTES));
        const text = Buffer.concat([
          decipher.update(bytes.subarray(NONCE_BYTES, -TAG_BYTES)),
          decipher.final(),
        ]).toString("utf8");
        return shapeOf(JSON.parse(text));
      } catch {
        return null;
      }
    },
  };
}

/** A sign-in flow's sealer. */
export function createFlowSealer(key: Buffer, cookieName: string) {
  return createCookieSealer(key, cookieName, flowOf);
}
