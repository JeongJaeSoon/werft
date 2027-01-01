import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  connectMonitoringResponseSchema,
  type MonitoringTarget,
  monitoringResponseSchema,
  testMonitoringResponseSchema,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  createDatabaseAgentAuthority,
  createDatabaseIdentityReader,
  createPostgresDecisionLog,
  createPostgresMonitoringStore,
  type MonitoringStore,
  memberships,
  receipts,
  secretValues,
  users,
  workspaces,
} from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { createLogger, processResource } from "@werft-ai/observability";
import { createAuthorizationPolicy, SecretKey } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { EnvironmentCollector } from "../../../monitoring/delivery.ts";
import {
  environmentCollector,
  environmentTarget,
} from "../../../monitoring/environment.ts";
import {
  createMonitoringPipeline,
  type MonitoringPipeline,
} from "../../../monitoring/pipeline.ts";
import { createMonitoringService } from "../../../monitoring/service.ts";
import { errorOf } from "../../../testing/api-error.ts";
import { recordingLogger } from "../../../testing/listener-refusal.ts";
import {
  fakeReceivers,
  PRIVATE_ADDRESS,
  PUBLIC_ADDRESS,
} from "../../../testing/monitoring.ts";
import { fakeWebSessions } from "../../../testing/web-session.ts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { registerMonitoringRoutes } from "./monitoring.ts";

// Over the real policy, store, pipeline and address rules: only the network
// behind them is made up.
const createApiApp = recordRouteErrors("routes/limits/monitoring.test.ts");

const PATH = "/v1/monitoring";
const ENGINE_PATH = `${PATH}/engines/claude_agent_sdk`;
const ENGINE = {
  engine: "claude_agent_sdk",
  name: "Claude Code",
  beta_signals: ["traces"],
  connection: null,
};
const GRAFANA: MonitoringTarget = {
  destination: "grafana_cloud",
  endpoint: "https://otlp-gateway-one.example.com/otlp",
  instance_id: "123456",
};
const CUSTOM: MonitoringTarget = {
  destination: "custom",
  endpoint: "http://collector.corp:4318",
};
const newKey = () => `key-${randomBytes(16).toString("hex")}`;

let pool: PGlite;
let db: schema.Database;
let ws: string;
let store: MonitoringStore;
let net: ReturnType<typeof fakeReceivers>;
let pipeline: MonitoringPipeline;
let engine: { store: MonitoringStore; pipeline: MonitoringPipeline };
let log: ReturnType<typeof recordingLogger>;
const people = { admin: "", member: "" };

beforeEach(async () => {
  pool = await migratedPGlite();
  db = drizzle(pool, { schema: tables }) as unknown as schema.Database;
  ws = randomUUID();
  await db.insert(workspaces).values({ id: ws, slug: "w", name: "W" });
  for (const role of ["admin", "member"] as const) {
    people[role] = randomUUID();
    await db.insert(users).values({
      id: people[role],
      email: `${role}@example.com`,
      displayName: role,
    });
    await db.insert(memberships).values({
      workspaceId: ws,
      userId: people[role],
      role: role === "admin" ? "owner" : "member",
    });
  }
  const key = SecretKey.fromHex(randomBytes(32).toString("hex"), "test");
  store = createPostgresMonitoringStore(db, () => key);
  net = fakeReceivers({
    "otlp-gateway-one.example.com": [PUBLIC_ADDRESS],
    "otlp-gateway-two.example.com": [PUBLIC_ADDRESS],
    "otlp.datadoghq.com": [PUBLIC_ADDRESS],
    "collector.corp": [PRIVATE_ADDRESS],
    "other.corp": [PRIVATE_ADDRESS],
  });
  log = recordingLogger();
  pipeline = createMonitoringPipeline({
    local: log.logger,
    resource: processResource({ service: "werft-api", version: "1" }),
    sharedResource: processResource({ service: "werft", version: "1" }),
  });
  await pipeline.start(sending(null));
  engine = {
    store: createPostgresMonitoringStore(db, () => key, "claude_agent_sdk"),
    pipeline: createMonitoringPipeline({
      local: log.logger,
      source: "claude_agent_sdk",
      resource: processResource({ service: "claude-code", version: "1" }),
      sharedResource: {},
    }),
  };
  await engine.pipeline.start({ ...sending(null), store: engine.store });
});

const sending = (environment: EnvironmentCollector | null) => ({
  store,
  deliver: net.deliverFrom(environment),
  environment,
  sharedFamilies: async () => [],
  ownFamilies: () => [],
  wordsOpenIn: async () => new Set<string>(),
});

afterEach(async () => {
  await pipeline.close();
  await engine.pipeline.close();
  await pool.close();
});

/** `at`: the connection asked about, the server's own when left out. */
function api(options: { secretStoreOn?: boolean; at?: string } = {}) {
  const at = options.at ?? PATH;
  const web = fakeWebSessions(ws);
  const service = createMonitoringService({
    authorization: createAuthorizationPolicy({
      identity: createDatabaseIdentityReader(db),
      agents: createDatabaseAgentAuthority(db),
      decisions: createPostgresDecisionLog(db),
    }),
    server: { store, pipeline },
    engines: [
      {
        engine: "claude_agent_sdk",
        telemetry: { name: "Claude Code", betaSignals: ["traces"] },
        ...engine,
      },
    ],
    secretStoreOn: options.secretStoreOn ?? true,
    network: net.network,
  });
  const app = createApiApp({
    identity: web.identity,
    keyStore: web.keyStore,
    logger: log.logger,
    registerRoutes: (router) => registerMonitoringRoutes(router, service),
  });
  const headersOf = {
    admin: { Cookie: web.cookieFor("owner", { userId: people.admin }) },
    member: { Cookie: web.cookieFor("member", { userId: people.member }) },
    key: { Authorization: `Bearer ${web.key.plaintext}` },
  };
  /** Every answer's text, for what may never be in one. */
  const answers: string[] = [];
  const ask = async (
    method: "GET" | "PUT" | "POST" | "DELETE",
    body?: unknown,
    as: keyof typeof headersOf = "admin",
  ) => {
    const response = await app.request(
      method === "GET" ? PATH : method === "POST" ? `${at}/test` : at,
      {
        method,
        headers: {
          ...headersOf[as],
          [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
          "Content-Type": "application/json",
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
    );
    answers.push(await response.clone().text());
    return response;
  };
  return {
    ask,
    answers,
    /** As someone who just read the connection there is. */
    connect: async (body: Record<string, unknown>) => {
      const seen = await (at === PATH ? store : engine.store).read();
      const response = await ask("PUT", {
        signals: ["traces"],
        ...(seen === null ? {} : { expected_revision: seen.revision }),
        ...body,
      });
      expect(response.status).toBe(200);
      return connectMonitoringResponseSchema.parse(await response.json());
    },
    read: async () => (await overview(ask)).connection,
  };
}

const overview = async (ask: ReturnType<typeof api>["ask"]) =>
  monitoringResponseSchema.parse(await (await ask("GET")).json());
const kept = async () => (await store.open())?.credential ?? null;
/** Which signals were asked for at which host since the last look. */
const asked = () =>
  net.received.splice(0).map(({ url }) => {
    const { host, pathname } = new URL(url);
    return `${host} ${pathname.split("/").at(-1)}`;
  });

test("only a person who manages the installation may look or change it", async () => {
  for (const at of [PATH, ENGINE_PATH]) {
    const { ask } = api({ at });
    for (const as of ["member", "key"] as const) {
      for (const [method, body] of [
        ["GET"],
        ["PUT", { target: CUSTOM, signals: ["traces"] }],
        ["POST"],
        ["DELETE"],
      ] as const) {
        const refused = await ask(method, body, as);
        expect([at, method, refused.status]).toEqual([at, method, 403]);
        expect((await errorOf(refused)).code).toBe("FORBIDDEN");
      }
    }
  }
  expect(asked()).toEqual([]);
});

describe("connecting", () => {
  test("each signal is tried first, and only when all went is the connection there", async () => {
    const { connect, read } = api();
    expect(await read()).toBeNull();
    const answer = await connect({
      target: GRAFANA,
      signals: ["traces", "logs", "metrics"],
      credential: newKey(),
    });
    expect(asked().sort()).toEqual([
      "otlp-gateway-one.example.com logs",
      "otlp-gateway-one.example.com metrics",
      "otlp-gateway-one.example.com traces",
    ]);
    expect(answer).toMatchObject({
      outcome: "connected",
      connection: {
        target: GRAFANA,
        has_credential: true,
        state: "connected",
        last_sent_at: expect.any(String),
        signals: [
          { signal: "logs", failure: null },
          { signal: "metrics", failure: null },
          { signal: "traces", failure: null },
        ],
        from_environment: false,
      },
    });
    expect(await read()).toEqual(
      answer.outcome === "connected" ? answer.connection : null,
    );
  });

  test("a receiver that refuses traces alone: each signal's own result, nothing stored, and the one before goes on", async () => {
    const { connect, read } = api();
    const before = newKey();
    await connect({ target: GRAFANA, signals: ["logs"], credential: before });
    const was = await read();
    asked();

    net.answer = ({ url }) =>
      new Response(null, { status: url.endsWith("/traces") ? 403 : 200 });
    expect(
      await connect({
        target: { destination: "datadog", site: "datadoghq.com" },
        signals: ["logs", "traces"],
        credential: newKey(),
      }),
    ).toEqual({
      outcome: "failed",
      results: [
        { signal: "logs", failure: null },
        {
          signal: "traces",
          failure: { reason: "credential_refused", status: 403 },
        },
      ],
    });
    expect(await read()).toEqual(was);
    expect(await kept()).toEqual({ value: before });

    // What the server says meanwhile still goes where it went.
    asked();
    createLogger({ sinks: [pipeline.logSink] }).info("said during the change");
    await pipeline.close();
    expect(asked()).toEqual(["otlp-gateway-one.example.com logs"]);
  });

  test("a key left out is kept for the same address, and never sent to another", async () => {
    const { connect } = api();
    const value = newKey();
    await connect({ target: GRAFANA, credential: value });
    asked();
    expect(await connect({ target: GRAFANA, signals: ["logs"] })).toMatchObject(
      { outcome: "connected" },
    );
    expect(asked()).toEqual(["otlp-gateway-one.example.com logs"]);
    expect(await kept()).toEqual({ value });

    for (const target of [
      { ...GRAFANA, endpoint: "https://otlp-gateway-two.example.com/otlp" },
      { destination: "datadog", site: "datadoghq.com" },
    ])
      expect(await connect({ target })).toEqual({
        outcome: "refused",
        field: "credential",
        reason: "credential_required",
      });
    expect(asked()).toEqual([]);
    expect(await kept()).toEqual({ value });
  });

  test("a kept key that no longer opens is asked for, and nothing is sent without it", async () => {
    await api().connect({ target: CUSTOM, credential: newKey() });
    asked();
    const another = SecretKey.fromHex(randomBytes(32).toString("hex"), "test");
    store = createPostgresMonitoringStore(db, () => another);
    expect(await api().connect({ target: CUSTOM })).toEqual({
      outcome: "refused",
      field: "credential",
      reason: "credential_unreadable",
    });
    expect(asked()).toEqual([]);
  });

  test("an address of the internal network with the header left out has none, whatever another had", async () => {
    const { connect } = api();
    const value = newKey();
    await connect({ target: CUSTOM, credential: `X-Collector-Key: ${value}` });
    expect(net.received.at(-1)?.headers["x-collector-key"]).toBe(value);
    net.received.length = 0;

    expect(
      await connect({
        target: { ...CUSTOM, endpoint: "http://other.corp:4318" },
      }),
    ).toMatchObject({
      outcome: "connected",
      connection: { has_credential: false },
    });
    expect(net.received).toHaveLength(1);
    expect(JSON.stringify(net.received)).not.toContain(value);
    expect(await db.select().from(secretValues)).toEqual([]);
  });

  test("[보안] an address that may not be used is refused on its field, before anything is sent", async () => {
    const { connect } = api();
    net.names.set("inside.corp", ["169.254.169.254"]);
    net.own = ["db"];
    net.names.set("db", ["10.20.0.8"]);
    const credential = newKey();
    for (const [endpoint, reason] of [
      ["http://otlp-gateway-one.example.com", "https_required"],
      ["http://inside.corp:4318", "address_not_allowed"],
      ["http://169.254.169.254", "address_not_allowed"],
      ["http://127.0.0.1:4318", "address_not_allowed"],
      ["http://db:4318", "address_not_allowed"],
      ["https://nowhere.example.com", "unreachable"],
    ])
      expect(
        await connect({
          target: { destination: "custom", endpoint },
          credential,
        }),
      ).toEqual({ outcome: "refused", field: "endpoint", reason } as never);
    expect(
      await connect({
        target: {
          destination: "custom",
          endpoint: "https://otlp-gateway-one.example.com",
        },
      }),
    ).toMatchObject({ field: "credential", reason: "credential_required" });
    // The internal network is for `custom` alone.
    expect(
      await connect({
        target: { ...GRAFANA, endpoint: "http://collector.corp:4318" },
        credential,
      }),
    ).toMatchObject({ field: "endpoint", reason: "https_required" });
    expect(asked()).toEqual([]);
    expect(await store.read()).toBeNull();
  });

  test("a request that cannot be one is 400, before anything is sent", async () => {
    const { ask } = api();
    const statuses: number[] = [];
    for (const body of [
      // It goes before the key in one header, parted by a colon.
      {
        target: { ...GRAFANA, instance_id: "1:2" },
        signals: ["logs"],
        credential: newKey(),
      },
      { target: CUSTOM, signals: [] },
      { target: CUSTOM, signals: ["logs", "logs"] },
      { target: { ...CUSTOM, endpoint: "collector.corp" }, signals: ["logs"] },
      {
        target: { ...CUSTOM, endpoint: "http://u:p@collector.corp" },
        signals: ["logs"],
      },
      {
        target: { ...CUSTOM, endpoint: "http://collector.corp/?key=k" },
        signals: ["logs"],
      },
      {
        target: { destination: "langfuse", region: "jp", project_id: "p" },
        signals: ["logs"],
        credential: newKey(),
      },
      { target: CUSTOM, signals: ["logs"], credential: "two\nlines" },
    ])
      statuses.push((await ask("PUT", body)).status);
    expect(statuses).toEqual(statuses.map(() => 400));
    expect(asked()).toEqual([]);
  });

  test.each([
    ["the server's", PATH],
    ["an engine's", ENGINE_PATH],
  ])(
    "%s, changed by somebody else during the test, is 409, and theirs stays",
    async (_, at) => {
      const { ask, connect } = api({ at });
      const theirs = at === PATH ? store : engine.store;
      let raced = false;
      net.answer = async () => {
        if (!raced) {
          raced = true;
          await theirs.save({
            target: { ...CUSTOM, endpoint: "http://other.corp:4318" },
            signals: ["logs"],
            credential: null,
            includeContent: false,
            ifRevision: null,
            audit: {
              userId: people.admin,
              workspaceId: ws,
              receiptId: randomUUID(),
              requestId: randomUUID(),
            },
          });
        }
        return new Response(null, { status: 200 });
      };
      const refused = await ask("PUT", { target: CUSTOM, signals: ["traces"] });
      expect(refused.status).toBe(409);
      expect((await errorOf(refused)).details).toEqual({
        reason_code: "monitoring_connection_changed",
      });
      expect((await theirs.read())?.target).toMatchObject({
        endpoint: "http://other.corp:4318",
      });
      expect(await connect({ target: CUSTOM })).toMatchObject({
        outcome: "connected",
      });
    },
  );

  test.each([
    ["the server's", PATH],
    ["an engine's", ENGINE_PATH],
  ])(
    "%s, changed by somebody else since it was read, is 409, and nothing is sent",
    async (_, at) => {
      const { ask, connect } = api({ at });
      const stored = at === PATH ? store : engine.store;
      await connect({ target: CUSTOM, signals: ["logs"] });
      const seen = (await stored.read())?.revision;
      await connect({ target: CUSTOM, signals: ["logs", "traces"] });
      asked();
      // The second one leaves out what it saw, as with no connection.
      for (const expected of [{ expected_revision: seen }, {}]) {
        const late = await ask("PUT", {
          target: CUSTOM,
          signals: ["metrics"],
          ...expected,
        });
        expect(late.status).toBe(409);
        expect((await errorOf(late)).details).toEqual({
          reason_code: "monitoring_connection_changed",
        });
      }
      expect(asked()).toEqual([]);
      expect(
        (await stored.read())?.signals.map(({ signal }) => signal),
      ).toEqual(["logs", "traces"]);
    },
  );

  test("a server with no master key stores no key, and connects where none is needed", async () => {
    const { ask, connect } = api({ secretStoreOn: false });
    const refused = await ask("PUT", {
      target: GRAFANA,
      signals: ["logs"],
      credential: newKey(),
    });
    expect(refused.status).toBe(503);
    expect((await errorOf(refused)).details).toEqual({
      reason_code: "secret_store_off",
    });
    expect(asked()).toEqual([]);
    expect(await connect({ target: CUSTOM })).toMatchObject({
      outcome: "connected",
    });
  });
});

test("a test through the connection there is says how each signal goes, and the card with it", async () => {
  const { ask, connect, read } = api();
  const none = await ask("POST");
  expect(none.status).toBe(409);

  await connect({ target: CUSTOM, signals: ["logs", "traces"] });
  const sentAt = (await read())?.last_sent_at;
  const failing = { traces: true, logs: false };
  net.answer = ({ url }) =>
    new Response(null, {
      status: failing[url.split("/").at(-1) as "logs" | "traces"] ? 500 : 200,
    });
  const tried = async () => {
    const response = await ask("POST");
    expect(response.status).toBe(200);
    return testMonitoringResponseSchema.parse(await response.json());
  };
  expect(await tried()).toMatchObject({
    results: [
      { signal: "logs", failure: null },
      { signal: "traces", failure: { reason: "receiver_error", status: 500 } },
    ],
    connection: { state: "partly_failing" },
  });
  failing.logs = true;
  const { connection } = await tried();
  expect(connection.state).toBe("failing");
  // Nothing went, so when it last did stands.
  expect(connection.signals.every(({ last_sent_at }) => last_sent_at)).toBe(
    true,
  );
  expect(Date.parse(connection.last_sent_at ?? "")).toBeGreaterThanOrEqual(
    Date.parse(sentAt ?? ""),
  );
  failing.logs = failing.traces = false;
  expect((await tried()).connection.state).toBe("connected");
});

test("disconnecting stops the sending and deletes the key", async () => {
  const { ask, connect, read } = api();
  await connect({ target: GRAFANA, signals: ["logs"], credential: newKey() });
  asked();
  const response = await ask("DELETE");
  expect([response.status, await response.json()]).toEqual([
    200,
    { connection: null, engines: [ENGINE] },
  ]);
  expect(await db.select().from(secretValues)).toEqual([]);
  expect(await read()).toBeNull();

  expect(pipeline.wants("logs")).toBe(false);
  createLogger({ sinks: [pipeline.logSink] }).info("said after it");
  await pipeline.close();
  expect(asked()).toEqual([]);
  expect((await ask("DELETE")).status).toBe(200);
});

describe("an engine's connection", () => {
  test("is made, tested and taken off beside the server's, which stays as it is", async () => {
    const server = api();
    await server.connect({ target: GRAFANA, credential: newKey() });
    const before = await server.read();
    const { ask, connect } = api({ at: ENGINE_PATH });
    const ofEngine = async () => (await overview(ask)).engines[0]?.connection;
    expect((await ask("POST")).status).toBe(409);

    asked();
    expect(
      await connect({ target: CUSTOM, signals: ["logs", "traces"] }),
    ).toMatchObject({
      outcome: "connected",
      connection: { target: CUSTOM, include_content: false },
    });
    expect(asked()).toEqual([
      "collector.corp:4318 logs",
      "collector.corp:4318 traces",
    ]);
    expect((await ask("POST")).status).toBe(200);
    expect(asked()).toEqual([
      "collector.corp:4318 logs",
      "collector.corp:4318 traces",
    ]);
    expect(await server.read()).toEqual(before);

    const response = await ask("DELETE");
    expect([response.status, await response.json()]).toEqual([
      200,
      { connection: before, engines: [ENGINE] },
    ]);
    expect(await ofEngine()).toBeNull();
    expect(engine.pipeline.sends()).toBeNull();
    expect(pipeline.wants("traces")).toBe(true);
  });

  test("[보안] the words go only when asked for, and a change that leaves that out stops them", async () => {
    const { connect } = api({ at: ENGINE_PATH });
    const connected = async (more: Record<string, unknown>) => {
      const answer = await connect({ target: CUSTOM, ...more });
      if (answer.outcome !== "connected") throw new Error(answer.outcome);
      expect(engine.pipeline.sends()?.includeContent).toBe(
        answer.connection.include_content,
      );
      return answer.connection.include_content;
    };
    expect(await connected({ include_content: true })).toBe(true);
    expect(await connected({})).toBe(false);
  });

  test("[보안] the server's own takes no words, and an engine there is none of is 404", async () => {
    const words = { target: CUSTOM, signals: ["logs"], include_content: true };
    expect((await api().ask("PUT", words)).status).toBe(400);
    const { ask: ofEngine } = api({ at: ENGINE_PATH });
    const unread = { ...words, include_content: "yes" };
    expect((await ofEngine("PUT", unread)).status).toBe(400);
    for (const name of ["pi_coding_agent", "werft", "another"]) {
      const { ask } = api({ at: `${PATH}/engines/${name}` });
      for (const method of ["PUT", "POST", "DELETE"] as const)
        expect([name, method, (await ask(method, words)).status]).toEqual([
          name,
          method,
          404,
        ]);
    }
    expect(asked()).toEqual([]);
  });
});

test("the environment's tenant header goes with a test and with real traces alike, while the address is the environment's", async () => {
  const named = environmentCollector({
    OTEL_TRACES_EXPORTER: "otlp",
    OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector.corp:4318",
    TRACE_TENANT_HEADER: "X-Scope-OrgID: {workspace_id}",
    TRACE_INSTALL_TENANT: "install",
  });
  if (named === null) throw new Error("a collector was named");
  await store.carry({
    target: environmentTarget(named),
    url: named.storedUrl,
    headers: { "X-Key": newKey() },
  });
  await pipeline.start(sending(named));
  const { connect, read, ask } = api();
  const tenants = () =>
    net.received
      .splice(0)
      .filter(({ url }) => url.endsWith("/v1/traces"))
      .map(({ headers }) => headers["x-scope-orgid"]);
  /** The same of what is sent through the connection there is. */
  const real = async () => {
    const connection = await store.open();
    if (connection === null) throw new Error("not connected");
    const body = new Uint8Array([1]);
    expect(await net.deliverFrom(named)(connection, "traces", body)).toEqual({
      ok: true,
    });
    return tenants();
  };

  for (const change of [
    { signals: ["logs", "traces"] },
    { credential: `X-Key: ${newKey()}` },
  ]) {
    expect(await connect({ target: CUSTOM, ...change })).toMatchObject({
      outcome: "connected",
    });
    expect(tenants()).toEqual(["install"]);
    expect(await real()).toEqual(["install"]);
    await ask("POST");
    expect(tenants()).toEqual(["install"]);
  }

  const elsewhere = { ...CUSTOM, endpoint: "http://other.corp:4318" };
  expect(
    await connect({ target: elsewhere, credential: `X-Key: ${newKey()}` }),
  ).toMatchObject({ outcome: "connected" });
  expect(tenants()).toEqual([undefined]);
  expect(await real()).toEqual([undefined]);
  expect((await read())?.from_environment).toBe(false);
});

test("[보안] the key is in no answer, line of the log or receipt, though the receiver says it back", async () => {
  const { ask, answers, connect } = api();
  const value = newKey();
  const wrong = newKey();
  net.answer = ({ headers }) => {
    const [, sent = ""] = (headers.authorization ?? "").split(" ");
    const { 1: key = "" } = Buffer.from(sent, "base64").toString().split(":");
    return new Response(`no such key: ${key} ${sent}`, {
      status: key === wrong ? 401 : 200,
      headers: { "x-echo": key },
    });
  };
  await connect({ target: GRAFANA, signals: ["logs"], credential: value });
  await connect({ target: GRAFANA, signals: ["logs"], credential: wrong });
  await ask("POST");
  await ask("GET");
  await ask("PUT", { target: GRAFANA, signals: [], credential: value });
  await ask("DELETE");
  net.answer = () => new Response(value, { status: 500 });
  await connect({ target: GRAFANA, signals: ["logs"], credential: value });

  const written = JSON.stringify([
    answers,
    log.records,
    await db.select().from(receipts),
    await db.select().from(schema.monitoringConnections),
    await db.select().from(schema.monitoringSignalStates),
  ]);
  expect(answers.length).toBeGreaterThan(6);
  for (const key of [value, wrong]) {
    for (const part of [
      key,
      key.slice(-8),
      Buffer.from(`123456:${key}`).toString("base64"),
    ])
      expect(written).not.toContain(part);
  }
});
