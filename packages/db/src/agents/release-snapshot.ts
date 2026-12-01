import { type Column, type SQL, sql } from "drizzle-orm";
import { agentReleases } from "../schema.ts";

/**
 * The runtime snapshot a release's row stores, as a column of a read
 * elsewhere: null when `releaseId` is null or names no row.
 */
export function releaseSnapshotOf(releaseId: Column): SQL<unknown> {
  return sql`(SELECT ${agentReleases.runtimeConfigSnapshot} FROM ${agentReleases} WHERE ${agentReleases.id} = ${releaseId})`.mapWith(
    agentReleases.runtimeConfigSnapshot,
  );
}
