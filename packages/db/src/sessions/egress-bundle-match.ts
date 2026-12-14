import { and, eq, isNull, or, type SQL, sql } from "drizzle-orm";
import { egressBundleEntries, egressBundlePlaces } from "../schema.ts";

// Only the schema below: the proxy's judgment imports these, and reaching
// the store from there loads access-control inside its own import cycle.

/**
 * An allow of every method and path: the one kind the proxy holds to while it
 * reads nothing inside HTTPS. An allow narrowed to some methods or paths opens
 * nothing here, so an image going back to this one opens no more than it was
 * given.
 */
export const plainAllow: SQL = and(
  eq(egressBundleEntries.kind, "allow"),
  isNull(egressBundleEntries.methods),
  sql`cardinality(${egressBundleEntries.pathPatterns}) = 0`,
) as SQL;

/** Placed on the whole workspace, or on the agent when there is one. */
export const placedFor = (agentId: string | null): SQL =>
  (agentId === null
    ? isNull(egressBundlePlaces.agentId)
    : or(
        isNull(egressBundlePlaces.agentId),
        eq(egressBundlePlaces.agentId, agentId),
      )) as SQL;
