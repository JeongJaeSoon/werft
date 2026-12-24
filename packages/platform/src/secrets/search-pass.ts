import {
  derivedSecretKey,
  openWithKey,
  type SecretKey,
  sealWithKey,
} from "./secret-cipher.ts";

const NONCE_BYTES = 12;

const aadOf = (agentId: string) =>
  Buffer.from(`channel_search_pass|${agentId.toLowerCase()}`, "utf8");

/**
 * Seals what Slack lets an agent's app search with (`action_token`), brought
 * by a person's message, for its way from the events route to the turn the
 * message becomes. It opens for that agent alone, and is of no use to
 * another key: one that does not open is no pass.
 */
export function searchPasses(secretKey: SecretKey) {
  const key = derivedSecretKey(secretKey, "channel-search-pass");
  return {
    seal(agentId: string, value: string): string {
      const { nonce, ciphertext } = sealWithKey(key, aadOf(agentId), value);
      return Buffer.concat([nonce, ciphertext]).toString("base64");
    },
    open(agentId: string, sealed: string): string | null {
      const bytes = Buffer.from(sealed, "base64");
      try {
        return openWithKey(key, aadOf(agentId), {
          nonce: bytes.subarray(0, NONCE_BYTES),
          ciphertext: bytes.subarray(NONCE_BYTES),
        });
      } catch {
        return null;
      }
    },
  };
}
export type SearchPasses = ReturnType<typeof searchPasses>;
