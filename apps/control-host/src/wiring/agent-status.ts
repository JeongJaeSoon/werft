import {
  connectionWaitsOf,
  createPostgresAddressAskStore,
  createPostgresWerftStatusStore,
  createPostgresWorkReadStore,
  createPostgresWorkStore,
  type Database,
  openWaitsOf,
  sessionStatusReads,
  type WerftStatusReads,
} from "@werft-ai/db";
import {
  createWorkFinder,
  findWorkPart,
  PUBLIC_PACKAGE_HOSTS,
  sessionAddressAskPart,
  sessionStatusPart,
} from "@werft-ai/platform";
import { egressCredentialRoutesOf } from "../api/egress/egress-credential-route.ts";
import { wireCompanyMasking } from "./masking-rules.ts";

type PartDeps = Parameters<typeof sessionStatusPart>[0];

/**
 * How an agent stands in Werft now, read one way: as the tool of its
 * sessions, and what its conversations' turns call the same tool with. With
 * it, the sessions' card about an address that reading shows as refused.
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
      waits: async (ask) =>
        (
          await Promise.all([openWaitsOf(db, ask), connectionWaitsOf(db, ask)])
        ).flat(),
      session: sessionStatusReads(db),
    }),
    reads: createPostgresWorkReadStore(db),
  };
  return {
    deps,
    parts: [
      sessionStatusPart(deps),
      sessionAddressAskPart({
        ...asked,
        store: createPostgresAddressAskStore(db, {
          routed: credential.routed,
          modelEndpoints: credential.modelEndpoints,
          packageHosts: PUBLIC_PACKAGE_HOSTS,
        }),
        reads: deps.reads,
        checked: wireCompanyMasking(db).checked,
      }),
    ],
  };
}

type FindingDeps = Parameters<typeof findWorkPart>[0];

/**
 * An agent's own past and present work, found by one judgment of who reads
 * the answer: as the tool of its sessions, and what its conversations' turns
 * call the same tool with.
 */
export function wireWorkFinding({
  db,
  events,
  consoleOrigin,
  ...asked
}: Pick<FindingDeps, "authorization" | "readers"> &
  Omit<Parameters<typeof createWorkFinder>[0], "store"> & { db: Database }) {
  const deps = {
    ...asked,
    finder: createWorkFinder({
      store: createPostgresWorkStore(db),
      events,
      consoleOrigin,
    }),
    reads: createPostgresWorkReadStore(db),
  };
  return { deps, part: findWorkPart(deps) };
}
