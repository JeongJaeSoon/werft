import { randomUUID } from "node:crypto";
import {
  type ConversationRuntimeToken,
  type ConversationRuntimeTokenStore,
  ENV_RUNTIME_TOKEN_SEAT,
} from "@werft-ai/platform";
import {
  and,
  eq,
  inArray,
  isNotNull,
  isNull,
  notInArray,
  type SQL,
  sql,
} from "drizzle-orm";
import type { Database } from "../queries.ts";
import { conversationRuntimeTokens as tokens } from "./schema-runtime-tokens.ts";

/** `holdsLease` over a lease's token column, never null. */
export function leaseHeldUnder(
  column: SQL,
  token: ConversationRuntimeToken | undefined,
): SQL {
  if (token === undefined) return sql`${column} IS NULL`;
  const own = sql`(${column} IS NOT NULL AND ${column} = ${token.id}::uuid)`;
  return token.origin === "env" ? sql`(${own} OR ${column} IS NULL)` : own;
}

/** `succeedsHolder` over a lease's token column, never null. */
export function leaseSucceededBy(
  column: SQL,
  token: ConversationRuntimeToken | undefined,
): SQL {
  if (token === undefined) return sql`${column} IS NULL`;
  const seat = sql`(${column} IS NOT NULL AND ${column} IN (SELECT ${tokens.id} FROM ${tokens} WHERE ${tokens.seat} = ${token.seat}))`;
  return token.origin === "env" ? sql`(${seat} OR ${column} IS NULL)` : seat;
}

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
                    seat: ENV_RUNTIME_TOKEN_SEAT,
                    tokenHash,
                    origin: "env" as const,
                    createdAt: now,
                  })),
                )
                .onConflictDoNothing({ target: tokens.tokenHash })
                .returning({ id: tokens.id });
        const restored =
          hashes.length === 0
            ? []
            : await tx
                .update(tokens)
                .set({ revokedAt: null })
                .where(
                  and(
                    eq(tokens.origin, "env"),
                    inArray(tokens.tokenHash, [...hashes]),
                    isNotNull(tokens.revokedAt),
                    isNull(tokens.revokeReason),
                  ),
                )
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
          restored: restored.length,
          stillRevoked: stillRevoked.length,
        };
      }),

    async byHash(hash) {
      const [row] = await db
        .select({ id: tokens.id, seat: tokens.seat, origin: tokens.origin })
        .from(tokens)
        .where(and(eq(tokens.tokenHash, hash), isNull(tokens.revokedAt)));
      return row ?? null;
    },
  };
}
