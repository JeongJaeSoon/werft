import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import * as schema from "@werft-ai/db";
import {
  createPostgresSessionUnitOfWork,
  createPostgresWorkerUnitOfWork,
} from "@werft-ai/db";
import { migrate } from "@werft-ai/db/migrate";
import * as tables from "@werft-ai/db/schema";
import { fixtureEgressEntry } from "@werft-ai/db/testing/egress-entry";
import {
  confirmExecutionGone,
  launchSession,
} from "@werft-ai/db/testing/launches";
import { TEST_MODEL } from "@werft-ai/db/testing/spec-pins";
import { createLogger } from "@werft-ai/observability";
import { createWorkerGateway, SecretKey } from "@werft-ai/platform";
import { acceptAllCheckpoints } from "@werft-ai/platform/testing/checkpoints";
import { openTools } from "@werft-ai/platform/testing/session-tools";
import { createObjectRouteSigner } from "@werft-ai/storage";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createEgressAuthorizer } from "../apps/control-host/src/api/egress/egress-authorizer.ts";
import { routeEgressReports } from "../apps/control-host/src/api/egress/egress-forward.ts";
import { hostPortOf } from "../apps/control-host/src/api/oidc/provider-http.ts";
import { testCatalog } from "../apps/control-host/src/testing/catalog.ts";
import {
  releaseIn,
  TEST_OWNER,
} from "../apps/control-host/src/testing/releases.ts";
import { DEFAULT_AGENT_BUDGETS_SQL } from "../packages/testkit/src/agent-budgets.ts";

/**
 * The control plane side of the object store route, real from the
 * database up: a session in PGlite, the real gateway claiming it, and the
 * real authorizer listening with the real signer. Shared by the in-process
 * suite (`object-store-route.test.ts`) and the Docker egress suite, which
 * runs this file in a container on the proxy's outer network.
 *
 * Each `openSession()` accepts a new session. Its `claim()` starts the
 * session's next execution generation: the first call claims generation 1;
 * each later one sees the previous execution gone, as the scheduler would,
 * and claims the next. It returns the new attempt's object store token.
 */

// The installation's own hosts as the authorizer tells them: told, so a
// private destination is judged, and no upstream of either suite.
const OWN_HOSTS = ["192.0.2.1"];

type ObjectRouteSession = {
  sessionId: string;
  claim(): Promise<string>;
  /** The last claim's egress trace ID. */
  egressTraceId(): string;
  /**
   * An internal address TEST_OWNER's workspace allows, for every agent, with
   * this session put in that workspace: one accepted without an actor has
   * none, and so no allowed addresses.
   */
  allowDestination(host: string, port: number): Promise<void>;
};

export type ObjectRouteFixture = {
  authorizerUrl: string;
  authorizerToken: string;
  openSession(): Promise<ObjectRouteSession>;
  /** The database goes away under a running authorizer, as in an outage. */
  stopDatabase(): Promise<void>;
  stop(): Promise<void>;
};

export async function startObjectRouteFixture(options: {
  objectStore: {
    accessKeyId: string;
    bucket: string;
    endpoint: string;
    region: string;
    secretAccessKey: string;
  };
  /**
   * The store's host as the API judged it, which marks its grants; absent,
   * they go unmarked and only a proxy given a list of its own reaches it.
   */
  objectStoreNetwork?: "public" | "private";
  hostname?: string;
  port?: number;
}): Promise<ObjectRouteFixture> {
  const client = new PGlite();
  const db = drizzle(client, { schema: tables });
  await migrate(db, {
    migrationsFolder: join(import.meta.dir, "..", "packages/db/migrations"),
  });
  await client.exec(DEFAULT_AGENT_BUDGETS_SQL);
  const gateway = createWorkerGateway({
    work: createPostgresWorkerUnitOfWork(db),
    catalog: testCatalog({
      provider: {
        kind: "anthropic",
        endpoint: "http://provider.invalid",
        auth: {
          kind: "api_key",
          value: "catalog-provider-value",
          ref: { stored: "connection:conn-1" },
        },
      },
      models: ["claude-sonnet-5", "claude-sonnet-4-5"],
      repositories: {
        app: {
          url: "http://git.invalid/app.git",
          branch: "main",
          auth: { kind: "github_app", registered: true } as const,
        },
      },
    }),
    checkpoints: acceptAllCheckpoints,
    options: {
      sessionBudget: { costUsd: 1_000, tokens: null },
      leaseTtlMs: 60_000,
    },
  });
  const authorizerToken = `object-route-fixture-${crypto.randomUUID()}`;
  const authorizer = Bun.serve({
    hostname: options.hostname ?? "127.0.0.1",
    port: options.port ?? 0,
    fetch: routeEgressReports(
      {
        db: db as unknown as schema.Database,
        logger: createLogger({ sinks: [] }),
        token: authorizerToken,
        installationHosts: async () => OWN_HOSTS,
        objectStoreUrl: null,
        tools: openTools,
        github: { sessionGrant: async () => null },
        secretKey: SecretKey.fromHex(randomBytes(32).toString("hex"), "test"),
      },
      createEgressAuthorizer({
        gateway,
        privateDeny: async () => OWN_HOSTS,
        ...(options.objectStoreNetwork === undefined
          ? {}
          : {
              objectStoreAt: {
                hostPort: hostPortOf(new URL(options.objectStore.endpoint)),
                network: () => options.objectStoreNetwork ?? null,
                deny: async () => OWN_HOSTS,
              },
            }),
        logger: createLogger({ sinks: [] }),
        objectStore: createObjectRouteSigner({
          bucket: options.objectStore.bucket,
          credentials: {
            accessKeyId: options.objectStore.accessKeyId,
            secretAccessKey: options.objectStore.secretAccessKey,
          },
          endpoint: options.objectStore.endpoint,
          region: options.objectStore.region,
        }),
        token: authorizerToken,
      }),
    ),
  });

  const sessions = createPostgresSessionUnitOfWork(db);
  async function openSession(): Promise<ObjectRouteSession> {
    const accepted = await sessions.acceptInputAtomic({
      limits: { storageLimitBytes: 1e15 },
      principal: { ownerId: TEST_OWNER },
      idempotencyKey: crypto.randomUUID(),
      payloadHash: crypto.randomUUID(),
      agentReleaseId: await releaseIn(db),
      model: TEST_MODEL,
      repository: {
        id: "app",
        url: "http://git.invalid/app.git",
        branch: "main",
      },
      message: "hello",
    });
    if (accepted.outcome !== "accepted") throw new Error(accepted.outcome);
    const sessionId = accepted.response.session_id;
    let execution: string | null = null;
    let report = "";
    return {
      sessionId,
      egressTraceId: () => report,
      async allowDestination(host, port) {
        await db
          .update(schema.sessions)
          .set({ workspaceId: TEST_OWNER })
          .where(eq(schema.sessions.id, sessionId));
        await fixtureEgressEntry(db, {
          workspaceId: TEST_OWNER,
          host,
          port,
          network: "private",
        });
      },
      async claim() {
        if (execution !== null) {
          await confirmExecutionGone(db, execution);
          // A worker gone before asking for input is a failed startup whose
          // backoff holds the next launch back; here it has
          // elapsed, as the gateway's own tests let it.
          await db
            .update(schema.sessions)
            .set({
              restoreRetryAt: sql`clock_timestamp() - interval '1 second'`,
            })
            .where(eq(schema.sessions.id, sessionId));
        }
        const launch = await launchSession(db, { sessionId });
        execution = launch.executionId;
        const claim = await gateway.bootstrapClaim(
          { kind: "bootstrap" },
          {
            capabilities: { egress_start_bind: true },
            execution_id: launch.executionId,
            execution_generation: launch.generation,
            credential: { kind: "launch_nonce", nonce: launch.nonce },
          },
        );
        if (claim.session_id !== sessionId) {
          throw new Error(`claimed ${claim.session_id}, not ${sessionId}`);
        }
        report = claim.egress_report?.token ?? "";
        return claim.object_store.access.token;
      },
    };
  }

  return {
    authorizerUrl: `http://${authorizer.hostname}:${authorizer.port}`,
    authorizerToken,
    openSession,
    stopDatabase: () => client.close(),
    async stop() {
      authorizer.stop(true);
      if (!client.closed) await client.close();
    },
  };
}
