import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  bootstrapResponseSchema,
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  LOGIN_FLOW_COOKIE_NAME,
  LOGIN_FLOW_TTL_MINUTES,
  parseSessionId,
  providerLoginCallbackResponseSchema,
  startProviderLoginResponseSchema,
  WEB_SESSION_COOKIE_NAME,
} from "@werft-ai/contracts";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db";
import { seedLoginProvider } from "@werft-ai/db/testing/login-provider";
import {
  createAuthorizationPolicy,
  createConversationHidingService,
  derivedSecretKey,
  SecretKey,
} from "@werft-ai/platform";
import {
  type MockOidcClaims,
  type MockOidcServer,
  startMockOidcServer,
} from "@werft-ai/testkit/fakes/oidc";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { liveSetupToken } from "../testing/setup-link.ts";
import { hashWebSessionToken } from "./auth.ts";
import { GOOGLE_ISSUER } from "./oidc/index.ts";
import { PasswordChecks } from "./password-checks.ts";
import { createProviderLogin } from "./provider-login.ts";
import { recordRouteErrors } from "./route-error-coverage.ts";
import {
  registerAuthRoutes,
  registerPublicAuthRoutes,
} from "./routes/access-control/auth.ts";

// Signing in again to hand the primary owner role on, over the real stores
// and policy: a refusal is checked by what the database still says.

const createApiApp = recordRouteErrors("reauth.test.ts");

// Made per run: nothing here is a value anyone could use elsewhere.
const made = () => randomBytes(24).toString("base64url");
const PAT_WORD = made();
const CLIENT_ID = "client-id.apps.example";
const CLIENT_KEY = made();
const KEY = SecretKey.fromHex(randomBytes(32).toString("hex"), "test");
const BROWSER = { [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE };
const START = "/v1/auth/me/reauth/start";
const PAT = "pat@example.com";
const SAM = "sam@example.com";

const nowSeconds = () => Math.floor(Date.now() / 1000);
const samAt = (sub: string): MockOidcClaims => ({ sub, email: SAM });
const SAM_AT_A = samAt("sam-at-a");
const SAM_AT_B = samAt("sam-at-b");

type Provider = { id: string; idp: MockOidcServer };
type Init = { body?: unknown; cookies?: string[] };

let client: PGlite;
let db: Database;
let app: ReturnType<typeof createApiApp>;
let providers: ReturnType<typeof createProviderLogin>;
let loginMethods: ReturnType<typeof schema.createPostgresLoginMethodStore>;
let a: Provider;
let b: Provider;
let workspaceId = "";
/** Signed in with a password. */
let pat = { id: "", session: "" };
/** Signed in with a provider alone, an admin like Pat. */
let sam = { id: "", session: "" };
/** Moves the clock of the server the flows run on. */
let clockAheadMs = 0;

const request = (method: string, path: string, init: Init = {}) =>
  app.request(path, {
    method,
    headers: {
      ...BROWSER,
      ...(init.body === undefined
        ? {}
        : { "Content-Type": "application/json" }),
      ...(init.cookies ? { Cookie: init.cookies.join("; ") } : {}),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });

const cookieOf = (response: Response, name: string) =>
  response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0] ?? "")
    .find((cookie) => cookie.startsWith(`${name}=`) && !cookie.endsWith("=")) ??
  "";

const refusalOf = async (response: Response) => {
  const { error } = await response.json();
  return {
    status: response.status,
    code: error.code,
    reason: error.details?.reason_code,
  };
};

/** What the provider sends the browser back with, for a started flow. */
async function answered(
  response: Response,
  provider: Provider,
  claims: MockOidcClaims,
) {
  expect(response.status).toBe(200);
  const flowCookie = cookieOf(response, LOGIN_FLOW_COOKIE_NAME);
  const { authorization_url } = startProviderLoginResponseSchema.parse(
    await response.json(),
  );
  const back = await provider.idp.authorize(authorization_url, claims);
  return (cookies: string[]) =>
    request("POST", "/v1/auth/oidc/callback", {
      body: { provider_id: provider.id, ...back },
      cookies: [flowCookie, ...cookies],
    });
}

const transferTo = (userId: string) => ({
  action: { kind: "transfer_primary_owner", user_id: userId },
});
const ask = (session: string, userId: string) =>
  request("POST", START, { body: transferTo(userId), cookies: [session] });

/**
 * A flow of this session, opened past the route, which refuses the transfer:
 * what the callback does with one stays under test.
 */
async function start(session: string, userId: string) {
  const tokenHash = hashWebSessionToken(
    session.slice(session.indexOf("=") + 1),
  );
  const [row] = await db
    .select({
      sessionId: schema.webSessions.id,
      userId: schema.webSessions.userId,
    })
    .from(schema.webSessions)
    .where(eq(schema.webSessions.tokenHash, tokenHash));
  if (!row) throw new Error("no such session");
  const method = await loginMethods.reauthMethod(row);
  if (method?.kind !== "provider") throw new Error("no provider to ask");
  const flow = await providers.startReauth({
    ...row,
    providerId: method.providerId,
    action: { kind: "transfer_primary_owner", user_id: userId },
  });
  return Response.json(
    { authorization_url: flow.authorizationUrl },
    {
      headers: {
        "Set-Cookie": `${LOGIN_FLOW_COOKIE_NAME}=${flow.cookieValue}`,
      },
    },
  );
}

/** Sam asks to hand the role to Pat and comes back as `claims`. */
const samReturns = async (claims: MockOidcClaims, provider = a) =>
  (await answered(await start(sam.session, pat.id), provider, claims))([
    sam.session,
  ]);

const signIn = async (provider: Provider, claims: MockOidcClaims) => {
  const finish = await answered(
    await request("POST", `/v1/auth/providers/${provider.id}/start`),
    provider,
    claims,
  );
  const response = await finish([]);
  expect(response.status).toBe(200);
  return cookieOf(response, WEB_SESSION_COOKIE_NAME);
};

const primaryOwner = async () =>
  (
    await db
      .select({ id: schema.workspaces.primaryOwnerUserId })
      .from(schema.workspaces)
      .where(eq(schema.workspaces.id, workspaceId))
  )[0]?.id;
const transfers = () =>
  db.$count(
    schema.receipts,
    eq(schema.receipts.operation, "transfer_primary_owner"),
  );
const nameOwner = (email: string) =>
  schema.setPrimaryOwnerAsOperator(db, { email, receiptId: randomUUID() });

/** Runs a refusal and checks that the role did not move. */
async function expectNothingMoved(run: () => Response | Promise<Response>) {
  const [owner, before] = [await primaryOwner(), await transfers()];
  const refused = await refusalOf(await run());
  expect(await primaryOwner()).toBe(owner);
  expect(await transfers()).toBe(before);
  return refused;
}

async function inviteAdmin(email: string) {
  const token = made();
  await db.insert(schema.invites).values({
    id: randomUUID(),
    workspaceId,
    email,
    role: "admin",
    tokenHash: hashWebSessionToken(token),
    invitedBy: pat.id,
    expiresAt: new Date(Date.now() + 60_000),
  });
  return token;
}

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  const identity = new schema.DatabaseIdentityStore(db);
  const authorization = createAuthorizationPolicy({
    identity: schema.createDatabaseIdentityReader(db),
  });
  loginMethods = schema.createPostgresLoginMethodStore(db);
  providers = createProviderLogin({
    providers: schema.createPostgresLoginProviderStore(db, KEY),
    // On loopback, so the stand-in providers' plain http is allowed.
    consoleOrigin: "http://localhost:5173",
    flowKey: derivedSecretKey(KEY, "login-flow-cookie"),
    now: () => Date.now() + clockAheadMs,
  });
  const auth = {
    identity,
    scheduleDeletion: createConversationHidingService({
      authorization,
      store: schema.createPostgresConversationHiding(db, "disabled"),
    }).scheduleDeletion,
    passwords: new PasswordChecks(),
    loginMethods,
    authorization,
    providers,
  };
  app = createApiApp({
    keyStore: { find: async () => null },
    identity,
    registerPublicRoutes: (router) => registerPublicAuthRoutes(router, auth),
    registerRoutes: (router) => registerAuthRoutes(router, auth),
  });

  const created = await request("POST", "/v1/auth/bootstrap", {
    body: {
      setup_token: await liveSetupToken(db, PAT),
      email: PAT,
      password: PAT_WORD,
      display_name: "Pat",
      workspace_name: "Acme",
      workspace_slug: "acme",
    },
  });
  const install = bootstrapResponseSchema.parse(await created.json());
  workspaceId = install.workspace.id;
  const login = await request("POST", "/v1/auth/login", {
    body: { email: PAT, password: PAT_WORD },
  });
  pat = {
    id: install.user_id,
    session: cookieOf(login, WEB_SESSION_COOKIE_NAME),
  };

  const provider = async (displayName: string): Promise<Provider> => {
    const idp = await startMockOidcServer({
      clientId: CLIENT_ID,
      clientSecret: CLIENT_KEY,
    });
    const { id } = await seedLoginProvider(
      db,
      {
        displayName,
        issuer: idp.issuer,
        clientId: CLIENT_ID,
        tokenAuthMethod: "client_secret_post",
        createdBy: pat.id,
      },
      { key: KEY, value: CLIENT_KEY },
    );
    return { id, idp };
  };
  a = await provider("A");
  b = await provider("B");

  const joined = await (
    await answered(
      await request("POST", `/v1/auth/providers/${a.id}/invite/start`, {
        body: { invite_token: await inviteAdmin(SAM) },
      }),
      a,
      SAM_AT_A,
    )
  )([]);
  const { user_id } = await joined.json();
  sam = { id: user_id, session: cookieOf(joined, WEB_SESSION_COOKIE_NAME) };
  // Sam's second way in, at another provider.
  const linked = await (
    await answered(
      await request("POST", `/v1/auth/me/login-methods/${b.id}/link/start`, {
        cookies: [sam.session],
      }),
      b,
      SAM_AT_B,
    )
  )([sam.session]);
  expect(linked.status).toBe(200);
}, 60_000);

afterAll(async () => {
  a?.idp.stop();
  b?.idp.stop();
  await client?.close();
});

beforeEach(async () => {
  clockAheadMs = 0;
  await nameOwner(SAM);
});

describe("starting to sign in again", () => {
  test("a primary owner without a password is refused and starts nothing", async () => {
    for (const session of [sam.session, await signIn(b, SAM_AT_B)]) {
      const refused = await ask(session, pat.id);
      expect(refused.headers.getSetCookie()).toEqual([]);
      const { status, code, message } = {
        status: refused.status,
        ...(await refused.json()).error,
      };
      expect({ status, code }).toEqual({ status: 403, code: "FORBIDDEN" });
      expect(message).toContain("admin set-primary-owner");
      expect(await primaryOwner()).toBe(sam.id);
    }
  });

  test("the session's provider is asked for a fresh sign-in and its time", async () => {
    const response = await start(sam.session, pat.id);
    const { authorization_url } = startProviderLoginResponseSchema.parse(
      await response.json(),
    );
    expect(authorization_url.startsWith(`${a.idp.issuer}/authorize?`)).toBe(
      true,
    );
    const query = new URL(authorization_url).searchParams;
    expect(query.get("prompt")).toBe("login");
    expect(query.get("max_age")).toBe("0");
    // A session signed in at the other provider is sent to that one.
    const other = await start(await signIn(b, SAM_AT_B), pat.id);
    const url = (await other.json()).authorization_url as string;
    expect(url.startsWith(`${b.idp.issuer}/authorize?`)).toBe(true);
  });

  test("Google is not sent a prompt it does not list, and an ordinary sign-in asks for neither", async () => {
    const login = createProviderLogin({
      providers: {
        listEnabled: async () => [],
        findForSignIn: async (id) => {
          const found = await schema
            .createPostgresLoginProviderStore(db, KEY)
            .findForSignIn(id);
          return (
            found && {
              ...found,
              provider: { ...found.provider, issuer: GOOGLE_ISSUER },
            }
          );
        },
      },
      consoleOrigin: "http://localhost:5173",
      flowKey: randomBytes(32),
    });
    const asked = await login.startReauth({
      providerId: a.id,
      userId: sam.id,
      sessionId: randomUUID(),
      action: { kind: "transfer_primary_owner", user_id: pat.id },
    });
    const google = new URL(asked.authorizationUrl).searchParams;
    expect(google.get("prompt")).toBeNull();
    expect(google.get("max_age")).toBe("0");
    const plain = await login.start(a.id);
    expect(new URL(plain.authorizationUrl).searchParams.get("max_age")).toBe(
      null,
    );
  });

  test("an account with a password is told to use it", async () => {
    await nameOwner(PAT);
    expect(await refusalOf(await ask(pat.session, sam.id))).toEqual({
      status: 409,
      code: "REVISION_CONFLICT",
      reason: "password_required",
    });
  });

  test("only the primary owner starts a transfer, from their own session", async () => {
    await nameOwner(PAT);
    const refused = await ask(sam.session, sam.id);
    expect(refused.status).toBe(403);
    expect(cookieOf(refused, LOGIN_FLOW_COOKIE_NAME)).toBe("");
    const nobody = await request("POST", START, { body: transferTo(pat.id) });
    expect(nobody.status).toBe(401);
  });

  test("an unknown action, a malformed one and an oversized body start nothing", async () => {
    for (const body of [
      {},
      { action: { kind: "delete_everything", user_id: pat.id } },
      { action: { kind: "transfer_primary_owner" } },
      { action: { kind: "transfer_primary_owner", user_id: "pat" } },
      { ...transferTo(pat.id), provider_id: b.id },
    ]) {
      const refused = await request("POST", START, {
        body,
        cookies: [sam.session],
      });
      expect(refused.status).toBe(400);
    }
    const oversized = await request("POST", START, {
      body: { action: "x".repeat(65 * 1024) },
      cookies: [sam.session],
    });
    expect(oversized.status).toBe(413);
  });

  test("a provider that is gone, off or not set up cannot confirm anyone", async () => {
    const setProvider = (
      values: Partial<typeof schema.loginProviders.$inferInsert>,
    ) =>
      db
        .update(schema.loginProviders)
        .set(values)
        .where(eq(schema.loginProviders.id, a.id));
    const kind = () =>
      start(sam.session, pat.id).then(
        () => "started",
        (error) => error.kind,
      );
    await setProvider({ deletedAt: new Date(), deletedBy: pat.id });
    try {
      expect((await ask(sam.session, pat.id)).status).toBe(404);
    } finally {
      await setProvider({ deletedAt: null, deletedBy: null });
    }
    await setProvider({ enabled: false });
    try {
      expect(await kind()).toBe("not_found");
    } finally {
      await setProvider({ enabled: true });
    }
    await setProvider({ authorizationEndpoint: "http://idp.example.com/a" });
    try {
      expect(await kind()).toBe("unavailable");
    } finally {
      await setProvider({ authorizationEndpoint: `${a.idp.issuer}/authorize` });
    }
  });
});

describe("handing the role on after signing in again", () => {
  test("a fresh sign-in moves the role and keeps the session", async () => {
    const response = await samReturns({ ...SAM_AT_A, auth_time: nowSeconds() });
    expect(response.status).toBe(200);
    expect(
      providerLoginCallbackResponseSchema.parse(await response.json()),
    ).toEqual({ outcome: "reauthenticated", ...transferTo(pat.id) } as never);
    expect(cookieOf(response, WEB_SESSION_COOKIE_NAME)).toBe("");
    expect(await primaryOwner()).toBe(pat.id);
    const [receipt] = await db
      .select({ result: schema.receipts.result })
      .from(schema.receipts)
      .where(
        and(
          eq(schema.receipts.operation, "transfer_primary_owner"),
          eq(schema.receipts.ownerId, workspaceId),
        ),
      );
    expect(receipt?.result).toEqual({
      user_id: pat.id,
      previous_user_id: sam.id,
    });
    const me = await request("GET", "/v1/auth/me", { cookies: [sam.session] });
    expect(me.status).toBe(200);
    // The same session reads its new role at once.
    expect(await me.json()).toMatchObject({
      user: { id: sam.id, primary_owner: false },
      workspace_primary_owner: { user_id: pat.id, display_name: "Pat" },
    });
  });

  test("a password moves it back, and a wrong one does not", async () => {
    await nameOwner(PAT);
    const send = (current_password: string) =>
      request("POST", `/v1/workspaces/${workspaceId}/primary-owner`, {
        body: { user_id: sam.id, current_password },
        cookies: [pat.session],
      });
    expect((await expectNothingMoved(() => send(made()))).status).toBe(403);
    expect((await send(PAT_WORD)).status).toBe(204);
    expect(await primaryOwner()).toBe(sam.id);
  });

  test("an answer with no sign-in time, or one from before the flow, moves nothing", async () => {
    for (const [auth_time, reason] of [
      [undefined, "login_time_missing"],
      ["2026-12-25T00:00:00Z", "login_time_missing"],
      // The provider sent the browser back on the sign-in it still held.
      [nowSeconds() - 5, "login_time_stale"],
      [nowSeconds() - 90, "login_time_stale"],
      [nowSeconds() - 8 * 3600, "login_time_stale"],
      // A time that has not come says nothing about now.
      [nowSeconds() + 3600, "login_time_stale"],
    ] as const) {
      expect(
        await expectNothingMoved(() => samReturns({ ...SAM_AT_A, auth_time })),
      ).toEqual({ status: 403, code: "FORBIDDEN", reason });
    }
  });

  test("whatever the provider's clock says, a sign-in made since the flow started counts and an earlier one does not", async () => {
    const TOOK = 240;
    // How far the provider's clock is from this server's, and when on it the
    // person signed in, counted from the start of the flow.
    const returns = async (drift: number, signedInAfter: number) => {
      await nameOwner(SAM);
      clockAheadMs = 0;
      const started = nowSeconds();
      const finish = await answered(await start(sam.session, pat.id), a, {
        ...SAM_AT_A,
        auth_time: started + drift + signedInAfter,
        iat: started + drift + TOOK,
      });
      clockAheadMs = TOOK * 1000;
      return () => finish([sam.session]);
    };
    for (const drift of [-300, -61, 0, 55]) {
      for (const signedInAfter of [0, 1, TOOK]) {
        const finish = await returns(drift, signedInAfter);
        expect((await finish()).status, `${drift} ${signedInAfter}`).toBe(200);
      }
      const early = await returns(drift, -5);
      expect(await expectNothingMoved(early), String(drift)).toEqual({
        status: 403,
        code: "FORBIDDEN",
        reason: "login_time_stale",
      });
    }
  });

  test("an account outside the provider's domains is told apart from someone who is no longer the primary owner", async () => {
    const allow = (allowedDomains: string[]) =>
      db
        .update(schema.loginProviders)
        .set({ allowedDomains })
        .where(eq(schema.loginProviders.id, a.id));
    const fresh = { ...SAM_AT_A, auth_time: nowSeconds() };
    await allow(["example.org"]);
    try {
      expect(await expectNothingMoved(() => samReturns(fresh))).toEqual({
        status: 403,
        code: "FORBIDDEN",
        reason: "domain_not_allowed",
      });
    } finally {
      await allow([]);
    }
    const finish = await answered(await start(sam.session, pat.id), a, fresh);
    await nameOwner(PAT);
    const refused = await expectNothingMoved(() => finish([sam.session]));
    expect(refused).toMatchObject({ status: 403, code: "FORBIDDEN" });
    expect(refused.reason).not.toBe("domain_not_allowed");
  });

  test("one flow does what it was started for once, whatever else the provider answers to it", async () => {
    const fresh = { ...SAM_AT_A, auth_time: nowSeconds() };
    const started = await start(sam.session, pat.id);
    const flow = [started.clone(), started.clone()];
    const [first, second] = await Promise.all(
      flow.map((response) => answered(response, a, fresh)),
    );
    expect((await first?.([sam.session]))?.status).toBe(200);
    await nameOwner(SAM);
    expect(
      await expectNothingMoved(
        () => second?.([sam.session]) ?? new Response(null),
      ),
    ).toEqual({ status: 401, code: "UNAUTHORIZED", reason: undefined });
    // A new flow of the same person and session goes through.
    expect((await samReturns(fresh)).status).toBe(200);
  });

  test("another account at the same provider moves nothing and signs nobody in", async () => {
    const run = () =>
      samReturns({
        sub: "alex-at-a",
        email: "alex@example.com",
        auth_time: nowSeconds(),
      });
    expect(await expectNothingMoved(run)).toEqual({
      status: 403,
      code: "FORBIDDEN",
      reason: "other_account",
    });
    // Sam's own account at the other provider is not this session's either.
    const finish = await answered(
      await start(await signIn(b, SAM_AT_B), pat.id),
      b,
      { ...SAM_AT_B, auth_time: nowSeconds() },
    );
    // Started in the session of B, ended in the session of A.
    expect(await expectNothingMoved(() => finish([sam.session]))).toMatchObject(
      { status: 401, code: "UNAUTHORIZED" },
    );
  });

  test("another person's browser, or one signed out, cannot end the flow", async () => {
    for (const cookies of [() => [pat.session], () => []]) {
      const finish = await answered(await start(sam.session, pat.id), a, {
        ...SAM_AT_A,
        auth_time: nowSeconds(),
      });
      expect((await expectNothingMoved(() => finish(cookies()))).status).toBe(
        401,
      );
    }
  });

  test("a session that ends while the person signs in moves nothing", async () => {
    const session = await signIn(a, SAM_AT_A);
    const finish = await answered(await start(session, pat.id), a, {
      ...SAM_AT_A,
      auth_time: nowSeconds(),
    });
    await request("POST", "/v1/auth/logout", { cookies: [session] });
    expect((await expectNothingMoved(() => finish([session]))).status).toBe(
      401,
    );
  });

  test("a flow older than its ten minutes moves nothing", async () => {
    const finish = await answered(await start(sam.session, pat.id), a, {
      ...SAM_AT_A,
      auth_time: nowSeconds(),
    });
    clockAheadMs = LOGIN_FLOW_TTL_MINUTES * 60_000 + 1000;
    expect((await expectNothingMoved(() => finish([sam.session]))).status).toBe(
      401,
    );
  });

  test("a sign-in flow does not end as a confirmation, nor a confirmation twice", async () => {
    const fresh = { ...SAM_AT_A, auth_time: nowSeconds() };
    const signedIn = await answered(
      await request("POST", `/v1/auth/providers/${a.id}/start`),
      a,
      fresh,
    );
    const before = await transfers();
    expect(await (await signedIn([sam.session])).json()).toMatchObject({
      outcome: "signed_in",
    });
    expect(await transfers()).toBe(before);

    const finish = await answered(await start(sam.session, pat.id), a, fresh);
    expect((await finish([sam.session])).status).toBe(200);
    // The operator gives the role back; the used answer does not move it.
    await nameOwner(SAM);
    expect((await expectNothingMoved(() => finish([sam.session]))).status).toBe(
      401,
    );
  });

  test("two flows of one person move the role once", async () => {
    const fresh = { ...SAM_AT_A, auth_time: nowSeconds() };
    const first = await answered(await start(sam.session, pat.id), a, fresh);
    const second = await answered(await start(sam.session, pat.id), a, fresh);
    const before = await transfers();
    expect((await first([sam.session])).status).toBe(200);
    // The role moved in another window: the second is not its holder's.
    expect((await expectNothingMoved(() => second([sam.session]))).status).toBe(
      403,
    );
    expect(await transfers()).toBe(before + 1);
    expect(await primaryOwner()).toBe(pat.id);
  });

  test("a recipient who stopped being an admin meanwhile does not get it", async () => {
    const token = await inviteAdmin("kim@example.com");
    const joined = await (
      await answered(
        await request("POST", `/v1/auth/providers/${a.id}/invite/start`, {
          body: { invite_token: token },
        }),
        a,
        { sub: "kim-at-a", email: "kim@example.com" },
      )
    )([]);
    const { user_id: kim } = await joined.json();
    const finish = await answered(await start(sam.session, kim), a, {
      ...SAM_AT_A,
      auth_time: nowSeconds(),
    });
    await db
      .update(schema.memberships)
      .set({ role: "member" })
      .where(eq(schema.memberships.userId, kim));
    expect(await expectNothingMoved(() => finish([sam.session]))).toEqual({
      status: 409,
      code: "REVISION_CONFLICT",
      reason: "not_eligible",
    });
  });
});

describe("deleting a hidden conversation after signing in again", () => {
  const hidden = async () => {
    const id = randomUUID();
    await db.insert(schema.hiddenConversations).values({
      id,
      workspaceId,
      sessionId: parseSessionId(randomUUID()),
      state: "hidden",
      reason: "sensitive",
      hiderSaw: true,
      hiddenAt: new Date(),
    });
    return id;
  };
  const booked = async (id: string) =>
    (
      await db
        .select({
          state: schema.hiddenConversations.state,
          reason: schema.hiddenConversations.deleteReason,
          by: schema.hiddenConversations.deleteByUserId,
        })
        .from(schema.hiddenConversations)
        .where(eq(schema.hiddenConversations.id, id))
    )[0];
  const UNBOOKED = { state: "hidden", reason: null, by: null } as const;
  const action = (id: string) => ({
    action: {
      kind: "delete_conversation",
      hidden_id: id,
      reason: "secret",
      session_count: 0,
    },
  });
  const begin = (id: string, session = sam.session) =>
    request("POST", START, { body: action(id), cookies: [session] });
  const byPassword = (id: string, current_password: string, who = pat) =>
    request("POST", `/v1/admin/hidden-conversations/${id}/deletion`, {
      body: { reason: "secret", session_count: 0, current_password },
      cookies: [who.session],
    });

  test("a password books it, and a wrong one, another admin's or a second one does not", async () => {
    await nameOwner(PAT);
    const id = await hidden();
    expect((await byPassword(id, made())).status).toBe(403);
    expect((await byPassword(id, made(), sam)).status).toBe(403);
    expect(await booked(id)).toEqual(UNBOOKED);
    expect((await byPassword(randomUUID(), PAT_WORD)).status).toBe(404);
    expect((await byPassword(id, PAT_WORD)).status).toBe(204);
    expect(await booked(id)).toEqual({
      state: "delete_scheduled",
      reason: "secret",
      by: pat.id,
    });
    expect(await refusalOf(await byPassword(id, PAT_WORD))).toEqual({
      status: 409,
      code: "REQUEST_STALE",
      reason: "wrong_state",
    });
    expect((await byPassword(randomUUID(), PAT_WORD)).status).toBe(404);
    expect((await byPassword(id, "")).status).toBe(400);
    expect((await byPassword(id, "x".repeat(65 * 1024))).status).toBe(413);
    // Who has a password does not go round it by a provider.
    expect(await refusalOf(await begin(await hidden(), pat.session))).toEqual({
      status: 409,
      code: "REVISION_CONFLICT",
      reason: "password_required",
    });
  });

  test("without a password a fresh sign-in at the provider books it, and nothing else does", async () => {
    const id = await hidden();
    for (const [claims, reason] of [
      [SAM_AT_A, "login_time_missing"],
      [{ ...SAM_AT_A, auth_time: nowSeconds() - 90 }, "login_time_stale"],
      [{ ...samAt("alex-at-a"), auth_time: nowSeconds() }, "other_account"],
    ] as const) {
      const finish = await answered(await begin(id), a, claims);
      expect(await refusalOf(await finish([sam.session]))).toMatchObject({
        status: 403,
        reason,
      });
    }
    expect(await booked(id)).toEqual(UNBOOKED);

    const fresh = { ...SAM_AT_A, auth_time: nowSeconds() };
    const response = await (await answered(await begin(id), a, fresh))([
      sam.session,
    ]);
    expect([response.status, await response.json()]).toEqual([
      200,
      { outcome: "reauthenticated", ...action(id) },
    ]);
    expect(await booked(id)).toMatchObject({
      state: "delete_scheduled",
      by: sam.id,
    });
  });

  test("a session hidden with it while they signed in books nothing", async () => {
    const id = await hidden();
    const finish = await answered(await begin(id), a, {
      ...SAM_AT_A,
      auth_time: Math.floor(Date.now() / 1000),
    });
    const sessionId = parseSessionId(randomUUID());
    await db.insert(schema.sessions).values({
      id: sessionId,
      ownerId: workspaceId,
      workspaceId,
      repoUrl: "https://example.invalid/repo.git",
      branch: "main",
      status: "stopped",
    });
    await db
      .insert(schema.hiddenSessions)
      .values({ sessionId, hiddenId: id, relation: "own" });
    expect(await refusalOf(await finish([sam.session]))).toEqual({
      status: 409,
      code: "REQUEST_STALE",
      reason: "sessions_changed",
    });
    expect(await booked(id)).toEqual(UNBOOKED);
  });

  test("the primary owner's alone: a role that moved while they signed in books nothing", async () => {
    const id = await hidden();
    const finish = await answered(await begin(id), a, {
      ...SAM_AT_A,
      auth_time: nowSeconds(),
    });
    await nameOwner(PAT);
    expect((await finish([sam.session])).status).toBe(403);
    expect((await begin(id)).status).toBe(403);
    expect(await booked(id)).toEqual(UNBOOKED);
  });

  // Last here: it leaves Pat's failure window full.
  test("wrong passwords count against the login failure window", async () => {
    await nameOwner(PAT);
    const id = await hidden();
    for (let i = 0; i < 5; i += 1) await byPassword(id, made());
    expect((await byPassword(id, PAT_WORD)).status).toBe(429);
    expect(await booked(id)).toEqual(UNBOOKED);
  });
});
