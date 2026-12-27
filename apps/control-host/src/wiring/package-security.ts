import { agentHasPushed, type Database, sessionConfigKeys } from "@werft-ai/db";
import {
  readPackageAdvisoryList,
  recordPackageHold,
  recordPackageInstalls,
  sessionOfPackagesToken,
} from "@werft-ai/db/package-security";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type DefaultBranchVersion,
  defaultBranchVersions,
  type GitHubLockfileReadGate,
} from "@werft-ai/platform";
import { routePackageSecurity } from "../api/routes/package-security/proxy-reports.ts";
import {
  packageAdvisoriesUrlFromEnv,
  startPackageAdvisories,
} from "./package-advisories.ts";

type Deps = {
  db: Database;
  logger: StructuredLogger;
  gate: GitHubLockfileReadGate;
  /** How old a release must be, in days, as it is set now. */
  minReleaseAgeDays(): Promise<number>;
};

/**
 * What the lockfiles hold on the default branches of the repositories the
 * token's session is connected to; nothing for a token that has ended.
 */
export async function defaultBranchVersionsOfToken(
  deps: Deps,
  tokenHash: Uint8Array,
): Promise<DefaultBranchVersion[] | null> {
  const { db, logger, gate } = deps;
  const session = await sessionOfPackagesToken(db, tokenHash, {
    ended: "refused",
  });
  if (session === null) return [];
  const keys = await sessionConfigKeys(db, session.sessionId);
  const workspaceOf = new Map(
    keys.map(({ repositoryId, workspaceId }) => [repositoryId, workspaceId]),
  );
  return defaultBranchVersions(
    {
      open: async (repositoryId) => {
        const workspaceId = workspaceOf.get(repositoryId);
        return workspaceId === undefined
          ? null
          : gate.lockfileRead({ workspaceId, repositoryId });
      },
      agentPushed: (repository, branch) =>
        agentHasPushed(db, repository, branch),
      logger,
    },
    {
      repositoryIds: [...workspaceOf.keys()],
      days: await deps.minReleaseAgeDays(),
    },
  );
}

/** What the server does for the checks and records of public packages. */
export function wirePackageSecurity(
  deps: Deps & { blocked(): void; environment: NodeJS.ProcessEnv },
) {
  const { db, logger } = deps;
  const advisories = startPackageAdvisories({
    db,
    logger,
    url: packageAdvisoriesUrlFromEnv(deps.environment),
  });
  return {
    /** The authorizer's listener with the proxy's package reports in front. */
    route: (
      listener: { token: string },
      rest: (request: Request) => Promise<Response>,
    ) =>
      routePackageSecurity(
        {
          recordHold: (report) => recordPackageHold(db, report),
          recordInstalls: (report) => recordPackageInstalls(db, report),
          advisories: (held) => readPackageAdvisoryList(db, held),
          defaultBranchVersions: (hash) =>
            defaultBranchVersionsOfToken(deps, hash),
          blocked: deps.blocked,
          logger,
          ...listener,
        },
        rest,
      ),
    loops: [{ name: "package-advisories", close: () => advisories.stop() }],
  };
}
