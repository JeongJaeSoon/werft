import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import * as schema from "@werft-ai/db";
import {
  createPostgresSessionUnitOfWork,
  createPostgresWorkerUnitOfWork,
  egressAccesses,
  sessions,
  turns,
  workerCredentials,
} from "@werft-ai/db";
import { fixtureEgressEntry } from "@werft-ai/db/testing/egress-entry";
import { launchSession } from "@werft-ai/db/testing/launches";
import { TEST_MODEL } from "@werft-ai/db/testing/spec-pins";
import { createWorkerGateway, hashToken } from "@werft-ai/platform";
import { acceptAllCheckpoints } from "@werft-ai/platform/testing/checkpoints";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { testCatalog } from "../../testing/catalog.ts";
import { recordingLogger } from "../../testing/listener-refusal.ts";
import { releaseIn, TEST_OWNER } from "../../testing/releases.ts";
import { routeEgressReports } from "./egress-forward.ts";

// The authorizer's listener as the control host puts it together, asked a
// /forward question: what its assembly writes on the access log is read back
// from the table, so a lost or mislabelled recordAccess is a red test.

const BEARER = randomBytes(24).toString("hex");
const WORKER_TOKEN = randomBytes(24).toString("hex");

let client: PGlite;
let db: schema.Database;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as schema.Database;
});

afterEach(async () => {
  await client.close();
});

/** A running attempt of TEST_OWNER's workspace whose workspace allows api.example.com:443. */
async function forwarding() {
  const gateway = createWorkerGateway({
    work: createPostgresWorkerUnitOfWork(db),
    catalog: testCatalog({
      provider: {
        kind: "litellm",
        endpoint: "https://litellm.invalid",
        auth: {
          kind: "api_key",
          value: "catalog-provider-key",
          ref: { stored: "connection:test-connection" },
        },
      },
      repositories: {
        "sample-app": {
          url: "https://example.invalid/app.git",
          branch: "main",
          auth: { kind: "github_app", registered: true } as const,
        },
      },
    }),
    checkpoints: acceptAllCheckpoints,
    options: {
      sessionBudget: { costUsd: 1_000, tokens: null },
      leaseTtlMs: 60_000,
      sleep: async () => {},
    },
  });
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
    message: "hello worker",
  });
  if (accepted.outcome !== "accepted") throw new Error(accepted.outcome);
  const sessionId = accepted.response.session_id;
  const launch = await launchSession(db, { sessionId });
  const claimed = await gateway.bootstrapClaim(
    { kind: "bootstrap" },
    {
      capabilities: { egress_start_bind: true },
      execution_id: launch.executionId,
      execution_generation: launch.generation,
      credential: { kind: "launch_nonce", nonce: launch.nonce },
    },
  );
  await gateway.nextInput(
    {
      kind: "session",
      attemptId: claimed.attempt_id,
      sessionId,
      leaseEpoch: claimed.lease_epoch,
      executionGeneration: claimed.execution_generation,
      authRevision: claimed.auth_revision,
    },
    {
      session_id: sessionId,
      turn_id: null,
      attempt_id: claimed.attempt_id,
      lease_epoch: claimed.lease_epoch,
      execution_generation: claimed.execution_generation,
      auth_revision: claimed.auth_revision,
    },
  );
  await db
    .update(sessions)
    .set({ workspaceId: TEST_OWNER })
    .where(eq(sessions.id, sessionId));
  await fixtureEgressEntry(db, {
    workspaceId: TEST_OWNER,
    host: "api.example.com",
  });
  // The proxy reads the token in clear; only its hash is stored, held to the
  // address its worker bound.
  await db
    .update(workerCredentials)
    .set({ tokenHash: hashToken(WORKER_TOKEN), binding: "10.0.3.2" })
    .where(
      and(
        eq(workerCredentials.attemptId, claimed.attempt_id),
        eq(workerCredentials.purpose, "egress_report"),
      ),
    );
  return { sessionId };
}

const listener = () =>
  routeEgressReports(
    {
      db,
      logger: recordingLogger().logger,
      token: BEARER,
      installationHosts: async () => [],
      objectStoreUrl: null,
    },
    async () => new Response("rest", { status: 418 }),
  );

const ask = (host: string) =>
  new Request("http://authorizer.internal/forward", {
    method: "POST",
    headers: {
      authorization: `Bearer ${BEARER}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      token: WORKER_TOKEN,
      host,
      port: 443,
      client: "10.0.3.2",
    }),
  });

describe("the authorizer's listener on a /forward question (PGlite)", () => {
  test("an allowed address is answered allow and goes on the access log as the forward route with no route ref, once for the open turn", async () => {
    const { sessionId } = await forwarding();
    const forward = listener();

    for (let asked = 0; asked < 2; asked += 1) {
      const response = await forward(ask("api.example.com"));
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ decision: "allow" });
    }

    const [turn] = await db
      .select({ id: turns.id })
      .from(turns)
      .where(eq(turns.sessionId, sessionId));
    expect(
      await db
        .select({
          turnId: egressAccesses.turnId,
          route: egressAccesses.route,
          routeRef: egressAccesses.routeRef,
          host: egressAccesses.host,
          port: egressAccesses.port,
        })
        .from(egressAccesses)
        .where(eq(egressAccesses.sessionId, sessionId)),
    ).toEqual([
      {
        turnId: turn?.id ?? -1,
        route: "forward",
        routeRef: null,
        host: "api.example.com",
        port: 443,
      },
    ]);
  });

  test("a batch of counts is added to the rows of the token's attempt once, however often it is sent", async () => {
    const { sessionId } = await forwarding();
    const forward = listener();
    const tally = (over: Record<string, unknown>) => ({
      token_hash: Buffer.from(hashToken(WORKER_TOKEN)).toString("hex"),
      route: "forward",
      route_ref: null,
      host: "api.example.com",
      port: 443,
      network: "public",
      connections: 2,
      bytes_sent: 10,
      bytes_received: 200,
      ...over,
    });
    const instanceId = crypto.randomUUID();
    const send = async (sequence: number) => {
      const response = await forward(
        new Request("http://authorizer.internal/egress-accesses", {
          method: "POST",
          headers: { authorization: `Bearer ${BEARER}` },
          body: JSON.stringify({
            instance_id: instanceId,
            sequence,
            tallies: [
              tally({}),
              // The session's own repository: no ref, the session names it.
              tally({
                route: "repository",
                host: "github.com",
                connections: 1,
              }),
            ],
          }),
        }),
      );
      expect(response.status).toBe(204);
    };
    const rows = () =>
      db
        .select({
          route: egressAccesses.route,
          routeRef: egressAccesses.routeRef,
          host: egressAccesses.host,
          connections: egressAccesses.connections,
          bytesSent: egressAccesses.bytesSent,
          bytesReceived: egressAccesses.bytesReceived,
        })
        .from(egressAccesses)
        .where(eq(egressAccesses.sessionId, sessionId))
        .orderBy(egressAccesses.route);

    // Two batches, the first sent twice: the repeat adds nothing.
    await send(1);
    await send(1);
    await send(2);
    expect(await rows()).toEqual([
      {
        route: "forward",
        routeRef: null,
        host: "api.example.com",
        connections: 4,
        bytesSent: 20,
        bytesReceived: 400,
      },
      {
        route: "repository",
        routeRef: "sample-app",
        host: "github.com",
        connections: 2,
        bytesSent: 20,
        bytesReceived: 400,
      },
    ]);
  });

  test("a database that cannot take a batch answers 503 and adds nothing", async () => {
    const { sessionId } = await forwarding();
    await client.exec("DROP TABLE egress_access_reporters");
    const response = await listener()(
      new Request("http://authorizer.internal/egress-accesses", {
        method: "POST",
        headers: { authorization: `Bearer ${BEARER}` },
        body: JSON.stringify({
          instance_id: crypto.randomUUID(),
          sequence: 1,
          tallies: [],
        }),
      }),
    );
    expect(response.status).toBe(503);
    expect(
      await db
        .select({ id: egressAccesses.id })
        .from(egressAccesses)
        .where(eq(egressAccesses.sessionId, sessionId)),
    ).toEqual([]);
  });

  test("[보안] as the listener is wired, an exact row opens a model connection's endpoint and not a repository's host", async () => {
    await forwarding();
    await db.insert(schema.providerConnections).values({
      id: "scene",
      definition: {
        endpoint: "https://llm.example.com",
        auth: { kind: "api_key", stored: "connection:scene" },
      },
      credentialSource: "stored",
      origin: "import",
    });
    await db.insert(schema.catalogRepositories).values({
      id: "other-app",
      owner: "acme",
      name: "other-app",
      url: "https://git.example.com/app.git",
      branch: "main",
      authKind: "none",
      source: "seed",
    });
    for (const host of ["llm.example.com", "git.example.com"]) {
      await fixtureEgressEntry(db, { workspaceId: TEST_OWNER, host });
    }
    const forward = listener();
    expect(await (await forward(ask("llm.example.com"))).json()).toMatchObject({
      decision: "allow",
    });
    expect(await (await forward(ask("git.example.com"))).json()).toEqual({
      decision: "deny",
      reason: "credential_route",
    });
  });

  test("an address with no entry is refused and leaves no row", async () => {
    const { sessionId } = await forwarding();
    const response = await listener()(ask("other.example.com"));
    expect(await response.json()).toMatchObject({ decision: "deny" });
    expect(
      await db
        .select({ id: egressAccesses.id })
        .from(egressAccesses)
        .where(eq(egressAccesses.sessionId, sessionId)),
    ).toEqual([]);
  });
});
