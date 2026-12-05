import { type AnyColumn, type SQL, sql } from "drizzle-orm";
import { providerUsage } from "../schema.ts";

/** The exchange's usage was recorded from an estimate: its answer left it out. */
export const usageEstimated = (exchangeId: AnyColumn | SQL): SQL =>
  sql`EXISTS (
    SELECT 1 FROM ${providerUsage}
    WHERE ${providerUsage.exchangeId} = ${exchangeId}
      AND ${providerUsage.estimated})`;
