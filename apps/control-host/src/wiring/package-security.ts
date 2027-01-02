import {
  agentHasPushed,
  createPostgresCatalogRepositoryStore,
  createPostgresPackageFindingsStore,
  createPostgresPackageSecurityStore,
  type Database,
  sessionConfigKeys,
} from "@werft-ai/db";
import { createPostgresEnvironmentRunStore } from "@werft-ai/db/environments";
import {
  allowancesOfPackagesToken,
  allowancesOfWorkspace,
  readPackageAdvisoryList,
  recordPackageHold,
  recordPackageInstalls,
  sessionOfPackagesToken,
  toolVersions,
} from "@werft-ai/db/package-security";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type AdvisoriesInUse,
  type AuthorizationPolicy,
  createPackageFindings,
  createPackageSecurityService,
  type DefaultBranchVersion,
  defaultBranchVersions,
  type GitHubDependabotAlertsReadGate,
  type GitHubLockfileReadGate,
  type GitHubPullRequestChecksReadGate,
  type SessionService,
  startPolling,
} from "@werft-ai/platform";
import { unpackAdvisoryList } from "@werft-ai/system/package-advisories";
import type { ApiRouter } from "../api/app.ts";
import type { ProxyToken } from "../api/egress/proxy-bearer.ts";
import { registerPackageSecurityRoutes } from "../api/routes/package-security/package-security.ts";
import { routePackageSecurity } from "../api/routes/package-security/proxy-reports.ts";
import {
  packageAdvisoriesUrlFromEnv,
  startPackageAdvisories,
  startToolVersions,
  toolVersionsUrlOf,
} from "./package-advisories.ts";

/** How often a replica looks for a repository, check or list that is due. */
const LOOK_MS = 60_000;

type Deps = {
  db: Database;
  logger: StructuredLogger;
  gate: GitHubLockfileReadGate;
  /** How old a release must be, in days, as it is set now. */
  minReleaseAgeDays(): Promise<number>;
};

/**
 * What the lockfiles hold on the default branches of the repositories the
 * token's session is connected to, or of the one its preparation is of;
 * nothing for a token that has ended.
 */
export async function defaultBranchVersionsOfToken(
  deps: Deps,
  tokenHash: Uint8Array,
): Promise<DefaultBranchVersion[] | null> {
  const { db, logger, gate } = deps;
  const session = await sessionOfPackagesToken(db, tokenHash, {
    ended: "refused",
  });
  const run =
    session === null
      ? await createPostgresEnvironmentRunStore(db).run(tokenHash)
      : null;
  const keys =
    session !== null
      ? await sessionConfigKeys(db, session.sessionId)
      : run && [run];
  if (keys === null) return [];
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

/** The advisory list in use, unpacked again only once it changed. */
function advisoriesInUse(db: Database) {
  let held: AdvisoriesInUse | null = null;
  return async (): Promise<AdvisoriesInUse | null> => {
    const read = await readPackageAdvisoryList(db, held?.sha256);
    if (read === "unchanged") return held;
    const list = read && unpackAdvisoryList(read.content);
    held = read && list && { sha256: read.sha256, list };
    return held;
  };
}

export function wirePackageSecurity(
  deps: Deps & {
    gate: GitHubPullRequestChecksReadGate & GitHubDependabotAlertsReadGate;
    blocked(): void;
  },
) {
  const { db, logger } = deps;
  const url = packageAdvisoriesUrlFromEnv(process.env);
  const advisories = startPackageAdvisories({ db, logger, url });
  const tools = startToolVersions({ db, logger, url: toolVersionsUrlOf(url) });
  const stopping = new AbortController();
  const inUse = advisoriesInUse(db);
  const findings = createPackageFindings({
    store: createPostgresPackageFindingsStore(db),
    gate: deps.gate,
    advisories: inUse,
    stopping: stopping.signal,
    logger,
  });
  const following = new Set<Promise<void>>();
  /** Nothing is kept waiting for what follows from it. */
  const tookPackages = (
    sessionId: string,
    versions: Parameters<typeof findings.tookPackages>[1],
  ) => {
    const done = findings
      .tookPackages(sessionId, versions)
      .catch((error) =>
        logger.warn("Packages a session took not looked into", {
          session_id: sessionId,
          error,
        }),
      )
      .finally(() => following.delete(done));
    following.add(done);
  };
  const preparations = createPostgresEnvironmentRunStore(db);
  const looking = startPolling(
    LOOK_MS,
    () => findings.pass(),
    (error) => logger.warn("Package findings pass failed", { error }),
  );
  // Apart from the rest, which GitHub not answering here must not hold up.
  const alerts = startPolling(
    LOOK_MS,
    () => findings.readDependabotAlerts(),
    (error) => logger.warn("Dependabot alerts pass failed", { error }),
  );
  return {
    /** The authorizer's listener with the proxy's package reports in front. */
    route: (
      listener: { token: ProxyToken },
      rest: (request: Request) => Promise<Response>,
    ) =>
      routePackageSecurity(
        {
          async recordHold(report) {
            const recorded = await recordPackageHold(db, report);
            return recorded.outcome === "invalid_token" &&
              (await preparations.held(report.tokenHash, {
                name: report.package,
                version: report.version,
                reason:
                  "advisoryId" in report ? "known_malware" : "release_too_new",
              }))
              ? { outcome: "preparation" }
              : recorded;
          },
          async recordInstalls(report) {
            const versions = report.packages.map(
              ({ package: name, ...taken }) => ({ ...taken, name }),
            );
            const recorded = await recordPackageInstalls(db, report);
            if (recorded.outcome === "recorded") {
              tookPackages(recorded.sessionId, versions);
            } else if (await preparations.took(report.tokenHash, versions)) {
              return { outcome: "recorded" };
            }
            return recorded;
          },
          advisories: (held) => readPackageAdvisoryList(db, held),
          toolVersions: (held) => toolVersions.read(db, held),
          defaultBranchVersions: (hash) =>
            defaultBranchVersionsOfToken(deps, hash),
          async allowances(hash) {
            const run = await preparations.run(hash);
            return run === null
              ? allowancesOfPackagesToken(db, hash)
              : allowancesOfWorkspace(db, run.workspaceId);
          },
          blocked: deps.blocked,
          logger,
          ...listener,
        },
        rest,
      ),
    loops: [
      { name: "package-advisories", close: () => advisories.stop() },
      { name: "tool-versions", close: () => tools.stop() },
      {
        name: "dependabot-alerts",
        close: () => {
          stopping.abort();
          return alerts.stop();
        },
      },
      {
        name: "package-findings",
        close: async () => {
          stopping.abort();
          await looking.stop();
          await Promise.all(following);
        },
      },
    ],
    /** What a session that starts from a preparation is judged by. */
    judging: {
      advisories: inUse,
      allowances: (workspaceId: string) =>
        allowancesOfWorkspace(db, workspaceId),
      minReleaseAgeDays: deps.minReleaseAgeDays,
      tookPackages,
    },
    /** The package security screen's own routes. */
    screenRoutes: (
      router: ApiRouter,
      authorization: AuthorizationPolicy,
      sessions: Pick<SessionService, "createSession">,
    ) =>
      registerPackageSecurityRoutes(
        router,
        createPackageSecurityService({
          authorization,
          store: createPostgresPackageSecurityStore(db),
          agentsUsing: createPostgresCatalogRepositoryStore(db).agentsUsing,
          startSession: sessions.createSession,
          dependabotReadsAsked: () => alerts.wake(),
        }),
      ),
  };
}
