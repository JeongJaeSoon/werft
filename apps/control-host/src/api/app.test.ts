import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import {
  apiErrorResponseSchema,
  healthResponseSchema,
  INT4_MAX,
  postSessionMessageRequestSchema,
  WEB_BUILD_HEADER_NAME,
  WEB_BUILD_META_NAME,
} from "@werft-ai/contracts";
import {
  ConnectionLineStalledError,
  RequestDeadlineExceededError,
} from "@werft-ai/db/pool";
import {
  MemoryLogSink,
  PARAMS_WITHHELD,
  StructuredLogger,
} from "@werft-ai/observability";
import {
  AuthorizationUndecidedError,
  InstallationConfigUnavailableError,
  KeyServiceError,
  SessionServiceError,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  INTERACTIVE_CONFIGURATION_ATTRIBUTE,
  STYLE_NONCE_SCRIPT,
} from "./api-reference.ts";
import {
  BODY_IDLE_TIMEOUT_SECONDS,
  ingestThenStopClock,
  isKeyAway,
  jsonWithSchema,
  parseJsonBody,
} from "./app.ts";
import {
  REQUEST_IDLE_TIMEOUT_SECONDS,
  RESPONSE_IDLE_TIMEOUT_SECONDS,
} from "./deadline.ts";
import { type ApiKeyStore, hashApiKey } from "./keys.ts";
import { buildOpenApiDocument } from "./openapi.ts";
import { recordRouteErrors } from "./route-error-coverage.ts";
import { bearerFor } from "./test-support/bearer.ts";

const createApiApp = recordRouteErrors("app.test.ts");

test("a start waits out a key service or a database that does not answer, and nothing else", () => {
  expect(isKeyAway(new KeyServiceError("no_answer"))).toBe(true);
  expect(
    isKeyAway(Object.assign(new Error("refused"), { code: "ECONNREFUSED" })),
  ).toBe(true);
  expect(isKeyAway(new KeyServiceError("key_disabled"))).toBe(false);
  expect(isKeyAway(new Error("other"))).toBe(false);
});

test("serves the generated OpenAPI document without authentication", async () => {
  const response = await createApiApp().request("/v1/openapi.json");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(buildOpenApiDocument());
});

test("the port workers reach has no route for the egress proxy's access report", async () => {
  const response = await createApiApp().request("/egress-accesses", {
    method: "POST",
    headers: { Authorization: bearerFor("local-owner") },
    body: "{}",
  });
  expect(response.status).toBe(404);
});

test("only a request that cannot change anything is marked read-only for the audit log", async () => {
  const seen: unknown[] = [];
  const app = createApiApp({
    registerRoutes(router) {
      router.on(["GET", "POST", "PUT", "PATCH", "DELETE"], "/probe", (c) => {
        seen.push([c.req.method, c.get("caller").subject.read_only]);
        return c.json({ ok: true });
      });
    },
  });
  for (const method of ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]) {
    await app.request("/v1/probe", {
      method,
      headers: {
        Authorization: bearerFor("local-owner"),
        "Content-Type": "application/json",
      },
      ...(method === "GET" || method === "HEAD" ? {} : { body: "{}" }),
    });
  }
  expect(seen).toEqual([
    ["GET", true],
    ["HEAD", true],
    ["POST", undefined],
    ["PUT", undefined],
    ["PATCH", undefined],
    ["DELETE", undefined],
  ]);
});

test("serves the API reference with same-origin test requests and no authentication", async () => {
  const app = createApiApp();
  const html = await app.request("/docs");
  expect(html.status).toBe(200);
  expect(html.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
  expect(html.headers.get("Cache-Control")).toBe("no-cache");
  const csp = html.headers.get("Content-Security-Policy");
  expect(csp).toContain("connect-src 'self';");
  expect(csp).not.toContain("unsafe-inline");
  expect(html.headers.get("X-Content-Type-Options")).toBe("nosniff");
  expect(html.headers.get("X-Frame-Options")).toBe("DENY");
  expect(html.headers.get("Set-Cookie")).toBeNull();
  const body = await html.text();
  // The nonce script has to run before Scalar adds its first <style>.
  expect(body).toMatch(
    /<script src="\/docs\/style-nonce\.js"><\/script>\s*<script src="\/docs\/scalar\.js"><\/script>/,
  );
  const nonce = body.match(/property="csp-nonce" content="([^"]+)"/)?.[1];
  expect(nonce).toBeDefined();
  expect(csp).toContain(`style-src 'nonce-${nonce}'`);
  expect(body).toContain(INTERACTIVE_CONFIGURATION_ATTRIBUTE);
  expect(body).toContain('data-url="/v1/openapi.json"');
  expect(body).not.toContain("./openapi.json");
  expect(body).toContain("&quot;hideTestRequestButton&quot;:false");
  expect(body).toContain(
    "&quot;preferredSecurityScheme&quot;:&quot;bearerApiKey&quot;",
  );
  expect(body).toContain("&quot;persistAuth&quot;:false");
  expect(body).toContain("&quot;mcp&quot;:{&quot;disabled&quot;:true}");
  expect(body).toContain("&quot;telemetry&quot;:false");
  expect(body).not.toContain("proxyUrl");
  expect(body).not.toMatch(/(?:src|href)="https?:\/\//);
  // The console's face, inline because the CSP allows images from data: only.
  expect(csp).toContain("img-src data:;");
  const icon = await Bun.file(
    join(
      import.meta.dir,
      "../../../../assets/branding/favicon/werft-face-32.png",
    ),
  ).bytes();
  expect(body).toContain(
    `<link rel="icon" type="image/png" sizes="32x32" href="data:image/png;base64,${Buffer.from(icon).toString("base64")}">`,
  );
  expect(body.match(/rel="icon"/g)).toHaveLength(1);
  // The link preview names the published site, never the server that answers.
  const preview =
    "https://jeongjaesoon.github.io/werft/werft-banner-1200x400.jpg";
  expect(body.match(/content="https?:[^"]*"/g)).toEqual([
    `content="${preview}"`,
    `content="${preview}"`,
  ]);

  const scalar = await app.request("/docs/scalar.js");
  expect(scalar.status).toBe(200);
  expect(scalar.headers.get("Content-Type")).toBe(
    "text/javascript; charset=utf-8",
  );
  expect(scalar.headers.get("Cache-Control")).toBe("public, max-age=3600");
  expect(scalar.headers.get("X-Content-Type-Options")).toBe("nosniff");
  expect((await scalar.arrayBuffer()).byteLength).toBeGreaterThan(1_000_000);

  const styleNonce = await app.request("/docs/style-nonce.js");
  expect(styleNonce.status).toBe(200);
  expect(styleNonce.headers.get("Content-Type")).toBe(
    "text/javascript; charset=utf-8",
  );
  expect(styleNonce.headers.get("X-Content-Type-Options")).toBe("nosniff");
});

test("the style nonce script gives each new <style> the page's nonce, and nothing else", async () => {
  class FakeDocument {
    querySelector(selector: string) {
      return selector === 'meta[property="csp-nonce"]'
        ? { content: "n-1" }
        : null;
    }
    createElement(name: string) {
      const attributes = new Map<string, string>();
      return {
        name,
        attributes,
        setAttribute: (key: string, value: string) =>
          attributes.set(key, value),
      };
    }
  }
  const document = new FakeDocument();
  new Function("document", "Document", STYLE_NONCE_SCRIPT)(
    document,
    FakeDocument,
  );
  expect(document.createElement("style").attributes.get("nonce")).toBe("n-1");
  expect(document.createElement("STYLE").attributes.get("nonce")).toBe("n-1");
  expect(document.createElement("div").attributes.has("nonce")).toBe(false);
});

test("serves the API reference from the documented package-directory launch", async () => {
  const script = `
    import { createApiApp } from ${JSON.stringify(join(import.meta.dir, "app.ts"))};
    const app = createApiApp();
    const html = await app.request("/docs");
    const scalar = await app.request("/docs/scalar.js");
    console.log(JSON.stringify({ html: html.status, scalar: scalar.status }));
  `;
  const child = Bun.spawn([process.execPath, "-e", script], {
    cwd: join(import.meta.dir, "../.."),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  expect(stderr).toBe("");
  expect(exitCode).toBe(0);
  expect(JSON.parse(stdout)).toEqual({ html: 200, scalar: 200 });
});

function loggerWithMemory(): {
  logger: StructuredLogger;
  sink: MemoryLogSink;
} {
  const sink = new MemoryLogSink();
  return { logger: new StructuredLogger({ sinks: [sink] }), sink };
}

describe("API authentication", () => {
  test("internal routes get the same idle clock management as /v1", async () => {
    const app = createApiApp({
      logger: loggerWithMemory().logger,
      registerInternalRoutes: (router) => {
        router.get("/poll", (context) => context.json({ ok: true }));
        router.post("/poll", async (context) =>
          context.json({ bytes: (await context.req.arrayBuffer()).byteLength }),
        );
      },
    });
    const calls: number[] = [];
    const env = { setIdleTimeout: (seconds: number) => calls.push(seconds) };

    // A long poll is a GET-shaped wait: the clock is off before the handler
    // runs, so Bun's idle default cannot cut the connection mid-wait.
    expect((await app.request("/internal/poll", {}, env)).status).toBe(200);
    expect(calls).toEqual([0]);

    // A body is still read under the clock, then the clock stops.
    calls.length = 0;
    const posted = await app.request(
      "/internal/poll",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      },
      env,
    );
    expect(await posted.json()).toEqual({ bytes: 2 });
    expect(calls).toEqual([BODY_IDLE_TIMEOUT_SECONDS, 0]);
  });

  test("routes to /internal only when the undecoded path starts with /internal", async () => {
    let handled = 0;
    const app = createApiApp({
      logger: loggerWithMemory().logger,
      registerInternalRoutes: (router) => {
        router.get("/worker/poll", (context) => {
          handled += 1;
          return context.json({ ok: true });
        });
      },
    });

    // The ALB's 404 rule matches /internal* before decoding, so each of these
    // passes it; Hono would decode the first four into /internal/worker/poll.
    for (const path of [
      "/%69nternal/worker/poll",
      "/i%6Eternal/worker/poll",
      "/i%6eternal/worker/poll",
      "/intern%61l/worker/poll",
      "/%2Finternal/worker/poll",
      "/%2finternal/worker/poll",
    ]) {
      const response = await app.request(path);
      expect({ path, status: response.status }).toEqual({ path, status: 404 });
      expect(
        apiErrorResponseSchema.safeParse(await response.json()).success,
      ).toBe(true);
    }
    expect(handled).toBe(0);

    const plain = await app.request("/internal/worker/poll");
    expect(plain.status).toBe(200);
    expect(handled).toBe(1);
  });

  test("holds the idle clock above the deadline for database work and re-arms it only while an authenticated body is read", async () => {
    let bodyRead = false;
    const app = createApiApp({
      logger: loggerWithMemory().logger,
      registerRoutes: (router) => {
        router.get("/echo", (context) => context.json({ ok: true }));
        router.get(
          "/stream",
          () =>
            new Response(": keepalive\n\n", {
              headers: { "Content-Type": "text/event-stream" },
            }),
        );
        router.post("/echo", async (context) => {
          bodyRead = true;
          return context.json({
            bytes: (await context.req.arrayBuffer()).byteLength,
          });
        });
      },
    });
    const calls: number[] = [];
    const env = { setIdleTimeout: (seconds: number) => calls.push(seconds) };
    const post = (body: string, headers: Record<string, string> = {}) =>
      app.request(
        "/v1/echo",
        {
          method: "POST",
          headers: { "Content-Type": "application/json", ...headers },
          body,
        },
        env,
      );

    // GET: above the deadline for the key lookup and the route, off once the
    // response is decided (a stream keeps its own clocks).
    const ok = await app.request(
      "/v1/echo",
      { headers: { Authorization: bearerFor("local-owner") } },
      env,
    );
    expect(ok.status).toBe(200);
    expect(calls).toEqual([
      REQUEST_IDLE_TIMEOUT_SECONDS,
      RESPONSE_IDLE_TIMEOUT_SECONDS,
    ]);

    // An event stream writes on its own keepalive clock; the idle clock stays
    // off for it as it always was.
    calls.length = 0;
    const streamed = await app.request(
      "/v1/stream",
      { headers: { Authorization: bearerFor("local-owner") } },
      env,
    );
    expect(streamed.status).toBe(200);
    expect(calls).toEqual([REQUEST_IDLE_TIMEOUT_SECONDS, 0]);

    // POST: the body streams in under the short idle clock, then the route
    // gets the deadline's clock back; the route sees the same bytes.
    calls.length = 0;
    const accepted = await post("{}", {
      Authorization: bearerFor("local-owner"),
    });
    expect(await accepted.json()).toEqual({ bytes: 2 });
    expect(calls).toEqual([
      REQUEST_IDLE_TIMEOUT_SECONDS,
      BODY_IDLE_TIMEOUT_SECONDS,
      REQUEST_IDLE_TIMEOUT_SECONDS,
      RESPONSE_IDLE_TIMEOUT_SECONDS,
    ]);

    // Unauthenticated POST: 401 without reading the body, so a dripping
    // sender is never waited on.
    calls.length = 0;
    bodyRead = false;
    expect((await post("{}")).status).toBe(401);
    expect(calls).toEqual([
      REQUEST_IDLE_TIMEOUT_SECONDS,
      RESPONSE_IDLE_TIMEOUT_SECONDS,
    ]);
    expect(bodyRead).toBe(false);

    // Oversized: rejected straight from the body phase.
    calls.length = 0;
    const oversized = await post("x".repeat(65 * 1024), {
      Authorization: bearerFor("local-owner"),
    });
    expect(oversized.status).toBe(413);
    expect(calls).toEqual([
      REQUEST_IDLE_TIMEOUT_SECONDS,
      BODY_IDLE_TIMEOUT_SECONDS,
      RESPONSE_IDLE_TIMEOUT_SECONDS,
    ]);
  });

  test("answers 401 to a /v1 request without Authorization, even with AUTH_MODE=none", async () => {
    const previous = process.env.AUTH_MODE;
    process.env.AUTH_MODE = "none";
    try {
      const app = createApiApp();
      const bare = await app.request("/v1");
      expect(bare.status).toBe(401);
      expect(
        apiErrorResponseSchema.parse(await bare.json()).error,
      ).toMatchObject({
        code: "UNAUTHORIZED",
        message: "Authentication is required",
        retryable: false,
        details: null,
      });
      // The same request with a key is served: the 401 is the missing header.
      const keyed = await app.request("/v1", {
        headers: { Authorization: bearerFor("owner-a") },
      });
      expect(keyed.status).toBe(200);
    } finally {
      if (previous === undefined) {
        delete process.env.AUTH_MODE;
      } else {
        process.env.AUTH_MODE = previous;
      }
    }
  });

  test("X-Owner-Id grants nothing: 401 alone, and never another owner's partition", async () => {
    const app = createApiApp();
    const forged = await app.request("/v1", {
      headers: { "X-Owner-Id": "owner-b" },
    });
    expect(forged.status).toBe(401);
    expect(await forged.text()).not.toContain("owner-b");
    const keyed = await app.request("/v1", {
      headers: { Authorization: bearerFor("owner-a"), "X-Owner-Id": "owner-b" },
    });
    expect(await keyed.json()).toEqual({ status: "ok", owner_id: "owner-a" });
  });

  test("AUTH_MODE=none with only X-Owner-Id reads and writes nothing of that owner", async () => {
    const previous = process.env.AUTH_MODE;
    process.env.AUTH_MODE = "none";
    try {
      const reached: string[] = [];
      const app = createApiApp({
        registerRoutes(router) {
          router.get("/sessions", (context) => {
            reached.push("read");
            return context.json({ ok: true });
          });
          router.post("/sessions/:id/echo", (context) => {
            reached.push("write");
            return context.json({ ok: true });
          });
        },
      });
      const headers = { "X-Owner-Id": "owner-b" };
      const read = await app.request("/v1/sessions", { headers });
      const write = await app.request("/v1/sessions/s-1/echo", {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: "{}",
      });
      expect(read.status).toBe(401);
      expect(write.status).toBe(401);
      expect(await read.text()).not.toContain("owner-b");
      expect(await write.text()).not.toContain("owner-b");
      expect(reached).toEqual([]);
    } finally {
      if (previous === undefined) {
        delete process.env.AUTH_MODE;
      } else {
        process.env.AUTH_MODE = previous;
      }
    }
  });

  test("accepts one bearer key and passes its owner to the handler", async () => {
    const plaintext = "csp_test_key";
    const expectedHash = hashApiKey(plaintext);
    let receivedHash: Uint8Array | undefined;
    const keyStore: ApiKeyStore = {
      async find(keyHash) {
        receivedHash = keyHash;
        return Buffer.from(keyHash).equals(Buffer.from(expectedHash))
          ? {
              id: "key-a",
              ownerId: "owner-a",
              workspaceId: null,
              kind: "personal" as const,
              createdByUserId: null,
              creatorRole: null,
              scopes: ["sessions:read" as const],
            }
          : null;
      },
    };
    const app = createApiApp({ keyStore });

    const accepted = await app.request("/v1", {
      headers: { Authorization: `Bearer ${plaintext}` },
    });
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toEqual({
      status: "ok",
      owner_id: "owner-a",
    });
    expect(
      (
        await app.request("/v1/", {
          headers: { Authorization: `Bearer ${plaintext}` },
        })
      ).status,
    ).toBe(200);
    expect(receivedHash).toEqual(expectedHash);
    expect(new TextDecoder().decode(receivedHash)).not.toContain(plaintext);

    const rejected = await app.request("/v1", {
      headers: { Authorization: "Bearer wrong" },
    });
    expect(rejected.status).toBe(401);
  });

  test("answers 503 when the key lookup cannot reach storage", async () => {
    const { logger, sink } = loggerWithMemory();
    const keyStore: ApiKeyStore = {
      async find() {
        // Shape of a DrizzleQueryError wrapping a pg connection failure.
        throw new Error("Failed query", {
          cause: Object.assign(new Error("connect ECONNREFUSED"), {
            code: "ECONNREFUSED",
          }),
        });
      },
    };
    const app = createApiApp({ keyStore, logger });
    const response = await app.request("/v1", {
      headers: { Authorization: "Bearer csp_any" },
    });
    expect(response.status).toBe(503);
    expect(apiErrorResponseSchema.parse(await response.json())).toMatchObject({
      error: {
        code: "BACKEND_UNAVAILABLE",
        retryable: true,
      },
    });
    expect(
      sink.records.find(
        (r) => r.message === "Storage unavailable during API request",
      ),
    ).toMatchObject({
      level: "warn",
      // Without a storagePressure there are no counts on the line.
      fields: {
        method: "GET",
        path: "/v1",
        route_template: "/v1",
        cause: "connection_lost",
        sqlstate: null,
        metric: "storage_unavailable_total",
        value: 1,
      },
    });
    expect(sink.records.some((record) => record.level === "error")).toBe(false);
  });

  // Put into every error's text and parameters: none of it may reach the log.
  const leak = "leak-marker-q7w2";
  const pressure = () => ({
    pool_waiting: 3,
    pool_total: 8,
    pool_idle: 0,
    heartbeat_waiting: 5,
  });
  test.each([
    [
      "pg socket drop",
      new Error(`Connection terminated unexpectedly ${leak}`),
      "connection_lost",
      null,
    ],
    [
      "pg connect timeout",
      new Error(`timeout expired ${leak}`),
      "pool_wait",
      null,
    ],
    [
      "pg-pool acquisition timeout on a saturated pool",
      new Error(`timeout exceeded when trying to connect ${leak}`),
      "pool_wait",
      null,
    ],
    [
      "pg-pool timeout wrapping a socket error",
      new Error(`Connection terminated due to connection timeout ${leak}`, {
        cause: Object.assign(new Error(`timeout ${leak}`), {
          code: "ETIMEDOUT",
        }),
      }),
      "pool_wait",
      null,
    ],
    [
      "pool line that let nobody in for 5 s",
      new ConnectionLineStalledError(),
      "line_stalled",
      null,
    ],
    [
      "request deadline",
      new RequestDeadlineExceededError(),
      "request_deadline",
      null,
    ],
    [
      "SQLSTATE 57P01",
      Object.assign(new Error(`terminating ${leak}`), {
        code: "57P01",
        detail: leak,
      }),
      "sqlstate",
      "57P01",
    ],
    [
      "SQLSTATE 53300 too many connections",
      Object.assign(new Error(`too many connections ${leak}`), {
        code: "53300",
      }),
      "sqlstate",
      "53300",
    ],
    [
      "SQLSTATE 57014 statement_timeout cancel",
      Object.assign(
        new Error(`canceling statement due to statement timeout ${leak}`),
        { code: "57014", where: leak },
      ),
      "sqlstate",
      "57014",
    ],
    [
      "SQLSTATE 40P01 deadlock",
      Object.assign(new Error(`deadlock detected ${leak}`), { code: "40P01" }),
      "sqlstate",
      "40P01",
    ],
    [
      "SQLSTATE 55P03 lock_timeout",
      Object.assign(
        new Error(`canceling statement due to lock timeout ${leak}`),
        { code: "55P03" },
      ),
      "sqlstate",
      "55P03",
    ],
    [
      "SQLSTATE 40001 serialization failure",
      Object.assign(new Error(`could not serialize access ${leak}`), {
        code: "40001",
      }),
      "sqlstate",
      "40001",
    ],
    [
      "08006 connection failure",
      Object.assign(new Error(`connection failure ${leak}`), {
        code: "08006",
      }),
      "connection_lost",
      "08006",
    ],
    [
      "pg client query_timeout",
      new Error(`Query read timeout ${leak}`),
      "read_timeout",
      null,
    ],
    [
      "database host that stopped resolving",
      Object.assign(new Error(`getaddrinfo ENOTFOUND ${leak}`), {
        code: "ENOTFOUND",
      }),
      "connection_lost",
      null,
    ],
    [
      "network that went down",
      Object.assign(new Error(`connect ENETDOWN ${leak}`), {
        code: "ENETDOWN",
      }),
      "connection_lost",
      null,
    ],
    [
      // Five capital letters like a SQLSTATE, but a socket code.
      "broken pipe",
      Object.assign(new Error(`write EPIPE ${leak}`), { code: "EPIPE" }),
      "connection_lost",
      null,
    ],
    [
      "statement queued behind an evicted client",
      new Error(
        `Client has encountered a connection error and is not queryable ${leak}`,
      ),
      "connection_lost",
      null,
    ],
    [
      "statement queued behind a closed client",
      new Error(`Client was closed and is not queryable ${leak}`),
      "connection_lost",
      null,
    ],
  ])(
    "maps a %s during key lookup to 503",
    async (_name, failure, cause, sqlstate) => {
      const { logger, sink } = loggerWithMemory();
      const keyStore: ApiKeyStore = {
        async find() {
          throw new Error(`Failed query: select $1 params: ${leak}`, {
            cause: failure,
          });
        },
      };
      const app = createApiApp({ keyStore, logger, storagePressure: pressure });
      const response = await app.request("/v1", {
        headers: { Authorization: "Bearer csp_any" },
      });
      expect(response.status).toBe(503);
      expect(response.headers.get("Retry-After")).toBe("1");
      const line = sink.records.find(
        (r) => r.message === "Storage unavailable during API request",
      );
      expect(line?.fields).toEqual({
        method: "GET",
        path: "/v1",
        route_template: "/v1",
        cause,
        sqlstate,
        // Who holds the key is not known before its lookup.
        line_rank: "person",
        pool_waiting: 3,
        pool_total: 8,
        pool_idle: 0,
        heartbeat_waiting: 5,
        metric: "storage_unavailable_total",
        value: 1,
      });
      expect(JSON.stringify(sink.records)).not.toContain(leak);
    },
  );

  test("keeps 500 for a key lookup failure that is not a storage outage", async () => {
    const { logger, sink } = loggerWithMemory();
    const keyStore: ApiKeyStore = {
      async find() {
        throw new Error("Failed query", {
          cause: Object.assign(new Error("relation does not exist"), {
            code: "42P01",
          }),
        });
      },
    };
    const app = createApiApp({ keyStore, logger });
    const response = await app.request("/v1", {
      headers: { Authorization: "Bearer csp_any" },
    });
    expect(response.status).toBe(500);
    expect(apiErrorResponseSchema.parse(await response.json())).toMatchObject({
      error: { code: "INTERNAL_ERROR", retryable: false },
    });
    expect(sink.records).toContainEqual(
      expect.objectContaining({ level: "error" }),
    );
  });
});

describe("API validation and errors", () => {
  test("logs every /v1 completion without request bodies or credentials", async () => {
    const { logger, sink } = loggerWithMemory();
    const app = createApiApp({
      logger,
      registerRoutes(router) {
        router.post("/sessions/:id/echo", async (context) => {
          await context.req.json();
          return context.json({ ok: true });
        });
      },
    });
    const secret = "sk-example-secret-value";
    const response = await app.request("/v1/sessions/session-actual-id/echo", {
      method: "POST",
      headers: {
        Authorization: bearerFor("local-owner"),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ message: secret }),
    });

    expect(response.status).toBe(200);
    const record = sink.records.find(
      ({ event }) => event === "api.request.completed",
    );
    expect(record).toMatchObject({
      message: "API request completed",
      request_id: response.headers.get("X-Request-Id"),
      fields: {
        operation: "api_request",
        outcome: "succeeded",
        reason_code: "none",
        route_template: "/v1/sessions/:id/echo",
        method: "POST",
        status: 200,
        duration_ms: expect.any(Number),
      },
    });
    const logged = JSON.stringify(record);
    expect(logged).not.toContain("session-actual-id");
    expect(logged).not.toContain(secret);
    expect(logged).not.toContain(bearerFor("local-owner").slice(7));
  });

  test("logs a worker route's completion only when it is a 5xx", async () => {
    const { logger, sink } = loggerWithMemory();
    const app = createApiApp({
      logger,
      registerInternalRoutes(router) {
        router.post("/worker/ok", (context) => context.json({ ok: true }));
        router.post("/worker/heartbeat", () => {
          throw Object.assign(new Error("canceling statement"), {
            code: "55P03",
          });
        });
      },
    });

    expect(
      (await app.request("/internal/worker/ok", { method: "POST" })).status,
    ).toBe(200);
    expect(
      (await app.request("/internal/worker/heartbeat", { method: "POST" }))
        .status,
    ).toBe(503);

    const completions = sink.records.filter(
      ({ event }) => event === "api.request.completed",
    );
    expect(
      sink.records.find(
        (r) => r.message === "Storage unavailable during API request",
      )?.fields,
    ).toMatchObject({ sqlstate: "55P03" });
    expect(completions).toHaveLength(1);
    expect(completions[0]).toMatchObject({
      fields: {
        outcome: "server_error",
        reason_code: "http_503",
        route_template: "/internal/worker/heartbeat",
        status: 503,
      },
    });
  });

  test("rejects unknown request fields through the contracts schema", async () => {
    const app = createApiApp({
      registerRoutes(router) {
        router.post("/echo", async (context) => {
          await parseJsonBody(context, postSessionMessageRequestSchema);
          return jsonWithSchema(context, healthResponseSchema, {
            status: "ok",
          });
        });
      },
    });
    const response = await app.request("/v1/echo", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: bearerFor("local-owner"),
      },
      body: JSON.stringify({ message: "hello", unexpected: true }),
    });
    expect(response.status).toBe(400);
    expect(response.headers.get("X-Request-Id")).toHaveLength(36);
    expect(
      apiErrorResponseSchema.safeParse(await response.json()).success,
    ).toBe(true);

    const oversized = await app.request("/v1/echo", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: bearerFor("local-owner"),
      },
      body: JSON.stringify({ message: "x".repeat(65 * 1024) }),
    });
    expect(oversized.status).toBe(413);
    expect(
      apiErrorResponseSchema.parse(await oversized.json()).error.code,
    ).toBe("PAYLOAD_TOO_LARGE");
  });

  test("returns a stable 500 without exposing an error or stack", async () => {
    const app = createApiApp({
      registerRoutes(router) {
        router.get("/explode", () => {
          throw new Error("sensitive implementation detail");
        });
      },
    });
    const response = await app.request("/v1/explode", {
      headers: { Authorization: bearerFor("local-owner") },
    });
    const text = await response.text();
    expect(response.status).toBe(500);
    expect(apiErrorResponseSchema.safeParse(JSON.parse(text)).success).toBe(
      true,
    );
    expect(text).not.toContain("sensitive implementation detail");
    expect(text).not.toContain("app.test.ts");
  });

  test("[보안] no cache may keep an error, whichever way it was answered, and no other answer changes", async () => {
    const app = createApiApp({
      registerRoutes(router) {
        router.get("/explode", () => {
          throw new Error("sensitive implementation detail");
        });
        router.get("/away", () => {
          throw new SessionServiceError("BACKEND_UNAVAILABLE", "away");
        });
        // An answer a route builds itself, as the ones that proxy another do.
        router.get("/report.csv", (context) => {
          const status = Number(context.req.query("status"));
          return new Response("", {
            status,
            headers: { "Cache-Control": "public, max-age=60" },
          });
        });
      },
      registerPublicRoutes(router) {
        router.post("/auth/reset", ingestThenStopClock, async (context) => {
          await parseJsonBody(context, postSessionMessageRequestSchema);
          return context.body(null, 204);
        });
      },
      registerInternalRoutes() {},
    });
    const headers = { Authorization: bearerFor("local-owner") };
    const seen: [string, number, string | null][] = [];
    for (const [path, init] of [
      ["/v1/explode", { headers }],
      ["/v1/away", { headers }],
      ["/v1/nope", { headers }],
      ["/v1/nope", {}],
      ["/v1/auth/reset", { method: "POST", body: "{}" }],
      ["/internal/nope", {}],
      ["/nope.csv", {}],
      ["/readyz", {}],
      ["/v1/report.csv?status=404", { headers }],
      ["/v1/report.csv?status=200", { headers }],
      ["/v1/report.csv?status=304", { headers }],
      ["/v1", { headers }],
    ] as const) {
      const { status, headers: answered } = await app.request(path, init);
      seen.push([path, status, answered.get("Cache-Control")]);
    }
    expect(seen).toEqual([
      ["/v1/explode", 500, "no-store"],
      ["/v1/away", 503, "no-store"],
      ["/v1/nope", 404, "no-store"],
      ["/v1/nope", 401, "no-store"],
      ["/v1/auth/reset", 400, "no-store"],
      ["/internal/nope", 404, "no-store"],
      ["/nope.csv", 404, "no-store"],
      ["/readyz", 503, "no-store"],
      ["/v1/report.csv?status=404", 404, "no-store"],
      ["/v1/report.csv?status=200", 200, "public, max-age=60"],
      ["/v1/report.csv?status=304", 304, "public, max-age=60"],
      ["/v1", 200, null],
    ]);
  });

  test("limits that cannot be read answer a retryable 503 that names the setting", async () => {
    const app = createApiApp({
      registerRoutes(router) {
        router.get("/blocked", () => {
          throw new InstallationConfigUnavailableError("storage_limit_bytes");
        });
        router.get("/stale", () => {
          throw new InstallationConfigUnavailableError(null);
        });
      },
    });
    const blocked = await app.request("/v1/blocked", {
      headers: { Authorization: bearerFor("local-owner") },
    });
    expect(blocked.status).toBe(503);
    const { error } = apiErrorResponseSchema.parse(await blocked.json());
    expect(error).toMatchObject({
      code: "BACKEND_UNAVAILABLE",
      retryable: true,
    });
    expect(error.message).toContain("storage_limit_bytes");
    const stale = await app.request("/v1/stale", {
      headers: { Authorization: bearerFor("local-owner") },
    });
    expect(stale.status).toBe(503);
    expect(apiErrorResponseSchema.parse(await stale.json()).error.message).toBe(
      "the installation settings could not be read",
    );
  });

  test.each([
    ["no_answer", true],
    ["no_credentials", true],
    ["key_disabled", false],
    ["no_permission", false],
  ] as const)(
    "[보안] a key service that says %s answers a 503 that names the key service and not why, retryable: %p",
    async (reason, retryable) => {
      const { logger, sink } = loggerWithMemory();
      const app = createApiApp({
        logger,
        registerRoutes(router) {
          router.get("/stored", () => {
            throw new KeyServiceError(reason);
          });
        },
      });
      const response = await app.request("/v1/stored", {
        headers: { Authorization: bearerFor("local-owner") },
      });
      expect(response.status).toBe(503);
      const { request_id: _, ...error } = apiErrorResponseSchema.parse(
        await response.json(),
      ).error;
      expect(error).toEqual({
        code: "BACKEND_UNAVAILABLE",
        message:
          "A stored credential could not be opened or kept: the key service cannot be used",
        retryable,
        details: { reason_code: "key_service" },
      });
      const logged = sink.records.find(({ level }) => level === "warn");
      expect(JSON.stringify(logged)).toContain(reason);
    },
  );

  test("an unwrapped AuthorizationUndecidedError answers the storage 503 and logs the storage warning", async () => {
    const { logger, sink } = loggerWithMemory();
    const app = createApiApp({
      logger,
      registerRoutes(router) {
        router.get("/undecided", () => {
          throw new AuthorizationUndecidedError(
            Object.assign(new Error("terminating connection"), {
              code: "57P01",
            }),
          );
        });
      },
    });
    const response = await app.request("/v1/undecided", {
      headers: { Authorization: bearerFor("local-owner") },
    });
    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe("1");
    expect(apiErrorResponseSchema.parse(await response.json())).toMatchObject({
      error: {
        code: "BACKEND_UNAVAILABLE",
        message: "Storage is unavailable, retry later",
        retryable: true,
      },
    });
    expect(
      sink.records.find(
        (r) => r.message === "Storage unavailable during API request",
      ),
    ).toMatchObject({
      level: "warn",
      fields: {
        method: "GET",
        path: "/v1/undecided",
        cause: "sqlstate",
        sqlstate: "57P01",
      },
    });
  });

  test("a service refusal with no storage cause logs no storage warning", async () => {
    const { logger, sink } = loggerWithMemory();
    const app = createApiApp({
      logger,
      registerRoutes(router) {
        router.get("/refused", () => {
          throw new SessionServiceError("NOT_FOUND", "gone");
        });
      },
    });
    const response = await app.request("/v1/refused", {
      headers: { Authorization: bearerFor("local-owner") },
    });
    expect(response.status).toBe(404);
    expect(
      sink.records.some(
        (r) => r.message === "Storage unavailable during API request",
      ),
    ).toBe(false);
  });

  test("validates responses before serializing them", async () => {
    const app = createApiApp({
      registerRoutes(router) {
        router.get("/invalid-response", (context) =>
          jsonWithSchema(context, healthResponseSchema, {
            status: "wrong",
          } as never),
        );
      },
    });
    const response = await app.request("/v1/invalid-response", {
      headers: { Authorization: bearerFor("local-owner") },
    });
    expect(response.status).toBe(500);
    expect(
      apiErrorResponseSchema.safeParse(await response.json()).success,
    ).toBe(true);
  });
});

describe("web console (WEB_DIST_DIR)", () => {
  async function withDist(
    run: (
      app: ReturnType<typeof createApiApp>,
      sink: MemoryLogSink,
    ) => Promise<void>,
  ) {
    const { logger, sink } = loggerWithMemory();
    const parent = await mkdtemp(join(tmpdir(), "web-dist-"));
    const dist = join(parent, "dist");
    try {
      await mkdir(dist);
      await mkdir(join(dist, "assets"));
      await writeFile(
        join(dist, "index.html"),
        '<!doctype html><meta name="werft-build" content="1798628822152-2e034975"><title>web</title>',
      );
      await writeFile(join(dist, "assets", "index-abc.js"), "console.log(1)");
      await writeFile(join(dist, "assets", "app-def.js"), "console.log(2)");
      await writeFile(
        join(dist, "assets", "app-def.js.gz"),
        Bun.gzipSync("console.log(2)"),
      );
      await writeFile(join(dist, "favicon.svg"), "<svg/>");
      await writeFile(join(parent, "outside-web-dist.txt"), "secret");
      await run(createApiApp({ webDistDir: dist, logger }), sink);
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  }

  test("serves built files, hashed assets as immutable", async () => {
    await withDist(async (app) => {
      const asset = await app.request("/assets/index-abc.js");
      expect(asset.status).toBe(200);
      expect(await asset.text()).toBe("console.log(1)");
      expect(asset.headers.get("Content-Type")).toContain("javascript");
      expect(asset.headers.get("Cache-Control")).toBe(
        "public, max-age=31536000, immutable",
      );
      expect(asset.headers.get("X-Content-Type-Options")).toBe("nosniff");
      const icon = await app.request("/favicon.svg");
      expect(icon.headers.get("Cache-Control")).toBe("no-cache");
    });
  });

  test("names the console it serves on every /v1 answer, as the page does", async () => {
    await withDist(async (app) => {
      // Also a refused one: the page it reaches may be an old one.
      const answer = await app.request("/v1/nothing-here");
      expect(answer.status).toBe(401);
      const build = answer.headers.get(WEB_BUILD_HEADER_NAME);
      expect(build).toBe("1798628822152-2e034975");
      expect(await (await app.request("/")).text()).toContain(
        `<meta name="${WEB_BUILD_META_NAME}" content="${build}">`,
      );
    });
  });

  test("what follows /invite in a page's path is not logged", async () => {
    await withDist(async (app, sink) => {
      const value = crypto.randomUUID();
      expect((await app.request(`/invite/${value}`)).status).toBe(200);
      expect((await app.request("/v1/nothing-here")).status).toBe(401);
      expect(sink.records).not.toBeEmpty();
      expect(JSON.stringify(sink.records)).not.toContain(value);
    });
  });

  test("sends a file's gzip copy only to a request that takes gzip, and tells caches the two apart", async () => {
    await withDist(async (app) => {
      const get = (encoding?: string) =>
        app.request("/assets/app-def.js", {
          headers:
            encoding === undefined ? {} : { "Accept-Encoding": encoding },
        });
      for (const encoding of ["gzip", "br;q=1.0, gzip;q=0.8, *;q=0.1"]) {
        const zipped = await get(encoding);
        expect(zipped.headers.get("Content-Encoding")).toBe("gzip");
        expect(zipped.headers.get("Vary")).toBe("Accept-Encoding");
        expect(zipped.headers.get("Content-Type")).toContain("javascript");
        expect(zipped.headers.get("Cache-Control")).toContain("immutable");
        const body = Bun.gunzipSync(await zipped.arrayBuffer());
        expect(new TextDecoder().decode(body)).toBe("console.log(2)");
      }
      for (const encoding of [undefined, "identity", "br", "gzip;q=0"]) {
        const plain = await get(encoding);
        expect(plain.headers.get("Content-Encoding")).toBeNull();
        expect(plain.headers.get("Vary")).toBe("Accept-Encoding");
        expect(plain.headers.get("Content-Type")).toContain("javascript");
        expect(await plain.text()).toBe("console.log(2)");
      }
    });
  });

  test("answers any other page path with index.html under a strict CSP", async () => {
    await withDist(async (app) => {
      for (const path of ["/", "/login", "/bootstrap", "/sessions/abc"]) {
        const page = await app.request(path);
        expect(page.status).toBe(200);
        expect(await page.text()).toContain("<title>web</title>");
        expect(page.headers.get("Content-Type")).toBe(
          "text/html; charset=utf-8",
        );
        expect(page.headers.get("Cache-Control")).toBe("no-cache");
        const csp = page.headers.get("Content-Security-Policy") ?? "";
        expect(csp).toContain("script-src 'self'");
        expect(csp).toContain("frame-ancestors 'none'");
        expect(csp).not.toContain("unsafe-inline");
        // A member's photo comes from this origin too, never from Google's.
        expect(csp).toContain("img-src 'self' data:;");
        // The GitHub App manifest is a form POST to github.com, and only there.
        expect(csp).toContain("form-action 'self' https://github.com;");
      }
      // A callback's code must not ride out as the Referer of the page's
      // own asset requests before the app clears the address.
      const callback = await app.request(
        "/settings/workspace/mcp-servers/s1/callback?code=c1&state=s1",
      );
      expect(callback.headers.get("Referrer-Policy")).toBe("no-referrer");
      const asset = await app.request("/assets/index-abc.js");
      expect(asset.headers.get("Referrer-Policy")).toBe("same-origin");
      const head = await app.request("/login", { method: "HEAD" });
      expect(head.status).toBe(200);
    });
  });

  test("keeps the API's JSON 404 under /v1 and /internal", async () => {
    await withDist(async (app) => {
      for (const path of ["/v1/nope", "/internal/nope"]) {
        const response = await app.request(path, {
          headers: { Authorization: bearerFor("local-owner") },
        });
        expect(response.status).toBe(404);
        expect(response.headers.get("Content-Type")).toContain(
          "application/json",
        );
        expect(
          apiErrorResponseSchema.safeParse(await response.json()).success,
        ).toBe(true);
      }
    });
  });

  test("leaves /v1 behind its authentication", async () => {
    await withDist(async (app) => {
      const response = await app.request("/v1/nope");
      expect(response.status).toBe(401);
      expect(response.headers.get("Content-Type")).toContain(
        "application/json",
      );
    });
  });

  test("a missing hashed asset is a 404, not the page", async () => {
    await withDist(async (app) => {
      expect((await app.request("/assets/index-old.js")).status).toBe(404);
    });
  });

  test("never reads outside the directory", async () => {
    await withDist(async (app) => {
      for (const path of [
        "/../outside-web-dist.txt",
        "/%2e%2e/outside-web-dist.txt",
        "/assets/%2e%2e%2f%2e%2e%2foutside-web-dist.txt",
      ]) {
        const response = await app.request(path);
        expect(await response.text()).not.toContain("secret");
      }
    });
  });

  test("without WEB_DIST_DIR a page path is the JSON 404 it always was", async () => {
    const response = await createApiApp().request("/login");
    expect(response.status).toBe(404);
    expect(response.headers.get("Content-Type")).toContain("application/json");
  });
});

describe("a failed query in the log", () => {
  test("keeps its statement, class and SQLSTATE, never a parameter's value", async () => {
    const client = new PGlite();
    const db = drizzle(client);
    const planted = `planted-${crypto.randomUUID()}`;
    const { logger, sink } = loggerWithMemory();
    const app = createApiApp({
      logger,
      registerInternalRoutes: (router) => {
        router.post("/out-of-range", async () => {
          try {
            await db.execute(
              sql`select ${planted}::text, ${INT4_MAX + 1}::int4`,
            );
          } catch (error) {
            // Copied by hand into a field, and held as a field, as some
            // callers log it before it reaches the 500.
            logger.warn("Query failed", {
              error_message: (error as Error).message,
              failure: error,
            });
            throw error;
          }
          return new Response(null, { status: 204 });
        });
      },
    });
    try {
      const response = await app.request("/internal/out-of-range", {
        method: "POST",
      });
      expect(response.status).toBe(500);
      expect(JSON.stringify(sink.records)).not.toContain(planted);
      const failed = sink.records.find((record) => record.level === "error");
      expect(failed?.error).toMatchObject({
        kind: "DrizzleQueryError",
        source_code: "22003",
      });
      expect(failed?.error?.message).toStartWith(
        "Failed query: select $1::text, $2::int4",
      );
      expect(failed?.error?.message).toEndWith(`params: ${PARAMS_WITHHELD}`);
      const warned = sink.records.find((record) => record.level === "warn");
      expect(warned?.fields).toMatchObject({
        error_message: failed?.error?.message,
        failure: { kind: "DrizzleQueryError", source_code: "22003" },
      });
    } finally {
      await client.close();
    }
  });
});

describe("a failed query's parameters in every shape a log line takes", () => {
  async function failedQuery(params: string): Promise<Error> {
    const client = new PGlite();
    try {
      await drizzle(client).execute(
        sql`select ${params}::text, ${INT4_MAX + 1}::int4`,
      );
    } catch (error) {
      return error as Error;
    } finally {
      await client.close();
    }
    throw new Error("the query did not fail");
  }

  // Each case logs the failure its own way at debug, where the stack is
  // written too, and every line the sink got must be free of the parameters.
  const shapes: Record<
    string,
    (logger: StructuredLogger, error: Error) => void
  > = {
    "a message with text before it": (logger, error) =>
      logger.error("failed", {
        error: new Error(`could not be read: ${error.message}`),
      }),
    "String(error) in a field": (logger, error) =>
      logger.warn("failed", { rendered: String(error) }),
    "the log message itself": (logger, error) =>
      logger.error(`could not be read: ${error.message}`),
  };

  for (const [name, logIt] of Object.entries(shapes)) {
    test(`${name}: no value reaches a line`, async () => {
      const planted = [
        `planted-${crypto.randomUUID()}`,
        `planted-${crypto.randomUUID()}`,
      ];
      const error = await failedQuery(planted.join("\n"));
      const sink = new MemoryLogSink();
      logIt(new StructuredLogger({ sinks: [sink], level: "debug" }), error);

      expect(sink.records).not.toHaveLength(0);
      const lines = sink.records.map((record) => JSON.stringify(record));
      for (const line of lines) {
        for (const value of planted) expect(line).not.toContain(value);
      }
      // The statement stays, so the line is still a failed query's.
      expect(lines.join("\n")).toContain("Failed query: select $1::text");
      expect(lines.join("\n")).toContain(PARAMS_WITHHELD);
    });
  }

  test("a debug stack is written, and carries no value", async () => {
    const planted = `planted-${crypto.randomUUID()}\nplanted-${crypto.randomUUID()}`;
    const error = await failedQuery(planted);
    const sink = new MemoryLogSink();
    new StructuredLogger({ sinks: [sink], level: "debug" }).error("failed", {
      error,
    });

    const stack = sink.records[0]?.error?.stack ?? "";
    expect(stack).toContain("Failed query: select $1::text");
    for (const value of planted.split("\n")) {
      expect(stack).not.toContain(value);
    }
  });
});
