import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { podNameFor } from "@werft-ai/contracts/execution";
import { createPostgresSessionUnitOfWork } from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import { testWorkerGateway } from "@werft-ai/db/testing/gateway";
import { launchSession, type TestLaunch } from "@werft-ai/db/testing/launches";
import { TEST_MODEL } from "@werft-ai/db/testing/spec-pins";
import { MemoryLogSink, StructuredLogger } from "@werft-ai/observability";
import {
  hashWorkerToken,
  launchNonceFingerprint,
  type WorkerGateway,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { testCatalog } from "../testing/catalog.ts";
import {
  clusterSigner,
  mintServiceAccountToken,
  runtimePodClaims,
  TEST_CLUSTER_IDENTITY,
} from "../testing/kubernetes-tokens.ts";
import { releaseIn, TEST_OWNER } from "../testing/releases.ts";
import { createApiApp } from "./app.ts";
import { createKubernetesEnrollment } from "./kubernetes-enrollment.ts";
import { registerWorkerRoutes } from "./routes/workers/worker.ts";
import { workerPodEnrollment } from "./worker-pods.ts";

const INSTALLATION = "prod1";
const WORKERS = "werft-workers";
const ENVIRONMENT = {
  EXECUTION_INSTALLATION_ID: INSTALLATION,
  EXECUTION_K8S_WORKER_NAMESPACES: `${WORKERS} werft-docker`,
};

const cluster = clusterSigner();
let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let app: ReturnType<typeof createApiApp>;
let gateway: WorkerGateway;
let logs: MemoryLogSink;
let keysUnavailable: boolean;
/** Every token a test made, to look for in what was written. */
let minted: string[];

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  logs = new MemoryLogSink();
  keysUnavailable = false;
  minted = [];
  serve(ENVIRONMENT);
});

afterEach(async () => {
  const written = JSON.stringify(logs);
  expect(minted.filter((token) => written.includes(token))).toEqual([]);
  await client.close();
});

function serve(environment: NodeJS.ProcessEnv) {
  const pods = workerPodEnrollment({
    db,
    environment,
    logger: new StructuredLogger({ sinks: [logs] }),
    check: (namespaces) =>
      createKubernetesEnrollment({
        own: TEST_CLUSTER_IDENTITY,
        seat: { audience: "werft-worker", component: "worker", namespaces },
        readKeys: async () =>
          keysUnavailable ? { unavailable: "status 500" } : [cluster.jwk],
      }),
  });
  const catalog = testCatalog({
    repositories: {
      "sample-app": {
        url: "https://example.invalid/app.git",
        branch: "main",
        auth: { kind: "github_app", registered: true } as const,
      },
    },
  });
  gateway = testWorkerGateway(db, catalog, { pods });
  app = createApiApp({
    registerInternalRoutes: (router) => registerWorkerRoutes(router, gateway),
  });
}

async function launched(): Promise<TestLaunch> {
  const accepted = await createPostgresSessionUnitOfWork(db).acceptInputAtomic({
    limits: { storageLimitBytes: 1e15 },
    principal: { ownerId: TEST_OWNER },
    idempotencyKey: crypto.randomUUID(),
    payloadHash: "hash",
    agentReleaseId: await releaseIn(db),
    model: TEST_MODEL,
    repository: {
      id: "sample-app",
      url: "https://example.invalid/app.git",
      branch: "main",
    },
    message: "hello",
  });
  if (accepted.outcome !== "accepted") throw new Error(accepted.outcome);
  return launchSession(db, { sessionId: accepted.response.session_id });
}

const fingerprintOf = (launch: TestLaunch) =>
  launchNonceFingerprint(hashWorkerToken(launch.nonce));

type Made = {
  name?: string;
  namespace?: string;
  account?: string;
  claims?: Record<string, unknown>;
  by?: ReturnType<typeof clusterSigner>;
};

/** The token the kubelet gives the Pod of `launch`, with `made` instead of what it says. */
function podToken(launch: TestLaunch, made: Made = {}): string {
  const pod = {
    name: made.name ?? podNameFor(launch, INSTALLATION),
    uid: crypto.randomUUID(),
  };
  const token = mintServiceAccountToken(
    made.by ?? cluster,
    runtimePodClaims(new Date(), pod, {
      aud: ["werft-worker"],
      "kubernetes.io": {
        namespace: made.namespace ?? WORKERS,
        pod,
        serviceaccount: {
          name: made.account ?? "werft-worker",
          uid: crypto.randomUUID(),
        },
      },
      ...made.claims,
    }),
  );
  minted.push(token);
  return token;
}

const post = (path: string, bearer: string, body: unknown) =>
  app.request(`/internal/worker${path}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${bearer}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });

const claimAs = (
  launch: TestLaunch,
  bearer: string,
  fingerprint = fingerprintOf(launch),
) =>
  post("/bootstrap-claim", bearer, {
    execution_id: launch.executionId,
    execution_generation: launch.generation,
    credential: { kind: "workload_identity", launch: fingerprint },
  });

/** Refused as an unknown credential is, and the reason is in the log alone. */
async function expectRefused(response: Response, reason: string) {
  const text = await response.text();
  expect(response.status).toBe(401);
  expect(JSON.parse(text)).toMatchObject({ error: { code: "UNAUTHORIZED" } });
  expect(minted.filter((token) => text.includes(token))).toEqual([]);
  const told = JSON.stringify(logs);
  expect(told).toContain("worker.enrollment.refused");
  expect(told).toContain(`"reason":"${reason}"`);
}

describe("a worker that registers as its own Pod", () => {
  test("is given the session its launch was made for", async () => {
    const launch = await launched();
    const response = await claimAs(launch, podToken(launch));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      execution_generation: launch.generation,
    });
  });

  test("may run in any of the installation's worker namespaces", async () => {
    const launch = await launched();
    const token = podToken(launch, { namespace: "werft-docker" });
    expect((await claimAs(launch, token)).status).toBe(200);
  });

  test("leaves a worker that holds its launch's nonce to register with that", async () => {
    const launch = await launched();
    const response = await post("/bootstrap-claim", launch.nonce, {
      execution_id: launch.executionId,
      execution_generation: launch.generation,
      credential: { kind: "launch_nonce", nonce: launch.nonce },
    });
    expect(response.status).toBe(200);
  });

  const mismatches: Array<[string, string, Made]> = [
    [
      "another signer",
      "signature",
      { by: { ...clusterSigner(), kid: cluster.kid } },
    ],
    ["another issuer", "issuer", { claims: { iss: "https://other.test" } }],
    ["another audience", "audience", { claims: { aud: ["werft"] } }],
    [
      "the worker's audience and one more",
      "audience",
      { claims: { aud: ["werft-worker", "werft"] } },
    ],
    ["another account", "account", { account: "werft-api" }],
    ["another namespace", "account", { namespace: "werft" }],
    ["another Pod's name", "pod", { name: "ap-worker-prod1-other-g1" }],
    ["a time that has passed", "expired", { claims: { exp: 1 } }],
  ];
  for (const [what, reason, made] of mismatches) {
    test(`is refused with a token of ${what}`, async () => {
      const launch = await launched();
      await expectRefused(
        await claimAs(launch, podToken(launch, made)),
        reason,
      );
      // The launch is still its own Pod's.
      expect((await claimAs(launch, podToken(launch))).status).toBe(200);
    });
  }

  test("is refused with a fingerprint that is not its launch's", async () => {
    const launch = await launched();
    const other = "0".repeat(64);
    await expectRefused(
      await claimAs(launch, podToken(launch), other),
      "launch",
    );
  });

  test("is refused another session's launch, whichever it names", async () => {
    const [mine, theirs] = [await launched(), await launched()];
    const token = podToken(mine);
    await expectRefused(await claimAs(theirs, token), "pod");
    await expectRefused(
      await claimAs(mine, token, fingerprintOf(theirs)),
      "launch",
    );
    expect((await claimAs(theirs, podToken(theirs))).status).toBe(200);
  });

  test("is refused once its launch is registered and at work", async () => {
    const launch = await launched();
    const claimed = (await (
      await claimAs(launch, podToken(launch))
    ).json()) as Record<string, unknown>;
    const at = {
      session_id: claimed.session_id,
      turn_id: null,
      attempt_id: claimed.attempt_id,
      lease_epoch: claimed.lease_epoch,
      execution_generation: claimed.execution_generation,
      auth_revision: claimed.auth_revision,
    };
    const beat = await post("/heartbeat", String(claimed.session_credential), {
      ...at,
      attempt_state: "running",
    });
    expect(beat.status).toBe(200);
    expect((await claimAs(launch, podToken(launch))).status).toBe(401);
  });

  test("is asked again, not refused, while the cluster's keys cannot be read", async () => {
    const launch = await launched();
    keysUnavailable = true;
    const response = await claimAs(launch, podToken(launch));
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      error: { code: "BACKEND_UNAVAILABLE", retryable: true },
    });
    keysUnavailable = false;
    expect((await claimAs(launch, podToken(launch))).status).toBe(200);
  });

  test("opens no other call with its token", async () => {
    const launch = await launched();
    const token = podToken(launch);
    for (const path of ["/next-input", "/heartbeat", "/release"]) {
      expect((await post(path, token, {})).status).toBe(401);
    }
  });

  test("cannot hand in a nonce with its token, nor a fingerprint with a nonce", async () => {
    const launch = await launched();
    const nonce = await post("/bootstrap-claim", podToken(launch), {
      execution_id: launch.executionId,
      execution_generation: launch.generation,
      credential: { kind: "launch_nonce", nonce: launch.nonce },
    });
    expect(nonce.status).toBe(403);
    expect((await claimAs(launch, launch.nonce)).status).toBe(403);
  });
});

test("an API that was not told where its workers run takes no Pod's token", async () => {
  serve({ EXECUTION_INSTALLATION_ID: INSTALLATION });
  const launch = await launched();
  expect((await claimAs(launch, podToken(launch))).status).toBe(401);
});
