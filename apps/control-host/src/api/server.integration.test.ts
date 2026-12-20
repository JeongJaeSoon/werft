import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { type AddressInfo, connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  heartbeatResponseSchema,
  type SessionScope,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  apiKeys,
  createPostgresInstallationSettingsStore,
  createPostgresSessionUnitOfWork,
  createPostgresWorkerUnitOfWork,
} from "@werft-ai/db";
import { launchSession } from "@werft-ai/db/testing/launches";
import { TEST_MODEL } from "@werft-ai/db/testing/spec-pins";
import {
  createWorkerGateway,
  DEFAULT_LEASE_TTL_MS,
  SecretKey,
} from "@werft-ai/platform";
import { acceptAllCheckpoints } from "@werft-ai/platform/testing/checkpoints";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { eq } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { testCatalog } from "../testing/catalog.ts";
import { allowRepositories, releaseIn } from "../testing/releases.ts";
import { seedSettings, settingsDocument } from "../testing/settings.ts";
import { DatabaseApiKeyStore, issueApiKey } from "./keys.ts";
import { SHUTDOWN_DRAIN_MS, SHUTDOWN_FAREWELL_MS } from "./shutdown.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;
const MASTER_KEY = "ab".repeat(32);
let databaseUrl: string;

// Thirty seconds leaves room for server startup under CI load while still
// classifying a hang promptly. The test timeout is a separate total budget:
// key CLI spawn + DB insert before the wait, the full startup allowance, then
// the remaining requests and teardown.
const SERVER_START_DEADLINE_MS = 30_000;
const TEST_TIMEOUT_MS = 90_000;
const POLL_INTERVAL_MS = 100;

// Drains the server's stdout and resolves `port` from its "API listening"
// line. The server binds PORT=0 so the OS hands it a free port: a port picked
// here (it was pid-derived) can already be held on a shared runner, and the
// bind then fails. `port` resolves undefined if stdout ends first.
// `catalogLoaded` resolves on the first session catalog read, which the
// server finishes after it listens: false if stdout ends first.
function serverStdout(stream: ReadableStream<Uint8Array>): {
  text: Promise<string>;
  port: Promise<number | undefined>;
  internalPort: Promise<number | undefined>;
  catalogLoaded: Promise<boolean>;
  waitingForDatabase: Promise<boolean>;
} {
  let found: (port: number | undefined) => void = () => {};
  let foundInternal: (port: number | undefined) => void = () => {};
  const internalPort = new Promise<number | undefined>((resolve) => {
    foundInternal = resolve;
  });
  const port = new Promise<number | undefined>((resolve) => {
    found = resolve;
  });
  let loaded: (loaded: boolean) => void = () => {};
  const catalogLoaded = new Promise<boolean>((resolve) => {
    loaded = resolve;
  });
  let waiting: (waiting: boolean) => void = () => {};
  // The first line that says the start waits for the database: false if
  // stdout ends first.
  const waitingForDatabase = new Promise<boolean>((resolve) => {
    waiting = resolve;
  });
  const text = (async () => {
    const decoder = new TextDecoder();
    let all = "";
    let scanned = 0;
    for await (const chunk of stream) {
      all += decoder.decode(chunk, { stream: true });
      for (
        let newline = all.indexOf("\n", scanned);
        newline >= 0;
        newline = all.indexOf("\n", scanned)
      ) {
        const line = all.slice(scanned, newline);
        scanned = newline + 1;
        if (line.includes('"Session catalog loaded"')) loaded(true);
        if (line.includes('"Waiting for the database before starting"')) {
          waiting(true);
        }
        if (line.includes('"Internal API listening"')) {
          const record = JSON.parse(line) as { fields?: { port?: number } };
          foundInternal(record.fields?.port);
        }
        if (!line.includes('"API listening"')) continue;
        const record = JSON.parse(line) as { fields?: { port?: number } };
        found(record.fields?.port);
      }
    }
    found(undefined);
    foundInternal(undefined);
    loaded(false);
    waiting(false);
    return all + decoder.decode();
  })();
  return { text, port, internalPort, catalogLoaded, waitingForDatabase };
}

// Waits for the server to report its port, then polls `path` on it until the
// server answers, the server exits, or the deadline passes. Exit and deadline
// both fail with the server's stderr attached, so a startup error (missing
// DATABASE_URL, module failure) is readable from the assertion instead of
// surfacing as an `undefined` status. Each wait is bounded by the deadline so
// a server that never listens, or accepts the connection but never answers,
// still ends here, not at the test timeout.
async function waitForServer(
  server: Bun.Subprocess,
  stdout: { port: Promise<number | undefined> },
  stderr: Promise<string>,
  request: { path: string; headers: Record<string, string> },
): Promise<{ port: number; response: Response }> {
  const exited = server.exited.then((exitCode) => ({ exitCode }));
  const deadline = Date.now() + SERVER_START_DEADLINE_MS;
  const fail = async (reason: string): Promise<never> => {
    server.kill("SIGTERM");
    await server.exited;
    throw new Error(`${reason}\nstderr:\n${await stderr}`);
  };
  const exitedEarly = async (exitCode: number): Promise<never> => {
    throw new Error(
      `server exited with code ${exitCode} before accepting connections\nstderr:\n${await stderr}`,
    );
  };

  const listening = await Promise.race([
    stdout.port.then((port) => ({ port })),
    exited,
    Bun.sleep(SERVER_START_DEADLINE_MS).then(() => ({ timedOut: true })),
  ]);
  if ("exitCode" in listening) return exitedEarly(listening.exitCode);
  if ("timedOut" in listening || listening.port === undefined) {
    return fail(
      `server did not report a listening port within ${SERVER_START_DEADLINE_MS}ms`,
    );
  }
  const { port } = listening;

  while (true) {
    const outcome = await Promise.race([
      fetch(`http://127.0.0.1:${port}${request.path}`, {
        headers: request.headers,
        signal: AbortSignal.timeout(Math.max(deadline - Date.now(), 1)),
      }).then(
        (response) => ({ response }),
        (error: unknown) => ({ error }),
      ),
      exited,
    ]);
    if ("response" in outcome) return { port, response: outcome.response };
    if ("exitCode" in outcome) return exitedEarly(outcome.exitCode);
    if (Date.now() >= deadline) {
      return fail(
        `server did not accept connections within ${SERVER_START_DEADLINE_MS}ms (last error: ${String(outcome.error)})`,
      );
    }
    await Bun.sleep(POLL_INTERVAL_MS);
  }
}

// The provider key the connection below stores as its own value.
// The server must start with it and never write it anywhere.
const PROVIDER_KEY = `provider-${crypto.randomUUID()}`;
const CONNECTIONS = `connections:
  test-connection:
    kind: anthropic
    endpoint: https://api.anthropic.invalid
    models: [claude-sonnet-5]
    auth:
      kind: api_key
      stored: true
`;
const REPOSITORIES = `repositories:
  app:
    url: https://github.com/team/app.git
    branch: main
    auth:
      kind: github_app
`;

/** A personal key of `userId` in workspace `ownerId`, stored as the key route stores it. */
const keyUserId = crypto.randomUUID();

async function issueKey(
  database: NodePgDatabase<typeof schema>,
  ownerId: string,
  scopes: string,
): Promise<{ plaintext: string; keyId: string }> {
  const issued = await issueApiKey(new DatabaseApiKeyStore(database), {
    workspaceId: ownerId,
    personalFor: keyUserId,
    scopes: scopes.split(",") as SessionScope[],
  });
  expect(issued.plaintext).toStartWith("csp_");
  return { plaintext: issued.plaintext, keyId: issued.keyId };
}

async function grantsCli(
  ...args: string[]
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  return cli("src/cli/grants.ts", args);
}

async function keysCli(
  ...args: string[]
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  return cli("src/cli/keys.ts", args);
}

async function cli(
  script: string,
  args: string[],
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const child = Bun.spawn(["bun", "run", script, ...args], {
    cwd: `${import.meta.dir}/../..`,
    env: { ...Bun.env, DATABASE_URL: databaseUrl },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { exitCode, stdout, stderr };
}

// Runs the server to exit and hands back what it said; for configurations
// that must stop it before it ever listens.
async function refusedStart(
  env: Record<string, string>,
): Promise<{ exitCode: number; stderr: string }> {
  const server = Bun.spawn(["bun", "run", "src/main.ts", "api"], {
    cwd: `${import.meta.dir}/../..`,
    env: {
      ...process.env,
      AUTH_MODE: "api-key",
      CHECKPOINT_OBJECT_STORE: "disabled",
      DATABASE_URL: databaseUrl,
      EXECUTION_SLOT_LIMIT: "10",
      SESSION_COST_LIMIT_USD: "25",
      STORAGE_LIMIT_BYTES: "1073741824",
      PORT: "0",
      INTERNAL_API_PORT: "0",
      PLATFORM_SECRET_KEY: MASTER_KEY,
      ...env,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const timer = setTimeout(
    () => server.kill("SIGKILL"),
    SERVER_START_DEADLINE_MS,
  );
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(server.stdout).text(),
    new Response(server.stderr).text(),
    server.exited,
  ]);
  clearTimeout(timer);
  return { exitCode, stderr: `${stdout}${stderr}` };
}

// One HTTP/1.1 connection opened before shutdown: the only way left to ask
// /readyz once the listener stops accepting. Up to Bun 1.3.14 a stopped
// server went on answering it; Bun 1.4 closes it at its next request, unread.
async function heldConnection(port: number) {
  const socket = connect(port, "127.0.0.1");
  let received = "";
  let wake = () => {};
  socket.on("data", (chunk) => {
    received += chunk.toString();
    wake();
  });
  socket.on("close", () => wake());
  await once(socket, "connect");
  return {
    async get(path: string): Promise<{ status: number; body: string }> {
      received = "";
      socket.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n`);
      const deadline = Date.now() + 5_000;
      for (;;) {
        const head = received.indexOf("\r\n\r\n");
        const length = Number(
          /^content-length: (\d+)$/im.exec(received.slice(0, head))?.[1],
        );
        if (head >= 0 && received.length >= head + 4 + length) {
          return {
            status: Number(received.slice(9, 12)),
            body: received.slice(head + 4, head + 4 + length),
          };
        }
        if (socket.destroyed || Date.now() > deadline) {
          throw new Error(`no response to ${path}; got ${received}`);
        }
        await Promise.race([
          new Promise<void>((resolve) => {
            wake = resolve;
          }),
          Bun.sleep(deadline - Date.now()),
        ]);
      }
    },
    close: () => socket.destroy(),
    closed: () => socket.destroyed,
  };
}

// The database behind a loopback port that drops every connection until
// `open()`: to a server starting against it, a database that is not up yet.
async function lateDatabase(url: string) {
  const target = new URL(url);
  let up = false;
  const relay = createServer((client) => {
    if (!up) {
      client.destroy();
      return;
    }
    const upstream = connect(Number(target.port || 5432), target.hostname);
    client.pipe(upstream).pipe(client);
    client.on("error", () => upstream.destroy());
    upstream.on("error", () => client.destroy());
    client.on("close", () => upstream.destroy());
  });
  relay.listen(0, "127.0.0.1");
  await once(relay, "listening");
  const late = new URL(url);
  late.hostname = "127.0.0.1";
  late.port = String((relay.address() as AddressInfo).port);
  return {
    url: late.toString(),
    open: () => {
      up = true;
    },
    close: () => relay.close(),
  };
}

integration("API server on PostgreSQL", () => {
  let database: TempDatabase;
  let db: NodePgDatabase<typeof schema>;
  let pool: Pool;
  let root: string;
  // The workspace the keys belong to; a session runs one of its releases.
  const ownerId = crypto.randomUUID();
  let releaseId = "";

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "server-integration-"));
    database = await createTempDatabase({ prefix: "server_it" });
    databaseUrl = database.url;
    pool = new Pool({ connectionString: databaseUrl, max: 2 });
    db = drizzle(pool, { schema });
    await seedSettings(db, settingsDocument(CONNECTIONS, REPOSITORIES));
    releaseId = await releaseIn(db, ownerId);
    await createPostgresInstallationSettingsStore(
      db,
      SecretKey.fromHex(MASTER_KEY, "PLATFORM_SECRET_KEY"),
    ).putStoredValue(
      { kind: "connection", id: "test-connection" },
      PROVIDER_KEY,
      null,
    );
    // "missing" is inside the ceiling but not in the catalog.
    await allowRepositories(db, ownerId, ["app", "missing"]);
    await db.insert(schema.users).values({
      id: keyUserId,
      email: `${keyUserId}@example.invalid`,
      passwordHash: "argon2id$placeholder",
      displayName: "key holder",
    });
    await db
      .insert(schema.memberships)
      .values({ workspaceId: ownerId, userId: keyUserId, role: "admin" });
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
    await rm(root, { recursive: true, force: true });
  }, 60_000);

  test("keys create --personal fails as an unknown option and stores no key; an operator key is still issued", async () => {
    const countKeys = async () =>
      (await db.select({ id: apiKeys.id }).from(apiKeys)).length;
    const before = await countKeys();
    const refused = await keysCli(
      "create",
      "--workspace",
      ownerId,
      "--personal",
      keyUserId,
      "--scopes",
      "sessions:read",
    );
    expect(refused.exitCode).toBe(1);
    expect(refused.stdout).toBe("");
    expect(refused.stderr).toStartWith("Unknown option '--workspace'.");
    expect(refused.stderr).toContain("web console");
    expect(await countKeys()).toBe(before);

    const operator = await keysCli(
      "create",
      `operator-${crypto.randomUUID()}`,
      "--scopes",
      "sessions:read",
    );
    expect(operator.exitCode, operator.stderr).toBe(0);
    expect(operator.stdout.trim()).toStartWith("csp_");
    expect(await countKeys()).toBe(before + 1);
  }, 30_000);

  test(
    "issues scoped keys that store a digest, and serves the catalog and scopes over HTTP",
    async () => {
      const { plaintext } = await issueKey(
        db,
        ownerId,
        "sessions:read,sessions:write",
      );
      const { plaintext: readOnly, keyId: readOnlyId } = await issueKey(
        db,
        ownerId,
        "sessions:read",
      );
      const { plaintext: owner } = await issueKey(
        db,
        ownerId,
        "sessions:read,sessions:write,sessions:approve,sessions:control,sessions:recover",
      );

      const stored = await db
        .select({ keyHash: apiKeys.keyHash, scopes: apiKeys.scopes })
        .from(apiKeys)
        .where(eq(apiKeys.ownerId, ownerId));
      expect(stored.map((row) => row.scopes)).toContainEqual([
        "sessions:read",
        "sessions:write",
      ]);
      for (const row of stored) {
        expect(row.keyHash).toHaveLength(32);
        for (const key of [plaintext, readOnly, owner]) {
          expect(new TextDecoder().decode(row.keyHash)).not.toContain(key);
        }
      }

      const server = Bun.spawn(["bun", "run", "src/main.ts", "api"], {
        cwd: `${import.meta.dir}/../..`,
        env: {
          ...process.env,
          AUTH_MODE: "api-key",
          // The process refuses to start without an object store unless told
          // there is none; this test is about the HTTP process, not S3.
          CHECKPOINT_OBJECT_STORE:
            process.env.CHECKPOINT_OBJECT_STORE ?? "disabled",
          DATABASE_URL: databaseUrl,
          EXECUTION_SLOT_LIMIT: "10",
          SESSION_COST_LIMIT_USD: "25",
          STORAGE_LIMIT_BYTES: "1073741824",
          PORT: "0",
          INTERNAL_API_PORT: "0",
          PLATFORM_SECRET_KEY: MASTER_KEY,
        },
        stdout: "pipe",
        stderr: "pipe",
      });
      // Drain both pipes from the start so a chatty server never blocks on a
      // full pipe, and so the same text serves the failure message and the
      // leak assertion below.
      const stdout = serverStdout(server.stdout);
      const serverStderr = new Response(server.stderr).text();
      let exitCode: number | undefined;

      try {
        const { port, response: accepted } = await waitForServer(
          server,
          stdout,
          serverStderr,
          {
            path: "/v1",
            headers: { Authorization: `Bearer ${plaintext}` },
          },
        );
        expect(accepted.status).toBe(200);
        expect(await accepted.json()).toEqual({
          status: "ok",
          owner_id: ownerId,
        });

        const rejected = await fetch(`http://127.0.0.1:${port}/v1`, {
          headers: { Authorization: "Bearer wrong" },
        });
        expect(rejected.status).toBe(401);
        const forged = await fetch(`http://127.0.0.1:${port}/v1`, {
          headers: { "X-Owner-Id": "forged-owner" },
        });
        expect(forged.status).toBe(401);

        // The server listens before its first catalog read; a session asked for
        // in between finds no connection.
        expect(
          await Promise.race([
            stdout.catalogLoaded,
            Bun.sleep(SERVER_START_DEADLINE_MS).then(() => false),
          ]),
        ).toBe(true);

        const call = (
          key: string,
          method: string,
          path: string,
          body?: unknown,
        ) =>
          fetch(`http://127.0.0.1:${port}/v1${path}`, {
            method,
            headers: {
              Authorization: `Bearer ${key}`,
              "Content-Type": "application/json",
              "Idempotency-Key": crypto.randomUUID(),
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          });

        // The catalog is what the database says: a repository it does not
        // register is 422, a release of no agent here 404, and a release
        // on a registered repository is accepted.
        const unknown = await call(plaintext, "POST", "/sessions", {
          agent_release_id: releaseId,
          repository_id: "missing",
          message: "hi",
        });
        expect(unknown.status).toBe(422);
        const stranger = await call(plaintext, "POST", "/sessions", {
          agent_release_id: `sha256:${"0".repeat(64)}`,
          repository_id: "app",
          message: "hi",
        });
        expect(stranger.status).toBe(404);
        const created = await call(plaintext, "POST", "/sessions", {
          agent_release_id: releaseId,
          repository_id: "app",
          message: "hi",
        });
        expect(created.status).toBe(201);
        const { session_id: sessionId } = (await created.json()) as {
          session_id: string;
        };

        // A key without the scope is refused before anything changes:
        // closing is an operator's decision, sessions:recover is its own
        // scope, and sessions:write does not include it. The service judges
        // it once the body is read, so the body is a valid one.
        const before = (await (
          await call(readOnly, "GET", `/sessions/${sessionId}`)
        ).json()) as { revision: number };
        const decision = {
          decision: "close",
          expected_revision: before.revision,
          reason: "integration",
        };
        for (const key of [readOnly, plaintext]) {
          const refused = await call(
            key,
            "POST",
            `/sessions/${sessionId}/recovery-decisions`,
            decision,
          );
          expect(refused.status).toBe(403);
          expect(await refused.json()).toMatchObject({
            error: { code: "FORBIDDEN" },
          });
        }
        const writeWithoutScope = await call(readOnly, "POST", "/sessions", {
          agent_release_id: releaseId,
          repository_id: "app",
          message: "hi",
        });
        expect(writeWithoutScope.status).toBe(403);
        expect(
          await (await call(readOnly, "GET", `/sessions/${sessionId}`)).json(),
        ).toEqual(before);
        // The same request with the scope gets past the policy to the
        // service, which judges the session itself.
        const admitted = await call(
          owner,
          "POST",
          `/sessions/${sessionId}/recovery-decisions`,
          decision,
        );
        expect(admitted.status).not.toBe(403);
        expect(admitted.status).toBeLessThan(500);

        // the operator command revokes one key; the server has no
        // key cache, so the very next request with it is 401 and the other
        // keys of the same owner keep working.
        const revoked = await keysCli("revoke", readOnlyId);
        expect(revoked.exitCode, revoked.stderr).toBe(0);
        expect(revoked.stdout).toStartWith(`revoked ${readOnlyId} `);
        expect(
          (await call(readOnly, "GET", `/sessions/${sessionId}`)).status,
        ).toBe(401);
        expect(
          (await call(plaintext, "GET", `/sessions/${sessionId}`)).status,
        ).toBe(200);
        const again = await keysCli("revoke", readOnlyId);
        expect(again.exitCode, again.stderr).toBe(0);
        expect(again.stdout).toStartWith(`already_revoked ${readOnlyId} `);
        const missing = await keysCli("revoke", crypto.randomUUID());
        expect(missing.exitCode).toBe(1);
        expect(missing.stderr).toContain("not found");

        // The operator's execution revocation: the session stops, and its
        // owner, whose key still works, cannot bring it back.
        const grant = await grantsCli(
          "revoke",
          sessionId,
          "--reason",
          "integration",
        );
        expect(grant.exitCode, grant.stderr).toBe(0);
        expect(grant.stdout).toStartWith(`revoked ${sessionId} `);
        expect(grant.stdout).toContain("receipt_status=succeeded");
        const stopped = (await (
          await call(owner, "GET", `/sessions/${sessionId}`)
        ).json()) as { admission_state: string; revision: number };
        expect(stopped.admission_state).toBe("stopped");
        const resumed = await call(
          owner,
          "POST",
          `/sessions/${sessionId}/resume`,
          { expected_revision: stopped.revision },
        );
        expect(resumed.status).toBe(403);
        expect(await resumed.json()).toMatchObject({
          error: { code: "FORBIDDEN" },
        });
        const restored = await grantsCli(
          "restore",
          sessionId,
          "--reason",
          "integration",
        );
        expect(restored.exitCode, restored.stderr).toBe(0);
        expect(restored.stdout).toStartWith(`restored ${sessionId} `);
      } finally {
        server.kill("SIGTERM");
        exitCode = await server.exited;
      }

      const logs = `${await stdout.text}${await serverStderr}`;
      // SIGTERM is a clean stop: readiness first, pools last (shutdown.ts).
      expect(exitCode, logs).toBe(0);
      const order = [
        "Shutdown started; readiness withdrawn",
        "Stopped accepting connections",
        "In-flight requests drained",
        "Connections closed; exiting",
      ].map((message) => logs.indexOf(message));
      expect(
        order.every((at) => at >= 0),
        logs,
      ).toBe(true);
      expect(order).toEqual([...order].sort((a, b) => a - b));
      expect(logs).not.toContain(plaintext);
      expect(logs).not.toContain("Authorization");
      expect(logs).not.toContain(PROVIDER_KEY);
      expect(logs).toContain("Session catalog loaded");
    },
    TEST_TIMEOUT_MS,
  );

  test(
    "SIGTERM withdraws readiness at once, answers the request in flight, refuses new connections after the farewell and exits 0",
    async () => {
      const { plaintext } = await issueKey(db, ownerId, "sessions:read");
      const server = Bun.spawn(["bun", "run", "src/main.ts", "api"], {
        cwd: `${import.meta.dir}/../..`,
        env: {
          ...process.env,
          AUTH_MODE: "api-key",
          CHECKPOINT_OBJECT_STORE: "disabled",
          DATABASE_URL: databaseUrl,
          EXECUTION_SLOT_LIMIT: "10",
          SESSION_COST_LIMIT_USD: "25",
          STORAGE_LIMIT_BYTES: "1073741824",
          PORT: "0",
          INTERNAL_API_PORT: "0",
          PLATFORM_SECRET_KEY: MASTER_KEY,
        },
        stdout: "pipe",
        stderr: "pipe",
      });
      const stdout = serverStdout(server.stdout);
      const serverStderr = new Response(server.stderr).text();
      const blocker = await pool.connect();
      let held: Awaited<ReturnType<typeof heldConnection>> | undefined;
      let exitCode: number | undefined;
      try {
        const { port } = await waitForServer(server, stdout, serverStderr, {
          path: "/healthz",
          headers: {},
        });
        held = await heldConnection(port);
        await held.get("/healthz");

        // The key lookup waits on this lock, so the request stays in flight
        // across the signal until the lock goes.
        await blocker.query("BEGIN");
        await blocker.query("LOCK TABLE api_keys IN ACCESS EXCLUSIVE MODE");
        const inFlight = fetch(`http://127.0.0.1:${port}/v1`, {
          headers: { Authorization: `Bearer ${plaintext}` },
        });
        let settled = false;
        const settle = () => {
          settled = true;
        };
        inFlight.then(settle, settle);
        const blocked = async () =>
          (
            await pool.query<{ n: number }>(
              `SELECT count(*)::int AS n FROM pg_stat_activity
                WHERE datname = current_database() AND wait_event_type = 'Lock'
                  AND query ILIKE '%api_keys%' AND pid <> pg_backend_pid()`,
            )
          ).rows[0]?.n ?? 0;
        const blockedBy = Date.now() + SERVER_START_DEADLINE_MS;
        while ((await blocked()) === 0) {
          expect(settled).toBe(false);
          expect(Date.now()).toBeLessThan(blockedBy);
          await Bun.sleep(POLL_INTERVAL_MS);
        }

        const signalledAt = Date.now();
        server.kill("SIGTERM");
        const connection = held;
        // The held connection closed with no answer: the probe withdrawn
        // with the listener, by a Bun that serves no kept connection then.
        const probe = () =>
          connection.get("/readyz").catch((error: unknown) => {
            if (!connection.closed()) throw error;
            return null;
          });
        let readiness = await probe();
        // Until the signal is handled the probe still answers for itself.
        while (readiness !== null && !readiness.body.includes("shutdown")) {
          expect(Date.now() - signalledAt).toBeLessThan(5_000);
          await Bun.sleep(20);
          readiness = await probe();
        }
        if (readiness !== null) expect(readiness.status).toBe(503);
        held.close();

        const connectOutcome = async () => {
          const fresh = connect(port, "127.0.0.1");
          const outcome = await Promise.race([
            once(fresh, "error").then(
              ([error]) => (error as NodeJS.ErrnoException).code,
            ),
            once(fresh, "connect").then(() => "connected"),
          ]);
          fresh.destroy();
          return outcome;
        };
        // Not ready, but still accepting until the farewell ends.
        let outcome = await connectOutcome();
        expect(outcome).toBe("connected");
        while (outcome === "connected") {
          expect(Date.now() - signalledAt).toBeLessThan(
            SHUTDOWN_FAREWELL_MS + 5_000,
          );
          await Bun.sleep(50);
          outcome = await connectOutcome();
        }
        expect(outcome).toBe("ECONNREFUSED");
        expect(Date.now() - signalledAt).toBeGreaterThanOrEqual(
          SHUTDOWN_FAREWELL_MS - 100,
        );

        await blocker.query("ROLLBACK");
        const answered = await inFlight;
        expect(answered.status).toBe(200);
        expect(await answered.json()).toEqual({
          status: "ok",
          owner_id: ownerId,
        });
        exitCode = await server.exited;
        expect(Date.now() - signalledAt).toBeLessThan(SHUTDOWN_DRAIN_MS);
      } finally {
        held?.close();
        await blocker.query("ROLLBACK").catch(() => {});
        blocker.release();
        if (exitCode === undefined) {
          server.kill("SIGKILL");
          await server.exited;
        }
      }
      const logs = `${await stdout.text}${await serverStderr}`;
      expect(exitCode, logs).toBe(0);
      expect(logs).toContain("In-flight requests drained");
      expect(logs).not.toContain("Drain deadline passed");
    },
    TEST_TIMEOUT_MS,
  );

  test(
    "SIGTERM answers an open next-input long poll when the farewell ends instead of draining it",
    async () => {
      // Its own repository, so the claim below cannot take a session another
      // suite queued in the shared database.
      const repositoryId = `long-poll-${crypto.randomUUID()}`;
      const gateway = createWorkerGateway({
        work: createPostgresWorkerUnitOfWork(db),
        catalog: testCatalog({
          provider: {
            kind: "anthropic",
            endpoint: "https://api.anthropic.invalid",
            auth: {
              kind: "api_key",
              value: PROVIDER_KEY,
              ref: { stored: "connection:test-connection" },
            },
          },
          repositories: {
            [repositoryId]: {
              url: "https://github.com/team/app.git",
              branch: "main",
              auth: { kind: "github_app", registered: true } as const,
            },
          },
        }),
        checkpoints: acceptAllCheckpoints,
        options: {
          sessionBudget: { costUsd: 25, tokens: null },
          leaseTtlMs: 30_000,
        },
      });
      const accepted = await createPostgresSessionUnitOfWork(
        db,
      ).acceptInputAtomic({
        limits: { storageLimitBytes: 1e9 },
        principal: { ownerId },
        idempotencyKey: crypto.randomUUID(),
        payloadHash: "hash",
        agentReleaseId: releaseId,
        model: TEST_MODEL,
        repository: {
          id: repositoryId,
          url: "https://github.com/team/app.git",
          branch: "main",
        },
        message: "first turn",
      });
      if (accepted.outcome !== "accepted") throw new Error(accepted.outcome);
      const launch = await launchSession(db, {
        sessionId: accepted.response.session_id,
      });
      const claimed = await gateway.bootstrapClaim(
        { kind: "bootstrap" },
        {
          execution_id: launch.executionId,
          execution_generation: launch.generation,
          credential: { kind: "launch_nonce", nonce: launch.nonce },
        },
      );
      const principal = {
        kind: "session",
        attemptId: claimed.attempt_id,
        sessionId: claimed.session_id,
        leaseEpoch: claimed.lease_epoch,
        executionGeneration: claimed.execution_generation,
        authRevision: claimed.auth_revision,
      } as const;
      const scope = {
        session_id: claimed.session_id,
        turn_id: null,
        attempt_id: claimed.attempt_id,
        lease_epoch: claimed.lease_epoch,
        execution_generation: claimed.execution_generation,
        auth_revision: claimed.auth_revision,
      };
      const first = await gateway.nextInput(principal, scope);
      if (!first.input) throw new Error("no input delivered");
      await gateway.finalize(principal, {
        ...scope,
        turn_id: first.input.turn_id,
        finalize_key: "fin-1",
        final_source_sequence: 0,
        terminal: {
          status: "completed",
          reason: null,
          result: null,
          usage: null,
        },
        checkpoint: null,
      });

      const server = Bun.spawn(["bun", "run", "src/main.ts", "api"], {
        cwd: `${import.meta.dir}/../..`,
        env: {
          ...process.env,
          AUTH_MODE: "api-key",
          CHECKPOINT_OBJECT_STORE: "disabled",
          DATABASE_URL: databaseUrl,
          EXECUTION_SLOT_LIMIT: "10",
          SESSION_COST_LIMIT_USD: "25",
          STORAGE_LIMIT_BYTES: "1073741824",
          PORT: "0",
          INTERNAL_API_PORT: "0",
          PLATFORM_SECRET_KEY: MASTER_KEY,
        },
        stdout: "pipe",
        stderr: "pipe",
      });
      const stdout = serverStdout(server.stdout);
      const serverStderr = new Response(server.stderr).text();
      const waitMs = 20_000;
      let exitCode: number | undefined;
      try {
        const { port } = await waitForServer(server, stdout, serverStderr, {
          path: "/healthz",
          headers: {},
        });
        // The long poll is held by the internal listener, which drains too.
        const internalPort = await stdout.internalPort;
        if (internalPort === undefined) throw new Error("no internal port");
        const poll = fetch(
          `http://127.0.0.1:${internalPort}/internal/worker/next-input`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${claimed.session_credential}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ ...scope, wait_ms: waitMs }),
          },
        );
        let settled = false;
        const settle = () => {
          settled = true;
        };
        poll.then(settle, settle);
        await Bun.sleep(2_000);
        expect(settled).toBe(false);

        const signalledAt = Date.now();
        server.kill("SIGTERM");
        // A beat the API answers once it says it is leaving: the long lease.
        let readiness = "";
        while (!readiness.includes("shutdown")) {
          expect(Date.now() - signalledAt).toBeLessThan(SHUTDOWN_FAREWELL_MS);
          await Bun.sleep(20);
          const probe = await fetch(`http://127.0.0.1:${port}/readyz`);
          readiness = await probe.text();
        }
        const beat = await fetch(
          `http://127.0.0.1:${internalPort}/internal/worker/heartbeat`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${claimed.session_credential}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ ...scope, attempt_state: "running" }),
          },
        );
        expect(beat.status).toBe(200);
        const { lease_remaining_ms } = heartbeatResponseSchema.parse(
          await beat.json(),
        );
        expect(lease_remaining_ms).toBeGreaterThan(DEFAULT_LEASE_TTL_MS);
        const answered = await poll;
        const answeredAfter = Date.now() - signalledAt;
        expect(answered.status).toBe(200);
        expect(await answered.json()).toMatchObject({ input: null });
        exitCode = await server.exited;
        const exitedAfter = Date.now() - signalledAt;
        expect(answeredAfter).toBeGreaterThanOrEqual(
          SHUTDOWN_FAREWELL_MS - 100,
        );
        expect(answeredAfter).toBeLessThan(SHUTDOWN_FAREWELL_MS + 2_000);
        expect(exitedAfter).toBeLessThan(waitMs / 2);
      } finally {
        if (exitCode === undefined) {
          server.kill("SIGKILL");
          await server.exited;
        }
      }
      const logs = `${await stdout.text}${await serverStderr}`;
      expect(exitCode, logs).toBe(0);
      expect(logs).toContain("In-flight requests drained");
      expect(logs).not.toContain("Drain deadline passed");
    },
    TEST_TIMEOUT_MS,
  );

  test(
    "a start that finds the database not up yet says it waits, and listens once the database answers",
    async () => {
      const database = await lateDatabase(databaseUrl);
      const server = Bun.spawn(["bun", "run", "src/main.ts", "api"], {
        cwd: `${import.meta.dir}/../..`,
        env: {
          ...process.env,
          AUTH_MODE: "api-key",
          CHECKPOINT_OBJECT_STORE: "disabled",
          DATABASE_URL: database.url,
          EXECUTION_SLOT_LIMIT: "10",
          SESSION_COST_LIMIT_USD: "25",
          STORAGE_LIMIT_BYTES: "1073741824",
          PORT: "0",
          INTERNAL_API_PORT: "0",
          PLATFORM_SECRET_KEY: MASTER_KEY,
        },
        stdout: "pipe",
        stderr: "pipe",
      });
      const stdout = serverStdout(server.stdout);
      const serverStderr = new Response(server.stderr).text();
      try {
        expect(
          await Promise.race([
            stdout.waitingForDatabase,
            Bun.sleep(SERVER_START_DEADLINE_MS).then(() => false),
          ]),
        ).toBe(true);
        database.open();
        const { response } = await waitForServer(server, stdout, serverStderr, {
          path: "/healthz",
          headers: {},
        });
        expect(response.status).toBe(200);
      } finally {
        server.kill("SIGTERM");
        await server.exited;
        database.close();
      }
      expect(await stdout.text).not.toContain("Refusing to start");
    },
    TEST_TIMEOUT_MS,
  );

  test(
    "no master key stops the server",
    async () => {
      const keyless = await refusedStart({ PLATFORM_SECRET_KEY: "" });
      expect(keyless.exitCode).not.toBe(0);
      expect(keyless.stderr).toContain("PLATFORM_SECRET_KEY is required");
    },
    TEST_TIMEOUT_MS,
  );

  test(
    "refuses to start on API settings that used to become defaults, naming each",
    async () => {
      const refused = await refusedStart({
        LOG_LEVEL: "inf0",
        AUTH_IP_REQUEST_LIMIT: "25O",
      });
      expect(refused.exitCode, refused.stderr).not.toBe(0);
      expect(refused.stderr).toContain(
        "Refusing to start: API settings are invalid",
      );
      for (const name of ["LOG_LEVEL", "AUTH_IP_REQUEST_LIMIT"]) {
        expect(refused.stderr).toContain(name);
      }
    },
    TEST_TIMEOUT_MS,
  );

  test(
    "refuses to start on a Codex worker image before it listens",
    async () => {
      const refused = await refusedStart({
        WORKER_IMAGE: "",
        WORKER_IMAGES: JSON.stringify([
          {
            image: `registry.local/worker-codex@sha256:${"c".repeat(64)}`,
            runtime: {
              engine: "codex",
              sdkVersion: "0.167.0",
              cliVersion: "0.167.0",
              profileDigestScheme: 1,
            },
            released_at: "2026-11-10T00:00:00Z",
          },
        ]),
      });
      expect(refused.exitCode, refused.stderr).not.toBe(0);
      expect(refused.stderr).toContain(
        "Refusing to start: API settings are invalid",
      );
      expect(refused.stderr).toContain("runs the codex engine");
      expect(refused.stderr).not.toContain("API listening");
    },
    TEST_TIMEOUT_MS,
  );
});
