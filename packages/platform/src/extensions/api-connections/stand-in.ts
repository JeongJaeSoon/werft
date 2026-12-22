import { createHmac } from "node:crypto";
import {
  derivedSecretKey,
  type SecretKey,
} from "../../secrets/secret-cipher.ts";

const ALPHABET =
  "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const DEFAULT_PREFIX = "werft_fake_";
const DEFAULT_RANDOM_LENGTH = 32;

/**
 * The value a session holds in place of a connection's key. It is computed,
 * not stored: the same session, connection and field always give the same
 * one, and another session gets another. It grants nothing by itself.
 */
export function apiConnectionStandIn(
  key: SecretKey,
  of: { sessionId: string; connectionId: string; fieldNo: number },
  shape: { fakePrefix: string; fakeLength: number | null },
): string {
  const prefix = shape.fakePrefix || DEFAULT_PREFIX;
  const length = shape.fakeLength ?? prefix.length + DEFAULT_RANDOM_LENGTH;
  const derived = derivedSecretKey(key, "api-connection-stand-in");
  const seed = `${of.sessionId}\n${of.connectionId}\n${of.fieldNo}`;
  let random = "";
  for (let block = 0; random.length < length - prefix.length; block++) {
    for (const byte of createHmac("sha256", derived)
      .update(`${seed}\n${block}`)
      .digest()) {
      // Bytes past the last whole run of the alphabet would favor its start.
      if (byte < 248) random += ALPHABET[byte % ALPHABET.length];
    }
  }
  return prefix + random.slice(0, length - prefix.length);
}
