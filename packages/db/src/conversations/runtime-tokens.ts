import { randomUUID } from "node:crypto";
import { parseRequestId, type ReceiptOperation } from "@werft-ai/contracts";
import {
  type ConversationRuntimeRevocation,
  type ConversationRuntimeRevokeAudit,
  type ConversationRuntimeToken,
  type ConversationRuntimeTokenStore,
  ENV_RUNTIME_TOKEN_SEAT,
} from "@werft-ai/platform";
import {
  and,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  notExists,
  notInArray,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { workspaces } from "../access-control/schema.ts";
import type { Database } from "../queries.ts";
import {
  insertRequestReceipt,
  insertSystemReceipt,
} from "../sessions/index.ts";
import { conversationTurnQueue as queue } from "./schema.ts";
import { conversationRuntimeTokens as tokens } from "./schema-runtime-tokens.ts";

/**
 * Whether the token still stands. With `lock` its row is share-locked for
 * the transaction: a revoke waits for the lease being written under it, and
 * a lease begun after a revoke sees it. Taken after the queue's shared lock
 * and before any topic's, the order a revoke takes them in.
 */
export async function runtimeTokenStands(
  tx: Database,
  tokenId: string,
  lock: boolean,
): Promise<boolean> {
  const live = tx
    .select({ id: tokens.id })
    .from(tokens)
    .where(and(eq(tokens.id, tokenId), isNull(tokens.revokedAt)));
  return (await (lock ? live.for("share") : live)).length > 0;
}

// The queue's shared lock, which every transaction that ends a turn takes
// first.
const lockTurnQueueShared = (tx: Database) =>
  tx.execute(
    sql`SELECT pg_advisory_xact_lock_shared(hashtext('conversation_turn_queue'))`,
  );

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
  options: {
    /** The queue's `endHeldByTokenIn`: the turns a token taken back holds end with it. */
    endHeldByTokenIn?: (
      tx: Database,
      tokenId: string,
      now: Date,
    ) => Promise<readonly string[]>;
  } = {},
): ConversationRuntimeTokenStore {
  const endHeld = async (tx: Database, tokenId: string, now: Date) =>
    (await options.endHeldByTokenIn?.(tx, tokenId, now)) ?? [];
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
        .select({
          id: tokens.id,
          seat: tokens.seat,
          origin: tokens.origin,
          runtimeId: tokens.runtimeId,
        })
        .from(tokens)
        .where(and(eq(tokens.tokenHash, hash), isNull(tokens.revokedAt)));
      return row ?? null;
    },

    enroll: ({ tokenHash, seat, runtimeId, via, now }) =>
      db.transaction(async (tx) => {
        await lockTurnQueueShared(tx);
        // One enrolment of a seat at a time: the later one takes back the
        // earlier one's token, never both each other's.
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtext(${`conversation_runtime_tokens:seat:${seat}`}))`,
        );
        const [revokedHere] = await tx
          .select({ id: tokens.id })
          .from(tokens)
          .where(
            and(
              eq(tokens.revokeReason, "operator"),
              via.kind === "kubernetes"
                ? eq(tokens.podUid, via.podUid)
                : and(eq(tokens.enrolledVia, "socket"), eq(tokens.seat, seat)),
            ),
          )
          .limit(1);
        if (revokedHere !== undefined) {
          return { outcome: "seat_revoked" as const };
        }
        const before = await tx
          .update(tokens)
          .set({ revokedAt: now, revokeReason: "reenrolled" })
          .where(
            and(
              eq(tokens.origin, "enrolled"),
              eq(tokens.seat, seat),
              isNull(tokens.revokedAt),
            ),
          )
          .returning(record);
        const replaced: ConversationRuntimeRevocation[] = [];
        for (const token of before) {
          replaced.push({
            token,
            endedTurnIds: await endHeld(tx, token.id, now),
          });
        }
        const [token] = await tx
          .insert(tokens)
          .values({
            id: randomUUID(),
            seat,
            tokenHash,
            origin: "enrolled",
            enrolledVia: via.kind,
            podUid: via.kind === "kubernetes" ? via.podUid : null,
            runtimeId,
            createdAt: now,
          })
          .returning(record);
        if (token === undefined)
          throw new Error("the runtime token was not kept");
        await noteForEveryWorkspace(tx, "enroll_conversation_runtime_token", {
          token_id: token.id,
          seat: token.seat,
          enrolled_via: via.kind,
          replaced_ids: replaced.map((gone) => gone.token.id),
        });
        return { outcome: "enrolled" as const, token, replaced };
      }),

    revoke: ({ id, reason, now, audit }) =>
      db.transaction(async (tx) => {
        await lockTurnQueueShared(tx);
        const [token] = await tx
          .update(tokens)
          .set({ revokedAt: now, revokeReason: reason })
          .where(and(eq(tokens.id, id), isNull(tokens.revokedAt)))
          .returning(record);
        if (token === undefined) return null;
        const endedTurnIds = await endHeld(tx, id, now);
        if (audit !== undefined) {
          await insertRequestReceipt(
            tx,
            adminReceipt(audit, "revoke_conversation_runtime_token", {
              token_id: token.id,
              seat: token.seat,
              ended_turn_ids: endedTurnIds,
            }),
          );
        }
        return { token, endedTurnIds };
      }),

    async used({ id, now, turnsAtOnce }) {
      await db
        .update(tokens)
        .set({
          firstUsedAt: sql`coalesce(${tokens.firstUsedAt}, ${now.toISOString()}::timestamptz)`,
          reportedAt: now,
          ...(turnsAtOnce === undefined ? {} : { turnsAtOnce }),
        })
        .where(and(eq(tokens.id, id), isNull(tokens.revokedAt)));
    },

    remove: ({ id, audit }) =>
      db.transaction(async (tx) => {
        const [token] = await tx
          .select(record)
          .from(tokens)
          .where(eq(tokens.id, id))
          .for("update");
        if (token === undefined) return { outcome: "unknown" as const };
        if (token.revokedAt === null) return { outcome: "live" as const };
        const [held] = await tx
          .select({ turnId: queue.turnId })
          .from(queue)
          .where(and(eq(queue.runtimeTokenId, id), eq(queue.state, "leased")))
          .limit(1);
        if (held !== undefined) return { outcome: "holds_turns" as const };
        await tx.delete(tokens).where(eq(tokens.id, id));
        await insertRequestReceipt(
          tx,
          adminReceipt(audit, "delete_conversation_runtime_token", {
            token_id: token.id,
            seat: token.seat,
          }),
        );
        return { outcome: "removed" as const, token };
      }),

    forgetSilent: (before) =>
      db.transaction(async (tx) => {
        await lockTurnQueueShared(tx);
        // Waits for a lease being written under one of these, so the delete
        // below, a statement of its own, sees it.
        const silent = await tx
          .select({ id: tokens.id })
          .from(tokens)
          .where(
            and(
              eq(tokens.enrolledVia, "kubernetes"),
              // Not what an operator took back, nor a copy that was caught.
              or(
                isNull(tokens.revokeReason),
                inArray(tokens.revokeReason, ["reenrolled", "left"]),
              ),
              lt(
                sql`coalesce(${tokens.reportedAt}, ${tokens.createdAt})`,
                before.toISOString(),
              ),
            ),
          )
          .for("update");
        if (silent.length === 0) return [];
        const gone = await tx
          .delete(tokens)
          .where(
            and(
              inArray(
                tokens.id,
                silent.map((row) => row.id),
              ),
              notExists(
                tx
                  .select({ one: sql`1` })
                  .from(queue)
                  .where(
                    and(
                      eq(queue.runtimeTokenId, tokens.id),
                      eq(queue.state, "leased"),
                    ),
                  ),
              ),
            ),
          )
          .returning(record);
        for (const token of gone) {
          await noteForEveryWorkspace(tx, "expire_conversation_runtime_token", {
            token_id: token.id,
            seat: token.seat,
          });
        }
        return gone;
      }),

    list: () =>
      db
        .select(record)
        .from(tokens)
        .orderBy(
          sql`${tokens.revokedAt} IS NOT NULL`,
          desc(tokens.createdAt),
          tokens.id,
        ),
  };
}

const record = {
  id: tokens.id,
  seat: tokens.seat,
  origin: tokens.origin,
  runtimeId: tokens.runtimeId,
  enrolledVia: tokens.enrolledVia,
  podUid: tokens.podUid,
  createdAt: tokens.createdAt,
  firstUsedAt: tokens.firstUsedAt,
  turnsAtOnce: tokens.turnsAtOnce,
  reportedAt: tokens.reportedAt,
  revokedAt: tokens.revokedAt,
  revokeReason: tokens.revokeReason,
};

// A runtime serves the whole installation and no person acted, so every
// workspace's record says it, with no actor.
async function noteForEveryWorkspace(
  tx: Database,
  operation: ReceiptOperation,
  result: Record<string, unknown>,
) {
  for (const { id } of await tx
    .select({ id: workspaces.id })
    .from(workspaces)) {
    await insertSystemReceipt(tx, {
      id: randomUUID(),
      ownerId: id,
      requestId: null,
      operation,
      targetRef: {
        resource: { kind: "workspace", id },
        workspace_id: id,
      },
      status: "succeeded",
      result,
    });
  }
}

// An admin's act on a token, kept under the workspace they signed in to, as
// their other installation settings are. Never the token's text or hash.
function adminReceipt(
  audit: ConversationRuntimeRevokeAudit,
  operation: ReceiptOperation,
  result: Record<string, unknown>,
) {
  return {
    id: audit.receiptId,
    ownerId: audit.workspaceId,
    requestId: parseRequestId(audit.requestId),
    operation,
    targetRef: {
      resource: { kind: "workspace", id: audit.workspaceId },
      workspace_id: audit.workspaceId,
    },
    status: "succeeded" as const,
    result,
    actor: {
      principal: { kind: "user" as const, id: audit.userId },
      actor_user_id: audit.userId,
      agent_id: null,
    },
  };
}
