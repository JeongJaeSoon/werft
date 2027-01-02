import {
  createPostgresCatalogRepositoryStore,
  createPostgresEgressForwardRead,
  type Database,
} from "@werft-ai/db";
import {
  createPostgresEnvironmentPlanStore,
  createPostgresEnvironmentRunStore,
  createPostgresEnvironmentScreenStore,
  createPostgresSessionEnvironmentStore,
} from "@werft-ai/db/environments";
import { fetchedFiles } from "@werft-ai/db/package-security";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type AuthorizationPolicy,
  createEgressWho,
  createEnvironmentScreen,
  createEnvironmentUpkeep,
  createSessionEnvironments,
  ENVIRONMENT_OBJECTS,
  egressClientAddressOf,
  environmentGrants,
  type GitHubLockfileReadGate,
  type GitHubPush,
  hashToken,
  type SessionService,
  startPolling,
  type WorkerGateway,
} from "@werft-ai/platform";
import { createUnheldObjects } from "@werft-ai/storage";
import { unpackFetchedFiles } from "@werft-ai/system/fetched-files";
import type { ApiRouter } from "../api/app.ts";
import {
  type CheckpointStorageConfig,
  checkpointS3Client,
} from "../api/checkpoints.ts";
import type { EnvironmentComparison } from "../api/egress/environment-witnesses.ts";
import { registerRepositoryEnvironmentRoutes } from "../api/routes/github/repository-environments.ts";
import { listInUse } from "./package-security.ts";

type Comparing = Parameters<EnvironmentComparison["comparison"]>[0];

/** How often a replica looks for a branch to read and a file to delete. */
const LOOK_MS = 60_000;

/** Reads what repositories are prepared with, and deletes what has no use. */
export function startEnvironmentUpkeep(deps: {
  db: Database;
  logger: StructuredLogger;
  gate: GitHubLockfileReadGate;
  storage: CheckpointStorageConfig | "disabled";
}) {
  const { db, logger, gate, storage } = deps;
  const filesInUse = listInUse(db, fetchedFiles, unpackFetchedFiles);
  // With nowhere to keep what is made, nothing is prepared.
  if (storage === "disabled") return { pushed: async () => 0, loops: [] };
  const plans = createPostgresEnvironmentPlanStore(db);
  const upkeep = createEnvironmentUpkeep({
    plans,
    open: (of) => gate.lockfileRead(of),
    files: createUnheldObjects({
      bucket: storage.bucket,
      client: checkpointS3Client(storage),
      prefix: ENVIRONMENT_OBJECTS,
      versioned: storage.protection === "locked",
    }),
    fetchedFiles: async () => (await filesInUse())?.list ?? null,
    logger,
  });
  const reading = startPolling(
    LOOK_MS,
    (stopped) => upkeep.readPlans(stopped),
    (error) => logger.warn("Environment plans not read", { error }),
  );
  // Apart, so GitHub not answering keeps no file past its use.
  const cleaning = startPolling(
    LOOK_MS,
    () => upkeep.clean(),
    (error) => logger.warn("Environment files not cleaned", { error }),
  );
  const asking = startPolling(
    LOOK_MS,
    () => upkeep.askListed(),
    (error) => logger.warn("Environments not asked for again", { error }),
  );
  return {
    async pushed(push: Pick<GitHubPush, "ref" | "repositoryId">) {
      const woken = await plans.pushed(push);
      if (woken > 0) reading.wake();
      return woken;
    },
    loops: [
      { name: "environment-plans", close: () => reading.stop() },
      { name: "environment-files", close: () => cleaning.stop() },
      { name: "environment-again", close: () => asking.stop() },
    ],
  };
}

/** What sessions start from, and what a preparation's own worker may do. */
export function wireEnvironments(
  db: Database,
  judging: Omit<Parameters<typeof createSessionEnvironments>[0], "store">,
) {
  const sessions = createSessionEnvironments({
    ...judging,
    store: createPostgresSessionEnvironmentStore(db),
  });
  const runs = createPostgresEnvironmentRunStore(db);
  const who = createEgressWho(createPostgresEgressForwardRead(db));
  /** The session whose own worker asks, through a proxy that saw where from. */
  async function asking({ id, token, client }: Comparing) {
    const from = egressClientAddressOf(client);
    const { identity } =
      from === null
        ? { identity: null }
        : await who({ tokenHash: hashToken(token), client: from });
    return (
      identity && {
        environmentId: id,
        sessionId: identity.session_id,
        attemptId: identity.attempt_id,
      }
    );
  }
  const comparisons: EnvironmentComparison = {
    async comparison(of) {
      const asked = await asking(of);
      return asked && sessions.comparison(asked);
    },
    async differs(of) {
      const asked = await asking(of);
      return asked !== null && sessions.differs(asked);
    },
  };
  return {
    runs,
    comparisons,
    start: sessions.start,
    /** The repository's page and the lists' marks. */
    screenRoutes: (
      router: ApiRouter,
      of: {
        authorization: AuthorizationPolicy;
        gate: GitHubLockfileReadGate;
        sessions: Pick<SessionService, "createSession">;
      },
    ) =>
      registerRepositoryEnvironmentRoutes(
        router,
        createEnvironmentScreen({
          authorization: of.authorization,
          store: createPostgresEnvironmentScreenStore(db),
          repositories: createPostgresCatalogRepositoryStore(db),
          open: of.gate.lockfileRead,
          startSession: of.sessions.createSession,
          minReleaseAgeDays: judging.minReleaseAgeDays,
        }),
      ),
    grants: (
      gateway: WorkerGateway,
      of: Omit<
        Parameters<typeof environmentGrants>[1],
        "mayRead" | "minReleaseAgeDays" | "runs"
      >,
    ) =>
      environmentGrants(gateway, {
        ...of,
        runs,
        mayRead: sessions.mayRead,
        minReleaseAgeDays: judging.minReleaseAgeDays,
      }),
  };
}
