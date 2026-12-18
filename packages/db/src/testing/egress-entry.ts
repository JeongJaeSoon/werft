import type { EgressEntryMethod } from "@werft-ai/contracts";
import type { Database } from "../queries.ts";
import {
  insertEgressBundleEntries,
  placedBundle,
} from "../sessions/egress-destinations.ts";

/**
 * An allowed address in the bundle of its place, as the console adds one:
 * the whole workspace's (no agent) or one agent's. Returns the entry's id.
 */
export async function fixtureEgressEntry(
  db: Database,
  values: {
    workspaceId: string;
    agentId?: string | null;
    host: string;
    port?: number;
    network?: "public" | "private";
    kind?: "allow" | "block";
    methods?: EgressEntryMethod[];
    pathPatterns?: string[];
    createdByUserId?: string;
  },
): Promise<string> {
  const { workspaceId, agentId = null, ...entry } = values;
  const id = crypto.randomUUID();
  await insertEgressBundleEntries(db, [
    {
      id,
      bundleId: await placedBundle(db, workspaceId.toLowerCase(), agentId),
      workspaceId: workspaceId.toLowerCase(),
      port: 443,
      network: entry.kind === "block" ? null : "public",
      ...entry,
    },
  ]);
  return id;
}
