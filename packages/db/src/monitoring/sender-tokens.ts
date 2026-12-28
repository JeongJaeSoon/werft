import { createHash } from "node:crypto";
import { isWireValue, mint } from "@werft-ai/system";
import { and, eq, gt, lte } from "drizzle-orm";
import { DB_NOW, fromDbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { telemetrySenderTokens } from "../schema.ts";

/** The server's own processes that send their telemetry through the api. */
export const TELEMETRY_SENDERS = [
  "werft-slack",
  "werft-scheduler",
  "werft-reconciler",
] as const;
export type TelemetrySender = (typeof TELEMETRY_SENDERS)[number];

const hashed = (token: string) =>
  createHash("sha256").update(token, "utf8").digest("hex");

/** A new token, good for `ttlMs`; those that ran out are dropped on the way. */
export async function issueTelemetrySenderToken(
  db: Database,
  service: TelemetrySender,
  ttlMs: number,
): Promise<string> {
  const token = mint("telemetrySenderToken");
  await db
    .delete(telemetrySenderTokens)
    .where(lte(telemetrySenderTokens.expiresAt, DB_NOW));
  await db.insert(telemetrySenderTokens).values({
    tokenHash: hashed(token),
    service,
    expiresAt: fromDbNow(ttlMs),
  });
  return token;
}

/** Whose token this is, or null when it is none or ran out. */
export async function telemetrySenderOf(
  db: Database,
  token: string,
): Promise<TelemetrySender | null> {
  // Every worker's request asks too: its bearer is told apart unread.
  if (!isWireValue("telemetrySenderToken", token)) return null;
  const [row] = await db
    .select({ service: telemetrySenderTokens.service })
    .from(telemetrySenderTokens)
    .where(
      and(
        eq(telemetrySenderTokens.tokenHash, hashed(token)),
        gt(telemetrySenderTokens.expiresAt, DB_NOW),
      ),
    );
  return TELEMETRY_SENDERS.find((service) => service === row?.service) ?? null;
}
