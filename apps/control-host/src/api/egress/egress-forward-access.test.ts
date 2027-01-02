import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { scopesForRole } from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  agents,
  createPostgresApiConnectionStore,
  createPostgresEgressAccessRead,
  createPostgresSessionToolsStore,
  createPostgresSessionUnitOfWork,
  createPostgresWorkerUnitOfWork,
  egressAccesses,
  egressDenials,
  egressRequests,
  memberships,
  sessions,
  surfaceBindings,
  turns,
  users,
  workerCredentials,
  workspaces,
} from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { fixtureEgressEntry } from "@werft-ai/db/testing/egress-entry";
import { launchSession } from "@werft-ai/db/testing/launches";
import { fixtureSessionThread } from "@werft-ai/db/testing/session-thread";
import { TEST_MODEL } from "@werft-ai/db/testing/spec-pins";
import {
  apiConnectionStandIn,
  apiConnectionStandInKey,
  callerFor,
  createSessionToolsGate,
  createWorkerGateway,
  type GitHubGate,
  githubStandIn,
  hashToken,
  PUBLIC_PACKAGE_HOSTS,
  SecretKey,
  type SessionPlaceObserver,
} from "@werft-ai/platform";
import { acceptAllCheckpoints } from "@werft-ai/platform/testing/checkpoints";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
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
  db = drizzle(client, { schema: tables }) as unknown as schema.Database;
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

const listener = (
  logger = recordingLogger().logger,
  secretKey = SecretKey.fromHex(randomBytes(32).toString("hex"), "test"),
  observePlace: SessionPlaceObserver = { observe: async () => undefined },
  github: Pick<GitHubGate, "sessionGrant"> = {},
) =>
  routeEgressReports(
    {
      db,
      logger,
      tools: createSessionToolsGate({
        placeOf: createPostgresSessionToolsStore(db).placeOf,
        observePlace,
      }),
      github,
      secretKey,
      token: BEARER,
      installationHosts: async () => [],
      objectStoreUrl: null,
    },
    async () => new Response("rest", { status: 418 }),
  );

const ask = (host: string, features?: string[], port = 443) =>
  new Request("http://authorizer.internal/forward", {
    method: "POST",
    headers: {
      authorization: `Bearer ${BEARER}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      token: WORKER_TOKEN,
      host,
      port,
      client: "10.0.3.2",
      features,
    }),
  });

test("a preparation's trace id is its worker's address's alone, and opens nothing there", async () => {
  const trace = randomBytes(24).toString("hex");
  // The workspace allows api.example.com to its sessions.
  await forwarding();
  await db.transaction(async (tx) => {
    // Its repository is not under test.
    await tx.execute(sql`SET LOCAL session_replication_role = replica`);
    await tx.insert(tables.environmentBuilds).values({
      id: crypto.randomUUID(),
      workspaceId: TEST_OWNER,
      repositoryId: "web",
      operationId: crypto.randomUUID(),
      commitSha: "c1",
      plan: { commands: [], env: {}, tools: [], hash: "h" },
      baseHash: "base",
      image: "worker",
      traceHash: Buffer.from(hashToken(trace)),
    });
  });
  const serve = listener();
  const asked = async (client: string, over: object = { start: true }) =>
    (await serve(post("/forward", { token: trace, client, ...over }))).json();
  expect(await asked("10.0.3.9")).toMatchObject({ bound: true });
  expect(await asked("10.0.3.8")).toMatchObject({
    bound: false,
    elsewhere: true,
  });
  expect(await asked("10.0.3.9")).toMatchObject({ bound: true });
  const question = { host: "api.example.com", port: 443 };
  expect(await asked("10.0.3.9", question)).toMatchObject({
    decision: "deny",
  });
});

/** A workspace connection to keys.example.com with its key. */
async function connected(sessionId: string, secretKey: SecretKey) {
  const userId = crypto.randomUUID();
  await db.insert(users).values({
    id: userId,
    email: `${userId}@example.invalid`,
    passwordHash: "argon2id$placeholder",
    displayName: "admin",
  });
  await db
    .insert(memberships)
    .values({ workspaceId: TEST_OWNER, userId, role: "owner" });
  const admin = callerFor(
    {
      kind: "user",
      id: userId,
      workspace_id: TEST_OWNER,
      role: "owner",
      scopes: [...scopesForRole("owner")],
    },
    { kind: "web" },
    crypto.randomUUID(),
  );
  const store = createPostgresApiConnectionStore(db, secretKey);
  const made = await store.create(
    admin,
    null,
    {
      name: "demo",
      hosts: [{ host: "keys.example.com" }],
      fields: [{ field_no: 1, env_name: "DEMO_TOKEN", placement: "bearer" }],
    },
    { methods: null, pathPatterns: [], followsAllowed: false },
  );
  if (!("saved" in made)) throw new Error(made.refused);
  // Ends in no hex digit, so a search for its last four cannot hit an id.
  const value = `not-a-real-key-${crypto.randomUUID()}-zqxj`;
  await store.putKey(admin, null, made.saved.id, {
    fields: [{ field_no: 1, value }],
  });
  const standIn = apiConnectionStandIn(
    await apiConnectionStandInKey(secretKey),
    { sessionId, connectionId: made.saved.id, fieldNo: 1 },
    { fakePrefix: "", fakeLength: null },
  );
  return { value, standIn, userId };
}

const post = (path: string, body: unknown) =>
  new Request(`http://authorizer.internal${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${BEARER}` },
    body: JSON.stringify(body),
  });

describe("an API connection's requests on the authorizer's listener (PGlite)", () => {
  test("its address opens to a proxy that asks about each request, and a stand-in is answered with the key once the row is written", async () => {
    const secretKey = SecretKey.fromHex(
      randomBytes(32).toString("hex"),
      "test",
    );
    const { sessionId } = await forwarding();
    const { value, standIn, userId } = await connected(sessionId, secretKey);
    const { logger, records } = recordingLogger();
    const serve = listener(logger, secretKey);
    const question = {
      token: WORKER_TOKEN,
      host: "keys.example.com",
      port: 443,
      client: "10.0.3.2",
    };

    const without = await serve(
      post("/forward", { ...question, features: ["entry-rules"] }),
    );
    expect(await without.json()).toMatchObject({ decision: "deny" });
    const opened = await serve(
      post("/forward", {
        ...question,
        features: ["entry-rules", "api-connections"],
      }),
    );
    expect(await opened.json()).toMatchObject({
      decision: "allow",
      network: "public",
      connection: { headers: ["authorization"] },
    });

    const request = {
      ...question,
      methods: ["POST"],
      path: "/v1/things",
      raw_path: "/v1/things",
      recorded_path: "/v1/things?q=***",
      headers: { authorization: `Bearer ${standIn}` },
    };
    const answered = await serve(post("/connection-request", request));
    const allowed = (await answered.json()) as { request_id: string };
    expect<object>(allowed).toEqual({
      decision: "allow",
      headers: { authorization: `Bearer ${value}` },
      request_id: expect.any(String),
    });
    const rows = await db
      .select()
      .from(egressRequests)
      .where(eq(egressRequests.sessionId, sessionId));
    expect(rows).toMatchObject([{ id: allowed.request_id, endedAt: null }]);

    const end = {
      request_id: allowed.request_id,
      status: 200,
      bytes_sent: 120,
      bytes_received: 45,
      end_reason: "done",
      age_ms: 60_000,
    };
    const ends = (one: object) => post("/egress-request-ends", { ends: [one] });
    expect((await serve(ends({ ...end, end_reason: "gone" }))).status).toBe(
      400,
    );
    expect((await serve(ends(end))).status).toBe(204);
    // Told again, or otherwise, a filled row keeps what it has.
    await serve(ends({ ...end, status: 500, end_reason: "client_closed" }));
    const [ended] = await db
      .select()
      .from(egressRequests)
      .where(eq(egressRequests.id, allowed.request_id));
    expect(ended).toMatchObject({
      status: 200,
      bytesSent: 120,
      bytesReceived: 45,
      endReason: "done",
    });
    const since = Date.now() - (ended?.endedAt?.getTime() ?? 0);
    expect(since).toBeGreaterThanOrEqual(59_000);
    expect(since).toBeLessThan(120_000);
    expect(rows).toMatchObject([
      {
        keySubject: "workspace",
        keyVersion: 1,
        method: "POST",
        path: "/v1/things?q=***",
        pathTruncated: false,
        host: "keys.example.com",
      },
    ]);
    expect(rows[0]?.turnId).not.toBeNull();
    const kept = JSON.stringify([rows, records]);
    expect(kept).not.toContain(value);
    expect(kept).not.toContain(standIn);

    const long = `/${"é".repeat(1_500)}`;
    await serve(
      post("/connection-request", { ...request, recorded_path: long }),
    );
    const [cut] = await db
      .select()
      .from(egressRequests)
      .where(eq(egressRequests.pathTruncated, true));
    expect(cut?.path).toBe(long.slice(0, 1_024));

    const elsewhere = await serve(
      post("/connection-request", { ...request, client: "10.0.3.9" }),
    );
    expect(await elsewhere.json()).toEqual({
      decision: "deny",
      reason: "stale",
    });
    expect(JSON.stringify(records)).toContain('"reason":"stale"');

    for (const malformed of [{ host: "not a host" }, { client: "nowhere" }]) {
      const refused = await serve(
        post("/connection-request", { ...request, ...malformed }),
      );
      expect(refused.status).toBe(400);
    }

    // With no key on it, only an allowed address of its own lets it out.
    const bare = { ...request, headers: {} };
    const closed = await serve(post("/connection-request", bare));
    expect(await closed.json()).toEqual({
      decision: "deny",
      reason: "keyless",
    });
    // Kept on the session's refused destinations, with no key or stand-in.
    const refused = await db
      .select()
      .from(egressDenials)
      .where(eq(egressDenials.sessionId, sessionId));
    // Beside the forward route's own refusal, above.
    expect(
      refused.filter((row) => row.connectionReason !== null),
    ).toMatchObject([
      {
        host: "keys.example.com",
        port: 443,
        method: "POST",
        reason: null,
        connectionReason: "keyless",
      },
    ]);
    const onRows = JSON.stringify([
      refused,
      await db
        .select()
        .from(egressRequests)
        .where(eq(egressRequests.sessionId, sessionId)),
    ]);
    expect(onRows).not.toContain(value);
    expect(onRows).not.toContain(standIn);
    // Nor in what the list of requests answers.
    const listed = await createPostgresEgressAccessRead(db).requests({
      workspaceId: TEST_OWNER,
      viewer: { userId, apiKeyId: null, agentIds: [] },
      limit: 50,
    });
    expect(listed?.items.length).toBeGreaterThan(0);
    const answer = JSON.stringify(listed);
    for (const secret of [value, standIn, value.slice(-4)]) {
      expect(answer).not.toContain(secret);
    }
    await fixtureEgressEntry(db, {
      workspaceId: TEST_OWNER,
      host: "keys.example.com",
    });
    const apart = await serve(post("/connection-request", bare));
    expect(await apart.json()).toMatchObject({
      decision: "allow",
      headers: {},
    });

    // Between turns the session's connections still answer, on no turn's row.
    await db
      .update(turns)
      .set({ status: "completed" })
      .where(eq(turns.sessionId, sessionId));
    const between = await serve(post("/connection-request", request));
    expect(await between.json()).toMatchObject({ decision: "allow" });

    await db
      .update(sessions)
      .set({ agentReleaseId: null })
      .where(eq(sessions.id, sessionId));
    const unowned = await serve(post("/connection-request", request));
    expect(await unowned.json()).toEqual({
      decision: "deny",
      reason: "stale",
    });
  });

  test("[보안] an end fills the row it names and no other, and an unknown id fills none", async () => {
    const secretKey = SecretKey.fromHex(
      randomBytes(32).toString("hex"),
      "test",
    );
    const { sessionId } = await forwarding();
    const { standIn } = await connected(sessionId, secretKey);
    const serve = listener(recordingLogger().logger, secretKey);
    const asked = async (exchangeId?: string) => {
      const question = post("/connection-request", {
        token: WORKER_TOKEN,
        host: "keys.example.com",
        port: 443,
        client: "10.0.3.2",
        methods: ["GET"],
        path: "/v1/things",
        raw_path: "/v1/things",
        recorded_path: "/v1/things",
        headers: { authorization: `Bearer ${standIn}` },
      });
      if (exchangeId) question.headers.set("x-werft-exchange-id", exchangeId);
      const answered = await serve(question);
      return ((await answered.json()) as { request_id: string }).request_id;
    };
    // The second is the first asked about again; the third's proxy sends no id.
    const exchangeId = crypto.randomUUID();
    const first = await asked(exchangeId);
    const second = await asked(exchangeId);
    const third = await asked();
    const told = async (requestId: string) => {
      const answered = await serve(
        post("/egress-request-ends", {
          ends: [
            {
              request_id: requestId,
              status: 201,
              bytes_sent: 7,
              bytes_received: 9,
              end_reason: "done",
              age_ms: 0,
            },
          ],
        }),
      );
      expect(answered.status).toBe(204);
    };
    const open = {
      endedAt: null,
      status: null,
      bytesSent: null,
      bytesReceived: null,
      endReason: null,
    };
    const rows = async () => {
      const kept = await db
        .select()
        .from(egressRequests)
        .where(eq(egressRequests.sessionId, sessionId));
      return new Map(kept.map((row) => [row.id, row]));
    };

    await told(crypto.randomUUID());
    for (const id of [first, second, third]) {
      expect((await rows()).get(id)).toMatchObject(open);
    }

    await told(second);
    const after = await rows();
    expect(after.get(second)).toMatchObject({ status: 201, endReason: "done" });
    expect(after.get(first)).toMatchObject(open);
    expect(after.get(third)).toMatchObject(open);
    expect(
      [first, second, third].map((id) => after.get(id)?.exchangeId),
    ).toEqual([exchangeId, exchangeId, null]);
  });

  test("entries for the address still decide it: an allow keeps its network, a block keeps it closed", async () => {
    const secretKey = SecretKey.fromHex(
      randomBytes(32).toString("hex"),
      "test",
    );
    const { sessionId } = await forwarding();
    await connected(sessionId, secretKey);
    const serve = listener(recordingLogger().logger, secretKey);
    const open = async () => {
      const response = await serve(
        ask("keys.example.com", ["entry-rules", "api-connections"]),
      );
      return response.json();
    };
    const entry = { workspaceId: TEST_OWNER, host: "keys.example.com" };
    const elsewhere = await serve(
      ask("other.example.com", ["entry-rules", "api-connections"]),
    );
    expect(await elsewhere.json()).toMatchObject({ decision: "deny" });

    await fixtureEgressEntry(db, { ...entry, network: "private" });
    expect(await open()).toMatchObject({
      decision: "allow",
      network: "private",
      connection: { headers: ["authorization"] },
    });

    await fixtureEgressEntry(db, { ...entry, kind: "block" });
    expect(await open()).toMatchObject({ decision: "deny" });
  });

  test("[보안] a token not yet bound, expired or of another purpose turns no stand-in into a key", async () => {
    const secretKey = SecretKey.fromHex(
      randomBytes(32).toString("hex"),
      "test",
    );
    const { sessionId } = await forwarding();
    const { standIn } = await connected(sessionId, secretKey);
    const serve = listener(recordingLogger().logger, secretKey);
    const request = post.bind(null, "/connection-request", {
      token: WORKER_TOKEN,
      host: "keys.example.com",
      port: 443,
      client: "10.0.3.2",
      methods: ["GET"],
      path: "/",
      raw_path: "/",
      recorded_path: "/",
      headers: { authorization: `Bearer ${standIn}` },
    });
    const answer = async () => (await serve(request())).json();
    expect(await answer()).toMatchObject({ decision: "allow" });
    const held = {
      binding: "10.0.3.2",
      expiresAt: new Date(Date.now() + 60_000),
    };
    const token = eq(workerCredentials.tokenHash, hashToken(WORKER_TOKEN));
    for (const changed of [
      // What a claim leaves until the worker's own bind.
      { binding: "start_bind_pending" },
      { expiresAt: new Date(0) },
    ]) {
      await db.update(workerCredentials).set(changed).where(token);
      expect(await answer()).toEqual({ decision: "deny", reason: "stale" });
      await db.update(workerCredentials).set(held).where(token);
    }
    // The same token as another purpose's credential of the attempt.
    await db
      .update(workerCredentials)
      .set({ tokenHash: hashToken(crypto.randomUUID()) })
      .where(token);
    await db
      .update(workerCredentials)
      .set({ tokenHash: hashToken(WORKER_TOKEN), expiresAt: held.expiresAt })
      .where(eq(workerCredentials.purpose, "gateway"));
    expect(await answer()).toEqual({ decision: "deny", reason: "stale" });
    expect(await db.select().from(egressRequests)).toHaveLength(1);
  });

  test("a channel heard too long ago is asked about again before its key goes out", async () => {
    const secretKey = SecretKey.fromHex(
      randomBytes(32).toString("hex"),
      "test",
    );
    const { sessionId } = await forwarding();
    const { standIn } = await connected(sessionId, secretKey);
    await fixtureSessionThread(db, sessionId);
    const heard = async (externalShared: boolean, agoMs: number) => {
      await db.update(surfaceBindings).set({
        externalShared,
        externalSharedAt: new Date(Date.now() - agoMs),
      });
    };
    let shared = false;
    const serve = listener(recordingLogger().logger, secretKey, {
      observe: async () => heard(shared, 0),
    });
    const own = crypto.randomUUID();
    await db
      .update(workerCredentials)
      .set({ tokenHash: hashToken(own) })
      .where(eq(workerCredentials.purpose, "egress_report"));
    const question = {
      ["token"]: own,
      host: "keys.example.com",
      port: 443,
      client: "10.0.3.2",
    };
    await serve(
      post("/forward", {
        ...question,
        features: ["entry-rules", "api-connections"],
      }),
    );
    const request = post.bind(null, "/connection-request", {
      ...question,
      methods: ["GET"],
      path: "/",
      raw_path: "/",
      recorded_path: "/",
      headers: { authorization: `Bearer ${standIn}` },
    });
    await heard(false, 6 * 60_000);
    expect(await (await serve(request())).json()).toMatchObject({
      decision: "allow",
    });
    await heard(false, 6 * 60_000);
    shared = true;
    expect(await (await serve(request())).json()).toEqual({
      decision: "deny",
      reason: "place",
    });
  });

  test("a request is judged by who asked for its attempt's turns", async () => {
    const secretKey = SecretKey.fromHex(
      randomBytes(32).toString("hex"),
      "test",
    );
    const { sessionId } = await forwarding();
    const { standIn } = await connected(sessionId, secretKey);
    const serve = listener(recordingLogger().logger, secretKey);
    const own = crypto.randomUUID();
    await db
      .update(workerCredentials)
      .set({ tokenHash: hashToken(own) })
      .where(eq(workerCredentials.purpose, "egress_report"));
    const question = {
      ["token"]: own,
      host: "keys.example.com",
      port: 443,
      client: "10.0.3.2",
    };
    await serve(
      post("/forward", {
        ...question,
        features: ["entry-rules", "api-connections"],
      }),
    );
    const ask = async () =>
      (
        await serve(
          post("/connection-request", {
            ...question,
            methods: ["GET"],
            path: "/",
            raw_path: "/",
            recorded_path: "/",
            headers: { authorization: `Bearer ${standIn}` },
          }),
        )
      ).json();
    await db
      .update(turns)
      .set({
        status: "completed",
        requesterKind: "user",
        requesterAuth: {
          method: "slack_link",
          installation_id: crypto.randomUUID(),
          linked_account_id: crypto.randomUUID(),
          linked_account_revision: 1,
          slack_user_kind: "guest",
        },
      })
      .where(eq(turns.sessionId, sessionId));
    expect(await ask()).toEqual({ decision: "deny", reason: "place" });
  });

  test("a row that cannot be written answers 503 and no key", async () => {
    const secretKey = SecretKey.fromHex(
      randomBytes(32).toString("hex"),
      "test",
    );
    const { sessionId } = await forwarding();
    const { value, standIn } = await connected(sessionId, secretKey);
    const serve = listener(recordingLogger().logger, secretKey);
    await serve(
      post("/forward", {
        token: WORKER_TOKEN,
        host: "keys.example.com",
        port: 443,
        client: "10.0.3.2",
        features: ["entry-rules", "api-connections"],
      }),
    );
    await client.exec("DROP TABLE egress_requests");
    const response = await serve(
      post("/connection-request", {
        token: WORKER_TOKEN,
        host: "keys.example.com",
        port: 443,
        client: "10.0.3.2",
        methods: ["GET"],
        path: "/",
        raw_path: "/",
        recorded_path: "/",
        headers: { authorization: `Bearer ${standIn}` },
      }),
    );
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain(value);
  });
});

describe("a session's own requests to GitHub's API on the authorizer's listener (PGlite)", () => {
  test("[보안] the listener as wired swaps the stand-in for the gate's token, records the App's name, and stops with GitHub off", async () => {
    const secretKey = SecretKey.fromHex(
      randomBytes(32).toString("hex"),
      "test",
    );
    const { sessionId } = await forwarding();
    await db.update(schema.agents).set({ githubEnabled: true });
    const { value: appToken } = await connected(sessionId, secretKey);
    const asked: unknown[] = [];
    const { logger, records } = recordingLogger();
    const serve = listener(logger, secretKey, undefined, {
      sessionGrant: async (session, wanted) => {
        asked.push([session, wanted]);
        return {
          repositoryIds: ["sample-app"],
          permissions: { contents: "read" },
          credential: { username: "x-access-token", password: appToken },
        };
      },
    });
    const opened = await serve(
      ask("api.github.com", ["entry-rules", "api-connections"]),
    );
    expect(await opened.json()).toMatchObject({
      decision: "allow",
      connection: { headers: ["authorization"] },
    });
    const named: string[] = [];
    const exchangeId = crypto.randomUUID();
    const read = async (authorization: string) => {
      const question = post("/connection-request", {
        token: WORKER_TOKEN,
        host: "api.github.com",
        port: 443,
        client: "10.0.3.2",
        methods: ["GET"],
        path: "/repos/acme/app",
        raw_path: "/repos/acme/app",
        recorded_path: "/repos/acme/app",
        headers: { authorization },
      });
      question.headers.set("x-werft-exchange-id", exchangeId);
      const response = await serve(question);
      const { request_id, ...answer } = (await response.json()) as {
        request_id?: string;
      };
      if (request_id !== undefined) named.push(request_id);
      return answer;
    };
    const standInKey = await apiConnectionStandInKey(secretKey);
    const standIn = `token ${githubStandIn(standInKey, sessionId)}`;
    const pasted = `token not-a-real-pat-${crypto.randomUUID()}`;
    expect(await read(standIn)).toEqual({
      decision: "allow",
      headers: { authorization: `Bearer ${appToken}` },
    });
    expect(await read(pasted)).toEqual({ decision: "allow", headers: {} });
    expect(asked).toEqual([[sessionId, { owner: "acme", name: "app" }]]);
    const rows = await db
      .select()
      .from(egressRequests)
      .orderBy(egressRequests.allowedAt);
    expect(rows).toMatchObject([
      { identity: "github_app", connectionId: null, keySubject: null },
      { identity: null, connectionId: null, keySubject: null },
    ]);
    expect(rows[0]?.turnId).not.toBeNull();
    const kept = JSON.stringify([rows, records]);
    expect(kept).not.toContain(appToken);
    expect(kept).not.toContain(pasted);

    expect(rows.map((row) => row.exchangeId)).toEqual([exchangeId, exchangeId]);

    // The proxy tells how each ended under the id its answer named.
    expect(named).toEqual(rows.map((row) => row.id));
    const told = await serve(
      post("/egress-request-ends", {
        ends: named.map((request_id, index) => ({
          request_id,
          status: index === 0 ? 200 : 404,
          bytes_sent: 10,
          bytes_received: 20,
          end_reason: "done",
          age_ms: 0,
        })),
      }),
    );
    expect(told.status).toBe(204);
    expect(
      await db
        .select({
          identity: egressRequests.identity,
          status: egressRequests.status,
        })
        .from(egressRequests)
        .orderBy(egressRequests.allowedAt),
    ).toEqual([
      { identity: "github_app", status: 200 },
      { identity: null, status: 404 },
    ]);

    await db.update(schema.agents).set({ githubEnabled: false });
    expect(await read(standIn)).toEqual({
      decision: "deny",
      reason: "not_connected",
    });
    expect(asked).toHaveLength(1);
  });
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

  test("[보안] a public registry is refused on 443 and 80, whether a row, a wildcard row or public web read would open it", async () => {
    await forwarding();
    const forward = listener();
    const asked = async (host: string, port: number) => {
      const answer = await forward(
        ask(host, ["entry-rules", "reads-only"], port),
      );
      return (await answer.json()) as { decision: string; reason?: string };
    };
    const registries = async () => {
      const said = [];
      for (const host of PUBLIC_PACKAGE_HOSTS) {
        for (const port of [443, 80]) {
          const { decision, reason } = await asked(host, port);
          said.push(`${host}:${port} ${decision} ${reason}`);
        }
      }
      return said;
    };
    const refused = PUBLIC_PACKAGE_HOSTS.flatMap((host) =>
      [443, 80].map((port) => `${host}:${port} deny credential_route`),
    );

    await db
      .update(workspaces)
      .set({ settings: { public_web_read: true } as never })
      .where(eq(workspaces.id, TEST_OWNER));
    await db.update(agents).set({ publicWebRead: true });
    // Public web read is on: any other public name opens on both ports.
    expect((await asked("www.example.org", 443)).decision).toBe("allow");
    expect(await registries()).toEqual(refused);

    for (const host of [
      ...PUBLIC_PACKAGE_HOSTS,
      "*.crates.io",
      "*.npmjs.org",
    ]) {
      for (const port of [443, 80]) {
        await fixtureEgressEntry(db, { workspaceId: TEST_OWNER, host, port });
      }
    }
    expect(await registries()).toEqual(refused);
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
