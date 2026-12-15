import { randomUUID } from "node:crypto";
import {
  type ConversationRuntimeTokenStore,
  ENV_RUNTIME_TOKEN_NAME,
} from "@werft-ai/platform";
import {
  and,
  eq,
  inArray,
  isNotNull,
  isNull,
  notInArray,
  sql,
} from "drizzle-orm";
import type { Database } from "../queries.ts";
import { conversationRuntimeTokens as tokens } from "./schema-runtime-tokens.ts";

export function createPostgresConversationRuntimeTokenStore(
  db: Database,
): ConversationRuntimeTokenStore {
  return {
    adoptEnv: (hashes, now) =>
      db.transaction(async (tx) => {
        // APIs starting at once take turns, so the later one's values stand
        // whole rather than each revoking the other's.
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtext('conversation_runtime_tokens:env'))`,
        );
        const adopted =
          hashes.length === 0
            ? []
            : await tx
                .insert(tokens)
                .values(
                  hashes.map((tokenHash) => ({
                    id: randomUUID(),
                    name: ENV_RUNTIME_TOKEN_NAME,
                    tokenHash,
                    origin: "env" as const,
                    createdAt: now,
                  })),
                )
                .onConflictDoNothing({ target: tokens.tokenHash })
                .returning({ id: tokens.id });
        const revoked = await tx
          .update(tokens)
          .set({ revokedAt: now })
          .where(
            and(
              eq(tokens.origin, "env"),
              isNull(tokens.revokedAt),
              hashes.length === 0
                ? undefined
                : notInArray(tokens.tokenHash, [...hashes]),
            ),
          )
          .returning({ id: tokens.id });
        const stillRevoked =
          hashes.length === 0
            ? []
            : await tx
                .select({ id: tokens.id })
                .from(tokens)
                .where(
                  and(
                    inArray(tokens.tokenHash, [...hashes]),
                    isNotNull(tokens.revokedAt),
                  ),
                );
        return {
          adopted: adopted.length,
          revoked: revoked.length,
          stillRevoked: stillRevoked.length,
        };
      }),

    async byHash(hash) {
      const [row] = await db
        .select({ id: tokens.id, name: tokens.name, origin: tokens.origin })
        .from(tokens)
        .where(and(eq(tokens.tokenHash, hash), isNull(tokens.revokedAt)));
      return row ?? null;
    },
  };
}
