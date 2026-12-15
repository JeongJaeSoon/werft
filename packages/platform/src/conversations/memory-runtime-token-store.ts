import {
  type ConversationRuntimeToken,
  type ConversationRuntimeTokenStore,
  ENV_RUNTIME_TOKEN_SEAT,
} from "./ports/runtime-token-store.ts";

// `revokeReason` is null for a row the environment stopped naming.
type Row = ConversationRuntimeToken & {
  revokedAt: Date | null;
  revokeReason: string | null;
};

/**
 * The runtime tokens in this process's memory, by hash, under the same rules
 * as the table. For tests, and for an API given bearers by hand.
 */
export function createMemoryConversationRuntimeTokenStore(): ConversationRuntimeTokenStore {
  const rows = new Map<string, Row>();
  const keyOf = (hash: Uint8Array) => Buffer.from(hash).toString("hex");
  return {
    async adoptEnv(hashes, now) {
      const named = new Set(hashes.map(keyOf));
      let adopted = 0;
      let revoked = 0;
      let restored = 0;
      let stillRevoked = 0;
      for (const key of named) {
        const row = rows.get(key);
        if (row === undefined) {
          rows.set(key, {
            id: crypto.randomUUID(),
            seat: ENV_RUNTIME_TOKEN_SEAT,
            origin: "env",
            revokedAt: null,
            revokeReason: null,
          });
          adopted += 1;
        } else if (
          row.revokedAt !== null &&
          row.origin === "env" &&
          row.revokeReason === null
        ) {
          row.revokedAt = null;
          restored += 1;
        } else if (row.revokedAt !== null) {
          stillRevoked += 1;
        }
      }
      for (const [key, row] of rows) {
        if (row.origin === "env" && row.revokedAt === null && !named.has(key)) {
          row.revokedAt = now;
          revoked += 1;
        }
      }
      return { adopted, revoked, restored, stillRevoked };
    },
    async byHash(hash) {
      const row = rows.get(keyOf(hash));
      if (row === undefined || row.revokedAt !== null) return null;
      return { id: row.id, seat: row.seat, origin: row.origin };
    },
  };
}
