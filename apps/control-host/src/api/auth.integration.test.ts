import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  authMeResponseSchema,
  bootstrapResponseSchema,
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  createSessionResponseSchema,
  loginResponseSchema,
  SESSION_SCOPE_VALUES,
  WEB_SESSION_COOKIE_NAME,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  createPostgresSessionControl,
  createPostgresSessionReader,
  createPostgresSessionUnitOfWork,
  memberships,
  receipts,
  setupLinks,
  users,
  webSessions,
} from "@werft-ai/db";
import {
  type LogRecord,
  MemoryLogSink,
  StructuredLogger,
} from "@werft-ai/observability";
import {
  createAuthorizationPolicy,
  createSessionService,
} from "@werft-ai/platform";
import { createTempDatabase, type TempDatabase } from "@werft-ai/testkit";
import { eq, type SQL, sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { testCatalog } from "../testing/catalog.ts";
import {
  allowRepositories,
  releaseIn,
  sessionReleases,
} from "../testing/releases.ts";
import {
  issueTestSetupToken as issueSetupToken,
  liveSetupToken,
} from "../testing/setup-link.ts";
import { createApiApp } from "./app.ts";
import {
  DatabaseIdentityStore,
  hashWebSessionToken,
  WEB_SESSIONS_PER_USER,
} from "./auth.ts";
import { MemoryAuthAttemptStore } from "./auth-attempts.ts";
import { DatabaseApiKeyStore, issueApiKey } from "./keys.ts";
import { PasswordChecks } from "./password-checks.ts";
import {
  registerAuthRoutes,
  registerPublicAuthRoutes,
} from "./routes/access-control/auth.ts";
import { registerEventRoutes } from "./routes/sessions/events.ts";
import { registerSessionRoutes } from "./routes/sessions/sessions.ts";

const integration = process.env.QUEUE_DATABASE_URL ? describe : describe.skip;

const PASSWORD = "an adequately long password";
const WRONG = "an adequately wrong password";
const KEEPALIVE_MS = 300;

// Keeps records as MemoryLogSink does, and lets a test wait for one.
class WaitableLogSink extends MemoryLogSink {
  private wake: (() => void) | undefined;

  override write(record: LogRecord): void {
    super.write(record);
    this.wake?.();
  }

  async until(enough: () => boolean): Promise<void> {
    while (!enough()) {
      await new Promise<void>((resolve) => {
        this.wake = resolve;
      });
    }
  }
}

integration("auth API on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;
  let app: ReturnType<typeof createApiApp>;
  let apiKey: string;
  let now = Date.now();
  const sink = new WaitableLogSink();

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "auth" });
    pool = new Pool({ connectionString: database.url, max: 8 });
    db = drizzle(pool, { schema });
    const keys = new DatabaseApiKeyStore(db);
    apiKey = (
      await issueApiKey(keys, {
        ownerId: "key-owner",
        scopes: [...SESSION_SCOPE_VALUES],
      })
    ).plaintext;
    const identity = new DatabaseIdentityStore(db);
    const logger = new StructuredLogger({ sinks: [sink] });
    const auth = {
      identity,
      passwords: new PasswordChecks({
        store: new MemoryAuthAttemptStore({ now: () => now }),
      }),
      logger,
    };
    const catalog = testCatalog({
      repositories: {
        "sample-app": {
          url: "https://example.invalid/app.git",
          branch: "main",
          auth: { kind: "github_app", registered: true } as const,
        },
      },
    });
    const sessions = createSessionService({
      place: { observe: async () => {} },
      limits: {
        queuedInputLimitPerSession: 1_000,
        storageLimitBytes: 1e15,
        sessionCostLimitUsd: 1_000,
        sessionTokenLimit: null,
      },
      authorization: createAuthorizationPolicy({
        identity: schema.createDatabaseIdentityReader(db),
        agents: schema.createDatabaseAgentAuthority(db),
        credentials: schema.createPostgresCredentialBindingStore(db),
        sessions: schema.createPostgresSessionShareStore(db),
      }),
      inputs: createPostgresSessionUnitOfWork(db),
      controls: createPostgresSessionControl(db),
      reader: createPostgresSessionReader(db),
      catalog,
      releases: sessionReleases(db, catalog),
    });
    app = createApiApp({
      authMode: "api-key",
      logger,
      keyStore: keys,
      identity,
      registerPublicRoutes: (router) => registerPublicAuthRoutes(router, auth),
      registerRoutes: (router) => {
        registerAuthRoutes(router, auth);
        registerSessionRoutes(router, sessions);
        registerEventRoutes(router, sessions, {
          // No NOTIFY source here: a wait lasts until the stream ends.
          wakeup: {
            wait: (_, signal) =>
              new Promise((resolve) =>
                signal.addEventListener("abort", () => resolve(), {
                  once: true,
                }),
              ),
          },
          keepaliveMs: KEEPALIVE_MS,
          logger,
        });
      },
    });
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    await database?.drop();
  });

  const json = (path: string, body: unknown, headers: HeadersInit = {}) =>
    app.request(path, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  const bootstrapBody = {
    email: "Owner@Example.com",
    password: PASSWORD,
    display_name: "Owner",
    workspace_name: "Acme",
    workspace_slug: "acme",
  };
  const login = (password = PASSWORD) =>
    json(
      "/v1/auth/login",
      { email: "owner@example.com", password },
      { "X-Requested-With": "werft-web" },
    );
  const cookieOf = (response: Response) =>
    (response.headers.get("Set-Cookie") ?? "").split(";")[0] ?? "";
  // The release is made once the workspace exists (first session below).
  const sessionBody = {
    agent_release_id: "",
    repository_id: "sample-app",
    message: "Inspect the failing unit test and propose a fix.",
  };

  let cookie = "";
  let workspaceId = "";
  let signedInId = "";

  // Adds a second admin once, so the workspace keeps a live admin while the
  // one these tests sign in as is demoted or disabled; returns that one's id.
  async function keepAnotherAdmin(): Promise<string> {
    if (signedInId !== "") return signedInId;
    const keeperId = crypto.randomUUID();
    await db.insert(users).values({
      id: keeperId,
      email: "keeper@example.com",
      passwordHash: null,
      displayName: "Keeper",
    });
    await db
      .insert(memberships)
      .values({ workspaceId, userId: keeperId, role: "admin" });
    const [signedIn] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, "owner@example.com"));
    if (!signedIn) throw new Error("no signed-in admin");
    signedInId = signedIn.id;
    return signedInId;
  }

  test("a link issued for one address refuses another with 403 and stays live", async () => {
    const issued = await issueSetupToken(
      new DatabaseIdentityStore(db),
      "owner@example.com",
    );
    if (issued === null) throw new Error("no link issued");
    const [row] = await db.select().from(setupLinks);
    expect(row?.email).toBe("owner@example.com");
    expect(row?.id).toMatch(/^[0-9a-f-]{36}$/);
    const other = await json("/v1/auth/bootstrap", {
      ...bootstrapBody,
      email: "someone@example.com",
      setup_token: issued,
    });
    expect(other.status).toBe(403);
    expect(await db.$count(users)).toBe(0);
    expect(await db.$count(setupLinks)).toBe(1);
    const check = await json("/v1/auth/setup-link/check", {
      setup_token: issued,
    });
    expect(check.status).toBe(204);
  });

  test("a setup link creates admin + workspace + membership once; reusing it is 401 and no new link is issued", async () => {
    const setupToken = await liveSetupToken(db);
    // Checking the link does not spend it.
    const check = await json("/v1/auth/setup-link/check", {
      setup_token: setupToken,
    });
    expect(check.status).toBe(204);
    const first = await json("/v1/auth/bootstrap", {
      ...bootstrapBody,
      setup_token: setupToken,
    });
    expect(first.status).toBe(201);
    const body = bootstrapResponseSchema.parse(await first.json());
    workspaceId = body.workspace.id;
    const [user] = await db.select().from(users);
    expect(user?.email).toBe("owner@example.com");
    expect(user?.passwordHash).toStartWith("$argon2id$");
    const [membership] = await db.select().from(memberships);
    expect(membership).toMatchObject({
      userId: body.user_id,
      workspaceId,
      role: "admin",
    });

    expect(await db.$count(setupLinks)).toBe(0);

    const second = await json("/v1/auth/bootstrap", {
      ...bootstrapBody,
      setup_token: setupToken,
    });
    expect(second.status).toBe(401);
    expect(await db.$count(users)).toBe(1);
    expect(await issueSetupToken(new DatabaseIdentityStore(db))).toBeNull();
    expect(await db.$count(setupLinks)).toBe(0);
  });

  test("the first workspace's first receipt names the setup link that made its admin", async () => {
    const written = await db
      .select()
      .from(receipts)
      .where(eq(receipts.ownerId, workspaceId));
    expect(written.map((r) => r.operation)).toEqual(["bootstrap_admin"]);
    const [user] = await db.select().from(users);
    expect(written[0]?.result).toMatchObject({
      user_id: user?.id,
      setup_link: {
        id: expect.stringMatching(/^[0-9a-f-]{36}$/),
        created_at: expect.any(String),
      },
    });
  });

  test("login sets the cookie, stores only the hash, and me reads it back", async () => {
    const response = await login();
    expect(response.status).toBe(200);
    const body = loginResponseSchema.parse(await response.json());
    expect(body.workspace_id).toBe(workspaceId);
    const header = response.headers.get("Set-Cookie") ?? "";
    expect(header).toContain("HttpOnly");
    expect(header).toContain("Secure");
    expect(header).toContain("SameSite=Lax");
    cookie = cookieOf(response);
    const token = cookie.slice(`${WEB_SESSION_COOKIE_NAME}=`.length);
    const [row] = await db.select().from(webSessions);
    expect(Buffer.from(row?.tokenHash ?? [])).toEqual(
      Buffer.from(hashWebSessionToken(token)),
    );
    // Expiry comes from the database clock, ~14 days out.
    const days =
      ((row?.expiresAt.getTime() ?? 0) - Date.now()) / (24 * 60 * 60 * 1000);
    expect(days).toBeGreaterThan(13.9);
    expect(days).toBeLessThan(14.1);

    const me = await app.request("/v1/auth/me", {
      headers: { Cookie: cookie },
    });
    expect(me.status).toBe(200);
    const view = authMeResponseSchema.parse(await me.json());
    expect(view.principal).toMatchObject({
      kind: "user",
      id: body.user_id,
      workspace_id: workspaceId,
      role: "admin",
    });
    expect(view.workspace?.slug).toBe("acme");
    expect(view.user?.email).toBe("owner@example.com");
  });

  test("wrong password is 401 with the same body as an unknown user", async () => {
    const wrong = await login(WRONG);
    const unknown = await json(
      "/v1/auth/login",
      {
        email: "ghost@example.com",
        password: PASSWORD,
      },
      { "X-Requested-With": "werft-web" },
    );
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect((await wrong.json()).error.message).toBe(
      (await unknown.json()).error.message,
    );
  });

  test("cookie-only POST /v1/sessions is 403 without the CSRF header, 201 with it; a key from before workspaces names no release", async () => {
    sessionBody.agent_release_id = await releaseIn(db, workspaceId);
    await allowRepositories(db, workspaceId, ["sample-app"]);
    const refused = await json("/v1/sessions", sessionBody, {
      Cookie: cookie,
      "Idempotency-Key": crypto.randomUUID(),
    });
    expect(refused.status).toBe(403);

    const allowed = await json("/v1/sessions", sessionBody, {
      Cookie: cookie,
      [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
      "Idempotency-Key": crypto.randomUUID(),
    });
    expect(allowed.status).toBe(201);
    const created = createSessionResponseSchema.parse(await allowed.json());
    const [row] = await db
      .select({ ownerId: schema.sessions.ownerId })
      .from(schema.sessions)
      .where(eq(schema.sessions.id, created.session_id));
    // The user's partition is the workspace.
    expect(row?.ownerId).toBe(workspaceId);

    const bearer = await json("/v1/sessions", sessionBody, {
      Authorization: `Bearer ${apiKey}`,
      "Idempotency-Key": crypto.randomUUID(),
    });
    expect(bearer.status).toBe(404);

    // The API key's session list is its own partition: the cookie's session
    // is not in it.
    const theirs = await app.request("/v1/sessions", {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    const ids = (await theirs.json()).items.map((s: { id: string }) => s.id);
    expect(ids).not.toContain(created.session_id);
  });

  test("bearer wins over a cookie and a wrong bearer is not rescued", async () => {
    const both = await app.request("/v1/auth/me", {
      headers: { Authorization: `Bearer ${apiKey}`, Cookie: cookie },
    });
    expect((await both.json()).principal).toMatchObject({
      kind: "api_key",
      owner_id: "key-owner",
    });
    const wrong = await app.request("/v1/auth/me", {
      headers: { Authorization: "Bearer csp_nope", Cookie: cookie },
    });
    expect(wrong.status).toBe(401);
  });

  test("sixth failed login in the window is 429", async () => {
    // Earlier tests recorded 1 failure for owner@example.com; four more.
    for (let i = 0; i < 4; i += 1) {
      expect((await login(WRONG)).status).toBe(401);
    }
    const sixth = await login(WRONG);
    expect(sixth.status).toBe(429);
    expect((await sixth.json()).error.code).toBe("RATE_LIMITED");
    now += 16 * 60 * 1000;
    expect((await login()).status).toBe(200);
  });

  test("a session idle past the renew window slides in the DB and in the cookie", async () => {
    const fresh = cookieOf(await login());
    const hash = hashWebSessionToken(
      fresh.slice(`${WEB_SESSION_COOKIE_NAME}=`.length),
    );
    await db
      .update(webSessions)
      .set({
        lastSeenAt: sql`clock_timestamp() - interval '2 hours'`,
        expiresAt: sql`clock_timestamp() + interval '1 day'`,
      })
      .where(eq(webSessions.tokenHash, hash));
    const me = await app.request("/v1/auth/me", { headers: { Cookie: fresh } });
    expect(me.status).toBe(200);
    const [row] = await db
      .select({ expiresAt: webSessions.expiresAt })
      .from(webSessions)
      .where(eq(webSessions.tokenHash, hash));
    const days =
      ((row?.expiresAt.getTime() ?? 0) - Date.now()) / (24 * 60 * 60 * 1000);
    expect(days).toBeGreaterThan(13.9);
    const reissued = me.headers.get("Set-Cookie") ?? "";
    expect(reissued.split(";")[0]).toBe(fresh);
    expect(reissued).toContain(`Expires=${row?.expiresAt.toUTCString()}`);
    // Just renewed: the next request writes nothing and sets nothing.
    const again = await app.request("/v1/auth/me", {
      headers: { Cookie: fresh },
    });
    expect(again.headers.get("Set-Cookie")).toBeNull();
  });

  test("an expired row is refused by the database clock; logout revokes", async () => {
    await db
      .update(webSessions)
      .set({ expiresAt: sql`clock_timestamp() - interval '1 second'` })
      .where(
        eq(
          webSessions.tokenHash,
          hashWebSessionToken(
            cookie.slice(`${WEB_SESSION_COOKIE_NAME}=`.length),
          ),
        ),
      );
    const expired = await app.request("/v1/auth/me", {
      headers: { Cookie: cookie },
    });
    expect(expired.status).toBe(401);

    const fresh = cookieOf(await login());
    const logout = await app.request("/v1/auth/logout", {
      method: "POST",
      headers: { Cookie: fresh, [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE },
    });
    expect(logout.status).toBe(204);
    const [row] = await db
      .select({ revokedAt: webSessions.revokedAt })
      .from(webSessions)
      .where(
        eq(
          webSessions.tokenHash,
          hashWebSessionToken(
            fresh.slice(`${WEB_SESSION_COOKIE_NAME}=`.length),
          ),
        ),
      );
    expect(row?.revokedAt).not.toBeNull();
    expect(
      (await app.request("/v1/auth/me", { headers: { Cookie: fresh } })).status,
    ).toBe(401);
  });

  test("login prunes expired and revoked rows and keeps at most WEB_SESSIONS_PER_USER live", async () => {
    // The previous test left one expired and one revoked row behind.
    const before = await db.$count(webSessions);
    expect(before).toBeGreaterThanOrEqual(2);
    const cookies: string[] = [];
    for (let i = 0; i < WEB_SESSIONS_PER_USER + 3; i += 1) {
      cookies.push(cookieOf(await login()));
    }
    const rows = await db
      .select({
        revokedAt: webSessions.revokedAt,
        live: sql<boolean>`${webSessions.expiresAt} > clock_timestamp()`,
      })
      .from(webSessions);
    expect(rows).toHaveLength(WEB_SESSIONS_PER_USER);
    expect(rows.every((row) => row.revokedAt === null && row.live)).toBe(true);
    const status = async (value: string) =>
      (await app.request("/v1/auth/me", { headers: { Cookie: value } })).status;
    expect(await status(cookies[0] ?? "")).toBe(401);
    expect(await status(cookies[2] ?? "")).toBe(401);
    expect(await status(cookies[3] ?? "")).toBe(200);
    expect(await status(cookies.at(-1) ?? "")).toBe(200);

    // A login whose row would sort oldest (it waited longest for the user
    // lock) still keeps the session it hands out.
    await db
      .update(webSessions)
      .set({ createdAt: sql`clock_timestamp() + interval '1 hour'` });
    const late = cookieOf(await login());
    expect(await status(late)).toBe(200);
    expect(await db.$count(webSessions)).toBe(WEB_SESSIONS_PER_USER);
  });

  // A cookie-opened stream, read up to its first frame so it is live.
  async function cookieStream(value: string) {
    const created = await json("/v1/sessions", sessionBody, {
      Cookie: value,
      [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
      "Idempotency-Key": crypto.randomUUID(),
    });
    expect(created.status).toBe(201);
    const { session_id } = createSessionResponseSchema.parse(
      await created.json(),
    );
    const response = await app.request(`/v1/sessions/${session_id}/events`, {
      headers: { Cookie: value },
    });
    expect(response.status).toBe(200);
    const reader = response.body?.getReader();
    if (!reader) throw new Error("no body");
    expect((await reader.read()).done).toBe(false);
    return reader;
  }

  // Resolves with the milliseconds from `since` to the end of the stream.
  async function endOf(
    reader: ReadableStreamDefaultReader<Uint8Array>,
    since: number,
  ): Promise<number> {
    for (;;) {
      const chunk = await Promise.race([
        reader.read(),
        Bun.sleep(5_000).then(() => ({ done: false, value: undefined })),
      ]);
      if (chunk.value === undefined && !chunk.done) throw new Error("hung");
      if (chunk.done) return Date.now() - since;
    }
  }

  test("a cookie stream ends within one keepalive of a role change or a logout elsewhere", async () => {
    const id = await keepAnotherAdmin();
    const setRole = (role: "admin" | "member") =>
      db.update(memberships).set({ role }).where(eq(memberships.userId, id));
    const value = cookieOf(await login());
    const demoted = await cookieStream(value);
    await setRole("member");
    const demotedAt = Date.now();
    // The re-check runs every half interval, so one interval is the bound.
    expect(await endOf(demoted, demotedAt)).toBeLessThan(KEEPALIVE_MS + 50);
    await setRole("admin");

    const loggedOut = await cookieStream(value);
    const logout = await app.request("/v1/auth/logout", {
      method: "POST",
      headers: { Cookie: value, [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE },
    });
    expect(logout.status).toBe(204);
    const loggedOutAt = Date.now();
    expect(await endOf(loggedOut, loggedOutAt)).toBeLessThan(KEEPALIVE_MS + 50);
    // The watchdog ends the response first; the record is written once the
    // stream loop leaves what it was awaiting, and a read of the next page
    // has no deadline of its own. So the test waits for the records
    // themselves, and the test's timeout is what fails a close never logged.
    const revoked = () =>
      sink.records.filter(
        (record) =>
          record.message === "SSE stream closed" &&
          record.fields?.reason === "credential_revoked",
      );
    await sink.until(() => revoked().length >= 2);
    expect(revoked()).toHaveLength(2);
  }, 15_000);

  test("a disabled user or membership cannot log in and its cookie stops working", async () => {
    const me = async (value: string) =>
      (await app.request("/v1/auth/me", { headers: { Cookie: value } })).status;
    const id = await keepAnotherAdmin();
    for (const setDisabledAt of [
      (disabledAt: SQL | null) =>
        db.update(users).set({ disabledAt }).where(eq(users.id, id)),
      (disabledAt: SQL | null) =>
        db
          .update(memberships)
          .set({ disabledAt })
          .where(eq(memberships.userId, id)),
    ]) {
      const value = cookieOf(await login());
      expect(await me(value)).toBe(200);
      await setDisabledAt(sql`clock_timestamp()`);
      expect((await login()).status).toBe(401);
      expect(await me(value)).toBe(401);
      await setDisabledAt(null);
      expect(await me(value)).toBe(200);
    }
  });
});
