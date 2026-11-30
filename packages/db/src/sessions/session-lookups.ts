import type { OriginRef } from "@werft-ai/contracts";
import { and, eq, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { idempotencyKeys, receipts, turns } from "../schema.ts";
import { CREATE_SESSION, SESSIONS_RESOURCE } from "./postgres-unit-of-work.ts";

/**
 * The session `createSession` made for `principal` under the idempotency
 * key `key`; null when it made none, or its receipt names none.
 */
export async function sessionMadeUnderKey(
  db: Database,
  input: { principal: string; key: string },
): Promise<string | null> {
  const [row] = await db
    .select({ result: receipts.result })
    .from(idempotencyKeys)
    .innerJoin(receipts, eq(receipts.id, idempotencyKeys.receiptId))
    .where(
      and(
        eq(idempotencyKeys.principal, input.principal),
        eq(idempotencyKeys.operation, CREATE_SESSION),
        eq(idempotencyKeys.resource, SESSIONS_RESOURCE),
        eq(idempotencyKeys.key, input.key),
      ),
    )
    .limit(1);
  const made = (row?.result as { session_id?: unknown } | null | undefined)
    ?.session_id;
  return typeof made === "string" ? made : null;
}

/**
 * The turn of `sessionId` whose input came from the place `ref` names: a
 * turn whose kept reference holds all of `ref`. The reference stays the
 * surface's; it is matched whole, its fields unread here.
 */
export async function turnOfOrigin(
  db: Database,
  sessionId: string,
  ref: OriginRef,
): Promise<{ sequence: number; requesterId: string | null } | null> {
  const [row] = await db
    .select({ sequence: turns.sequence, requesterId: turns.requesterId })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, sessionId.toLowerCase()),
        sql`${turns.slackMessage} @> ${JSON.stringify(ref)}::jsonb`,
      ),
    )
    .limit(1);
  return row ?? null;
}
