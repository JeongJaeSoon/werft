import { createPrivateKey, sign } from "node:crypto";
import { isRecord } from "@werft-ai/contracts";
import type {
  ServiceAccountKey,
  WorkspaceMcpOAuthPin,
  WorkspaceMcpTokens,
} from "../ports/workspace-mcp-store.ts";
import {
  scopeWidens,
  tokenRequest,
  type WorkspaceMcpRemoteDeps,
  WorkspaceMcpRemoteError,
} from "./remote.ts";

/** The most an assertion may stand for (RFC 7523 at Google). */
const ASSERTION_SECONDS = 3600;

/**
 * The account and key of a Google service account's key file; null when the
 * text is none. Nothing else the file says is used: where the key is sent is
 * the server's own token endpoint, not the file's `token_uri`.
 */
export function serviceAccountKeyOf(file: string): ServiceAccountKey | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(file);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed.type !== "service_account") return null;
  const {
    client_email: email,
    private_key_id: keyId,
    private_key: privateKey,
  } = parsed;
  if (
    typeof email !== "string" ||
    !/^[\x21-\x3f\x41-\x7e]{1,64}@[a-z0-9.-]{1,253}$/i.test(email) ||
    typeof keyId !== "string" ||
    !/^[\x21-\x7e]{1,128}$/.test(keyId) ||
    typeof privateKey !== "string"
  ) {
    return null;
  }
  try {
    if (createPrivateKey(privateKey).asymmetricKeyType !== "rsa") return null;
  } catch {
    return null;
  }
  return { email, keyId, privateKey };
}

const segment = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

/**
 * An access token for the service account itself. The assertion names no
 * person (`sub`): it acts for no one in the company's domain, and reads only
 * what was shared with it.
 */
export async function serviceAccountTokens(
  deps: WorkspaceMcpRemoteDeps,
  input: { pin: WorkspaceMcpOAuthPin; key: ServiceAccountKey; now: Date },
): Promise<WorkspaceMcpTokens> {
  const { pin, key, now } = input;
  const at = Math.floor(now.getTime() / 1000);
  const signed = `${segment({ alg: "RS256", typ: "JWT", kid: key.keyId })}.${segment(
    {
      iss: key.email,
      scope: pin.scope ?? "",
      aud: pin.tokenEndpoint,
      iat: at,
      exp: at + ASSERTION_SECONDS,
    },
  )}`;
  const assertion = `${signed}.${sign("RSA-SHA256", Buffer.from(signed), key.privateKey).toString("base64url")}`;
  const tokens = await tokenRequest(
    deps,
    pin,
    null,
    {
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    },
    [assertion],
    now,
  );
  if (tokens.scope !== null && scopeWidens(tokens.scope, pin.scope)) {
    throw new WorkspaceMcpRemoteError(
      "scope_widened",
      "The server granted more than was asked for",
    );
  }
  // The key renews it; a refresh token would be another way in to keep.
  return { ...tokens, refreshToken: null, scope: tokens.scope ?? pin.scope };
}
