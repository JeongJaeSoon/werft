import {
  createPostgresWerftStatusStore,
  createPostgresWorkReadStore,
  type Database,
  openWaitsOf,
  sessionStatusReads,
  type WerftStatusReads,
} from "@werft-ai/db";
import { sessionStatusPart } from "@werft-ai/platform";
import { egressCredentialRoutesOf } from "../api/egress/egress-credential-route.ts";

type PartDeps = Parameters<typeof sessionStatusPart>[0];

/**
 * How an agent stands in Werft now, read one way: as the tool of its
 * sessions, and what its conversations' turns call the same tool with.
 */
export function wireAgentStatus({
  db,
  objectStoreUrl,
  minReleaseAgeDays,
  ...asked
}: Omit<PartDeps, "store" | "reads"> &
  Pick<WerftStatusReads, "minReleaseAgeDays"> & {
    db: Database;
    objectStoreUrl: string | null;
  }) {
  const credential = egressCredentialRoutesOf(db, objectStoreUrl);
  const deps = {
    ...asked,
    store: createPostgresWerftStatusStore(db, {
      minReleaseAgeDays,
      routesOf: async (workspaceId) => {
        const [routed, modelEndpoint] = await Promise.all([
          credential.routed(workspaceId),
          credential.modelEndpoints(workspaceId),
        ]);
        return { routed, modelEndpoint };
      },
      waits: (ask) => openWaitsOf(db, ask),
      session: sessionStatusReads(db),
    }),
    reads: createPostgresWorkReadStore(db),
  };
  return { deps, part: sessionStatusPart(deps) };
}
