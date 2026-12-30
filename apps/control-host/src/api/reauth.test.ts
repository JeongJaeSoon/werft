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
  authMeResponseSchema,
  bootstrapResponseSchema,
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  LOGIN_FLOW_COOKIE_NAME,
  LOGIN_FLOW_TTL_MINUTES,
  listMyLoginMethodsResponseSchema,
  loginProviderResponseSchema,
  parseSessionId,
  providerLoginCallbackResponseSchema,
  startProviderLoginResponseSchema,
  WEB_SESSION_COOKIE_NAME,
} from "@werft-ai/contracts";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db";
import { account, directory } from "@werft-ai/db/testing/login-directory";
import { seedLoginProvider } from "@werft-ai/db/testing/login-provider";
import { allowFor } from "@werft-ai/db/testing/member-manage-allow";
import { acting } from "@werft-ai/db/testing/people";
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
import { and, eq, isNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { liveSetupToken } from "../testing/setup-link.ts";
import { hashWebSessionToken } from "./auth.ts";
import { createLoginSettingsAdmin } from "./login-settings.ts";
import { GOOGLE_ISSUER } from "./oidc/index.ts";
import { PasswordChecks } from "./password-checks.ts";
import { createProviderAdmin } from "./provider-admin.ts";
import { createProviderLogin } from "./provider-login.ts";
import { recordRouteErrors } from "./route-error-coverage.ts";
import {
  registerAuthRoutes,
  registerPublicAuthRoutes,
} from "./routes/access-control/auth.ts";
import { registerLoginProviderRoutes } from "./routes/access-control/login-providers.ts";
import { registerLoginSettingsRoutes } from "./routes/access-control/login-settings.ts";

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
const samAt = (sub: string) => ({ sub, email: SAM });
const SAM_AT_A = samAt("sam-at-a");
const SAM_AT_B = samAt("sam-at-b");

type Provider = { id: string; idp: MockOidcServer };
type Init = { body?: unknown; cookies?: string[]; ifMatch?: number };

let client: PGlite;
let db: Database;
let app: ReturnType<typeof createApiApp>;
let a: Provider;
let b: Provider;
let c: Provider;
let workspaceId = "";
/** Signed in with a password. */
let pat = { id: "", session: "" };
/** Signed in with a provider alone, an owner like Pat. */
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
      ...(init.ifMatch === undefined
        ? {}
        : { "If-Match": String(init.ifMatch) }),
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
  // A start's answer, or that of a flow that leads on to the next one.
  const { authorization_url } = (await response.json()) as {
    authorization_url: string;
  };
  const back = await provider.idp.authorize(authorization_url, claims);
  return (cookies: string[]) =>
    request("POST", "/v1/auth/oidc/callback", {
      body: { provider_id: provider.id, ...back },
      cookies: [flowCookie, ...cookies],
    });
}

const linkStart = (session: string, to: Provider) =>
  request("POST", START, {
    body: { action: { kind: "link_login_method", provider_id: to.id } },
    cookies: [session],
  });
/** Signs in again at `from`, as `claims`, to connect an account of `to`. */
const confirmLink = async (
  session: string,
  from: Provider,
  claims: MockOidcClaims,
  to: Provider,
) => (await answered(await linkStart(session, to), from, claims))([session]);

const transferTo = (userId: string) => ({
  action: { kind: "transfer_primary_owner", user_id: userId },
});
const start = (session: string, userId: string) =>
  request("POST", START, { body: transferTo(userId), cookies: [session] });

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
  schema.setPrimaryOwnerAsOperator(db, {
    email,
    receiptId: randomUUID(),
    link: {
      id: randomUUID(),
      tokenHash: randomBytes(32),
      ttlMs: 60_000,
      receiptId: randomUUID(),
    },
  });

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
    role: "owner",
    tokenHash: hashWebSessionToken(token),
    invitedBy: pat.id,
    expiresAt: new Date(Date.now() + 60_000),
  });
  return token;
}

/** A new owner whose one way to sign in is their account at `a`. */
async function joinAtA(claims: { sub: string; email: string }) {
  const body = { invite_token: await inviteAdmin(claims.email) };
  const joined = await (
    await answered(
      await request("POST", `/v1/auth/providers/${a.id}/invite/start`, {
        body,
      }),
      a,
      claims,
    )
  )([]);
  const { user_id } = await joined.json();
  return {
    id: user_id as string,
    session: cookieOf(joined, WEB_SESSION_COOKIE_NAME),
  };
}

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  const identity = new schema.DatabaseIdentityStore(db);
  const authorization = createAuthorizationPolicy({
    identity: schema.createDatabaseIdentityReader(db),
  });
  const admin = schema.createPostgresLoginProviderAdminStore(db, KEY);
  // On loopback, so the stand-in providers' plain http is allowed.
  const consoleOrigin = "http://localhost:5173";
  const providers = createProviderLogin({
    providers: schema.createPostgresLoginProviderStore(db, KEY),
    admin,
    consoleOrigin,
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
    loginMethods: schema.createPostgresLoginMethodStore(db),
    authorization,
    providers,
  };
  app = createApiApp({
    keyStore: { find: async () => null },
    identity,
    registerPublicRoutes: (router) => registerPublicAuthRoutes(router, auth),
    registerRoutes: (router) => {
      registerAuthRoutes(router, auth);
      registerLoginProviderRoutes(
        router,
        createProviderAdmin({
          authorization,
          store: admin,
          login: providers,
          consoleOrigin,
        }),
      );
      registerLoginSettingsRoutes(
        router,
        createLoginSettingsAdmin({
          authorization,
          store: schema.createPostgresLoginSettingsStore(db),
        }),
      );
    },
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
  c = await provider("C");

  sam = await joinAtA(SAM_AT_A);
  // Sam's second way in, at another provider.
  const linked = await (
    await answered(
      await confirmLink(
        sam.session,
        a,
        { ...SAM_AT_A, auth_time: nowSeconds() },
        b,
      ),
      b,
      SAM_AT_B,
    )
  )([sam.session]);
  expect(linked.status).toBe(200);
}, 60_000);

afterAll(async () => {
  a?.idp.stop();
  b?.idp.stop();
  c?.idp.stop();
  await client?.close();
});

beforeEach(async () => {
  clockAheadMs = 0;
  await nameOwner(SAM);
});

describe("starting to sign in again", () => {
  test("the session's provider is asked for a fresh sign-in and its time", async () => {
    const response = await start(sam.session, pat.id);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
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
    expect(await refusalOf(await start(pat.session, sam.id))).toEqual({
      status: 409,
      code: "REVISION_CONFLICT",
      reason: "password_required",
    });
  });

  test("only the primary owner starts a transfer, from their own session", async () => {
    await nameOwner(PAT);
    const refused = await start(sam.session, sam.id);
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

  test("a provider that is off or not set up cannot confirm anyone", async () => {
    const setProvider = (
      values: Partial<typeof schema.loginProviders.$inferInsert>,
    ) =>
      db
        .update(schema.loginProviders)
        .set(values)
        .where(eq(schema.loginProviders.id, a.id));
    await setProvider({ enabled: false });
    try {
      expect((await start(sam.session, pat.id)).status).toBe(404);
    } finally {
      await setProvider({ enabled: true });
    }
    await setProvider({ authorizationEndpoint: "http://idp.example.com/a" });
    try {
      const unavailable = await start(sam.session, pat.id);
      expect(unavailable.status).toBe(503);
      expect((await unavailable.json()).error.retryable).toBe(true);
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

  test("a recipient who stopped being an owner meanwhile does not get it", async () => {
    const at = { sub: "kim-at-a", email: "kim@example.com" };
    const { id: kim } = await joinAtA(at);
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

describe("connecting one more way to sign in", () => {
  const fresh = (claims: { sub: string; email: string }) => ({
    ...claims,
    auth_time: nowSeconds(),
  });
  /** A new person, their account at `a`, and one of theirs elsewhere. */
  const newcomer = async (name: string) => {
    const at = { sub: `${name}-at-a`, email: `${name}@example.com` };
    const elsewhere = { sub: `${name}-elsewhere`, email: at.email };
    return { ...(await joinAtA(at)), at, elsewhere };
  };
  /** Goes on to `to` from a confirmation, and comes back as `claims`. */
  const connect = async (
    session: string,
    goesOn: Response,
    to: Provider,
    claims: MockOidcClaims,
  ) => (await answered(goesOn, to, claims))([session]);
  const outcomeOf = async (response: Response) =>
    providerLoginCallbackResponseSchema.parse(await response.json());
  const connected = async (userId: string) =>
    (
      await db
        .select({
          id: schema.loginMethods.id,
          issuer: schema.loginMethods.issuer,
          confirmed: schema.loginMethods.confirmed,
        })
        .from(schema.loginMethods)
        .where(
          and(
            eq(schema.loginMethods.userId, userId),
            isNull(schema.loginMethods.deletedAt),
          ),
        )
    ).filter((row) => row.issuer !== a.idp.issuer);
  const linkReceipts = async (userId: string) =>
    (
      await db
        .select()
        .from(schema.receipts)
        .where(eq(schema.receipts.operation, "link_login_method"))
    ).filter(
      ({ actor }) =>
        (actor as { actor_user_id?: string } | null)?.actor_user_id === userId,
    );

  test("signing in again leads on to the next provider, and what is connected there confirms its person too", async () => {
    const lee = await newcomer("lee");
    const goesOn = await confirmLink(lee.session, a, fresh(lee.at), b);
    expect(goesOn.headers.get("Cache-Control")).toBe("no-store");
    const next = await outcomeOf(goesOn.clone());
    expect(next).toMatchObject({ outcome: "link_started", provider_id: b.id });
    expect(
      (next as { authorization_url: string }).authorization_url,
    ).toStartWith(`${b.idp.issuer}/authorize?`);
    // Nothing yet: they have only shown who they are.
    expect(await connected(lee.id)).toEqual([]);
    const linked = await connect(lee.session, goesOn, b, lee.elsewhere);
    expect(await outcomeOf(linked)).toEqual({
      outcome: "linked",
      provider_id: b.id,
    });
    expect(cookieOf(linked, WEB_SESSION_COOKIE_NAME)).toBe("");
    expect(await connected(lee.id)).toMatchObject([{ confirmed: true }]);
    const written = await linkReceipts(lee.id);
    expect(written).toMatchObject([{ result: { confirmed_with: "provider" } }]);
    expect(JSON.stringify(written)).not.toContain(lee.at.sub);
    expect(JSON.stringify(written)).not.toContain("auth_time");

    await nameOwner(lee.at.email);
    const viaB = await signIn(b, lee.elsewhere);
    const handed = await (
      await answered(await start(viaB, pat.id), b, fresh(lee.elsewhere))
    )([viaB]);
    expect(handed.status).toBe(200);
    expect(await primaryOwner()).toBe(pat.id);
  });

  test("a provider that does not say when they signed in leaves it unconfirmed: it signs them in, and hands nothing on", async () => {
    const mia = await newcomer("mia");
    const goesOn = await confirmLink(mia.session, a, mia.at, b);
    const linked = await connect(mia.session, goesOn, b, mia.elsewhere);
    expect(linked.status).toBe(200);
    const [method] = await connected(mia.id);
    expect(method?.confirmed).toBe(false);
    expect(await linkReceipts(mia.id)).toMatchObject([
      { result: { confirmed_with: null } },
    ]);
    const viaB = await signIn(b, mia.elsewhere);
    const listed = await request("GET", "/v1/auth/me/login-methods", {
      cookies: [viaB],
    });
    const { methods } = await listed.json();
    expect(methods.map((row: { confirmed: boolean }) => row.confirmed)).toEqual(
      [true, false],
    );

    const unconfirmed = {
      status: 403,
      code: "FORBIDDEN",
      reason: "method_unconfirmed",
    };
    await nameOwner(mia.at.email);
    const refused = await start(viaB, pat.id);
    expect(cookieOf(refused, LOGIN_FLOW_COOKIE_NAME)).toBe("");
    expect(await refusalOf(refused)).toEqual(unconfirmed);
    // Nor when it is only found out at the end.
    const mark = (confirmed: boolean) =>
      db
        .update(schema.loginMethods)
        .set({ confirmed })
        .where(eq(schema.loginMethods.id, method?.id ?? ""));
    await mark(true);
    const finish = await answered(
      await start(viaB, pat.id),
      b,
      fresh(mia.elsewhere),
    );
    await mark(false);
    expect(await expectNothingMoved(() => finish([viaB]))).toEqual(unconfirmed);
    // Their first way in still confirms them.
    const first = await (
      await answered(await start(mia.session, pat.id), a, fresh(mia.at))
    )([mia.session]);
    expect(first.status).toBe(200);
  });

  test("a way in that is unconfirmed confirms no other", async () => {
    const noa = await newcomer("noa");
    const goesOn = await confirmLink(noa.session, a, noa.at, b);
    await connect(noa.session, goesOn, b, noa.elsewhere);
    const viaB = await signIn(b, noa.elsewhere);
    const again = await confirmLink(viaB, b, fresh(noa.elsewhere), c);
    expect((await connect(viaB, again, c, noa.elsewhere)).status).toBe(200);
    expect((await connected(noa.id)).map((row) => row.confirmed)).toEqual([
      false,
      false,
    ]);
  });

  test("a sign-in time still to come, past what clocks may differ by, connects nothing", async () => {
    const rio = await newcomer("rio");
    const ahead = async (seconds: number) =>
      await confirmLink(
        rio.session,
        a,
        { ...rio.at, auth_time: nowSeconds() + seconds },
        b,
      );
    expect(await refusalOf(await ahead(3600))).toEqual({
      status: 403,
      code: "FORBIDDEN",
      reason: "login_time_stale",
    });
    expect(await connected(rio.id)).toEqual([]);
    expect((await ahead(30)).status).toBe(200);
  });

  describe("an account joined by its address", () => {
    const unconfirmed = {
      status: 403,
      code: "FORBIDDEN",
      reason: "method_unconfirmed",
    };
    const mine = async (session: string) => {
      const listed = await request("GET", "/v1/auth/me/login-methods", {
        cookies: [session],
      });
      const { methods } = listMyLoginMethodsResponseSchema.parse(
        await listed.json(),
      );
      const own = methods.find((method) => method.current);
      return { methods, own, others: methods.filter((row) => row !== own) };
    };
    const remove = (session: string, id = "") =>
      request("DELETE", `/v1/auth/me/login-methods/${id}`, {
        cookies: [session],
      });

    test("signs its person in, and hands nothing on", async () => {
      const una = await newcomer("una");
      const viaB = await signIn(b, una.elsewhere);
      const { own, others } = await mine(viaB);
      expect(own).toMatchObject({ kind: "oidc", confirmed: false });
      expect(others).toMatchObject([{ confirmed: true, current: false }]);
      await nameOwner(una.at.email);
      expect(await expectNothingMoved(() => start(viaB, pat.id))).toEqual(
        unconfirmed,
      );
    });

    test("an invite's link that joins an account confirms nobody either", async () => {
      const vic = await newcomer("vic");
      const started = await request(
        "POST",
        `/v1/auth/providers/${b.id}/invite/start`,
        { body: { invite_token: await inviteAdmin(vic.at.email) } },
      );
      const joined = await (await answered(started, b, vic.elsewhere))([]);
      expect(joined.status).toBe(200);
      expect(await connected(vic.id)).toMatchObject([{ confirmed: false }]);
    });

    test("a provider set up from its session joins unconfirmed as well", async () => {
      const wes = await newcomer("wes");
      await nameOwner(wes.at.email);
      const viaB = await signIn(b, wes.elsewhere);
      const idp = await startMockOidcServer({
        clientId: CLIENT_ID,
        clientSecret: CLIENT_KEY,
      });
      try {
        const admin = async (
          method: string,
          path: string,
          init: Omit<Init, "cookies"> = {},
        ) => {
          const response = await request(method, `/v1/login-providers${path}`, {
            ...init,
            cookies: [viaB],
          });
          expect(response.status, `${method} ${path}`).toBeLessThan(300);
          return response;
        };
        const revisionOf = async (response: Response) =>
          loginProviderResponseSchema.parse(await response.json()).provider;
        const made = await revisionOf(
          await admin("POST", "", {
            body: { display_name: "New", issuer: idp.issuer },
          }),
        );
        const own: Provider = { id: made.id, idp };
        await admin("PATCH", `/${own.id}`, {
          body: {
            client_id: CLIENT_ID,
            token_auth_method: "client_secret_post",
          },
          ifMatch: made.revision,
        });
        await admin("PUT", `/${own.id}/client-secret`, {
          body: { value: CLIENT_KEY },
        });
        const claims = { sub: "wes-at-new", email: wes.at.email };
        const tested = await answered(
          await admin("POST", `/${own.id}/test/start`),
          own,
          claims,
        );
        expect(await (await tested([viaB])).json()).toMatchObject({
          test: { passed: true },
        });
        await admin("POST", `/${own.id}/enable`);

        const viaOwn = await signIn(own, claims);
        expect(await expectNothingMoved(() => start(viaOwn, pat.id))).toEqual(
          unconfirmed,
        );
        // Nor does it vouch for the next one connected from there.
        const next = await confirmLink(viaOwn, own, fresh(claims), c);
        await connect(viaOwn, next, c, wes.elsewhere);
        const after = await connected(wes.id);
        expect(after).toHaveLength(3);
        expect(after.every((row) => row.confirmed === false)).toBe(true);
      } finally {
        idp.stop();
      }
    });

    test("its session does not remove the password, whoever alone signs in with one", async () => {
      const xan = { id: randomUUID(), email: "xan@example.com" };
      await db.insert(schema.users).values({
        ...xan,
        passwordHash: "argon2id$placeholder",
        displayName: "Xan",
      });
      await db
        .insert(schema.memberships)
        .values({ workspaceId, userId: xan.id, role: "owner" });
      await db
        .insert(schema.loginMethods)
        .values({ id: randomUUID(), userId: xan.id, kind: "password" });
      await nameOwner(xan.email);
      const viaB = await signIn(b, { sub: "xan-at-b", email: xan.email });
      const { others } = await mine(viaB);
      expect(others).toMatchObject([{ kind: "password", confirmed: true }]);
      expect(await refusalOf(await remove(viaB, others[0]?.id))).toEqual(
        unconfirmed,
      );
      expect(await expectNothingMoved(() => start(viaB, pat.id))).toMatchObject(
        { reason: "password_required" },
      );
      // An account without a password: the same way in is still unconfirmed.
      await db
        .update(schema.users)
        .set({ passwordHash: null })
        .where(eq(schema.users.id, xan.id));
      expect(await expectNothingMoved(() => start(viaB, pat.id))).toEqual(
        unconfirmed,
      );
    });

    test("its session removes that account alone, and signing in with it again changes nothing", async () => {
      const yan = await newcomer("yan");
      await nameOwner(yan.at.email);
      const viaB = await signIn(b, yan.elsewhere);
      const { own, others } = await mine(viaB);
      expect(await refusalOf(await remove(viaB, others[0]?.id))).toEqual(
        unconfirmed,
      );
      expect((await mine(yan.session)).methods).toHaveLength(2);
      expect((await remove(viaB, own?.id)).status).toBe(200);
      const again = await signIn(b, yan.elsewhere);
      expect(await connected(yan.id)).toMatchObject([{ confirmed: false }]);
      expect(await expectNothingMoved(() => start(again, pat.id))).toEqual(
        unconfirmed,
      );
    });

    test("its session sets no password", async () => {
      const zoe = await newcomer("zoe");
      const viaB = await signIn(b, zoe.elsewhere);
      const reset = await request(
        "POST",
        `/v1/workspaces/${workspaceId}/members/${zoe.id}/password-reset`,
        { body: { current_password: made() }, cookies: [viaB] },
      );
      expect(reset.status).toBe(403);
      const named = await request("PATCH", "/v1/auth/me", {
        body: { password: made() },
        cookies: [viaB],
      });
      expect(named.status).toBe(400);
      const [row] = await db
        .select({ hash: schema.users.passwordHash })
        .from(schema.users)
        .where(eq(schema.users.id, zoe.id));
      expect(row?.hash).toBeNull();
    });

    test("removed and connected again by someone confirmed, it confirms its person", async () => {
      const amy = await newcomer("amy");
      const { own } = await mine(await signIn(b, amy.elsewhere));
      expect((await remove(amy.session, own?.id)).status).toBe(200);
      const goesOn = await confirmLink(amy.session, a, fresh(amy.at), b);
      await connect(amy.session, goesOn, b, amy.elsewhere);
      expect(await connected(amy.id)).toMatchObject([{ confirmed: true }]);
      await nameOwner(amy.at.email);
      const viaB = await signIn(b, amy.elsewhere);
      const handed = await (
        await answered(await start(viaB, pat.id), b, fresh(amy.elsewhere))
      )([viaB]);
      expect(handed.status).toBe(200);
      expect(await primaryOwner()).toBe(pat.id);
    });
  });

  test("another account, or a sign-in from before, connects nothing and leads nowhere", async () => {
    const ola = await newcomer("ola");
    for (const [claims, reason] of [
      [fresh(SAM_AT_A), "other_account"],
      [SAM_AT_A, "other_account"],
      [{ ...ola.at, auth_time: nowSeconds() - 3600 }, "login_time_stale"],
    ] as const) {
      const refused = await confirmLink(ola.session, a, claims, b);
      expect(cookieOf(refused, LOGIN_FLOW_COOKIE_NAME)).toBe("");
      expect(await refusalOf(refused)).toEqual({
        status: 403,
        code: "FORBIDDEN",
        reason,
      });
    }
    expect(await connected(ola.id)).toEqual([]);
  });

  test("the person is told of each way in connected or removed, and nobody else is", async () => {
    const told = async (session: string) =>
      authMeResponseSchema
        .parse(
          await (
            await request("GET", "/v1/auth/me", { cookies: [session] })
          ).json(),
        )
        .user?.login_methods_changed?.map(({ change, method }) => [
          change,
          method,
        ]);
    const kai = await newcomer("kai");
    const other = await newcomer("jun");
    expect(await told(kai.session)).toBeUndefined();
    // By its address alone, from the login page.
    await signIn(b, kai.elsewhere);
    expect(await told(kai.session)).toEqual([["linked", "B"]]);
    const [joined] = await connected(kai.id);
    const goesOn = await confirmLink(kai.session, a, fresh(kai.at), c);
    await connect(kai.session, goesOn, c, kai.elsewhere);
    const removed = await request(
      "DELETE",
      `/v1/auth/me/login-methods/${joined?.id}`,
      { cookies: [kai.session] },
    );
    expect(removed.status).toBe(200);
    expect(await told(kai.session)).toEqual([
      ["unlinked", "B"],
      ["linked", "C"],
      ["linked", "B"],
    ]);
    expect(await told(other.session)).toBeUndefined();
  });

  test("one confirmation connects one way in", async () => {
    const pia = await newcomer("pia");
    const goesOn = await confirmLink(pia.session, a, fresh(pia.at), b);
    // Two sign-ins at the next provider, for the one flow.
    const first = await answered(goesOn.clone(), b, pia.elsewhere);
    const second = await answered(goesOn, b, pia.elsewhere);
    expect((await first([pia.session])).status).toBe(200);
    const [method] = await connected(pia.id);
    const removed = await request(
      "DELETE",
      `/v1/auth/me/login-methods/${method?.id}`,
      { cookies: [pia.session] },
    );
    expect(removed.status).toBe(200);
    expect((await refusalOf(await second([pia.session]))).status).toBe(401);
    expect(await connected(pia.id)).toEqual([]);
  });

  test("it starts from a session made just now, and ends in that session alone", async () => {
    const qui = await newcomer("qui");
    const age = () =>
      db
        .update(schema.webSessions)
        .set({ createdAt: new Date(Date.now() - 11 * 60_000) })
        .where(eq(schema.webSessions.userId, qui.id));
    const goesOn = await confirmLink(qui.session, a, fresh(qui.at), b);
    const finish = await answered(goesOn, b, qui.elsewhere);
    for (const cookies of [[], [sam.session]]) {
      expect((await finish(cookies)).status).toBe(401);
    }
    const signedOut = await signIn(a, qui.at);
    const other = await answered(
      await confirmLink(signedOut, a, fresh(qui.at), b),
      b,
      qui.elsewhere,
    );
    await request("POST", "/v1/auth/logout", { cookies: [signedOut] });
    expect((await other([signedOut])).status).toBe(401);
    expect(await connected(qui.id)).toEqual([]);

    await age();
    const refused = await linkStart(qui.session, c);
    expect(cookieOf(refused, LOGIN_FLOW_COOKIE_NAME)).toBe("");
    expect(await refusalOf(refused)).toEqual({
      status: 403,
      code: "FORBIDDEN",
      reason: "session_too_old",
    });
    // One under way goes on: they signed in again in it.
    expect((await finish([qui.session])).status).toBe(200);
  });

  test("a password confirms it, and only a password for whoever has one", async () => {
    expect(await refusalOf(await linkStart(pat.session, b))).toEqual({
      status: 409,
      code: "REVISION_CONFLICT",
      reason: "password_required",
    });
    const byPassword = (session: string, current_password: string) =>
      request("POST", `/v1/auth/me/login-methods/${b.id}/link/start`, {
        body: { current_password },
        cookies: [session],
      });
    const incorrect = { status: 403, code: "FORBIDDEN", reason: undefined };
    expect(await refusalOf(await byPassword(pat.session, made()))).toEqual(
      incorrect,
    );
    // Sam has none to be right about.
    expect(await refusalOf(await byPassword(sam.session, made()))).toEqual(
      incorrect,
    );
    const linked = await connect(
      pat.session,
      await byPassword(pat.session, PAT_WORD),
      b,
      { sub: "pat-elsewhere", email: PAT },
    );
    expect(linked.status).toBe(200);
    expect(
      (await connected(pat.id)).filter((row) => row.issuer !== null),
    ).toMatchObject([{ confirmed: true }]);
    const written = await linkReceipts(pat.id);
    expect(written).toMatchObject([{ result: { confirmed_with: "password" } }]);
    expect(JSON.stringify(written)).not.toContain(PAT_WORD);
  });
});

describe("making the first password after signing in again", () => {
  const ACTION = { kind: "create_password" as const };
  const begin = (session: string, word?: string) =>
    request("POST", START, {
      body: { action: ACTION, new_password: word },
      cookies: [session],
    });
  const again = (claims: MockOidcClaims) => ({
    ...claims,
    auth_time: nowSeconds(),
  });
  const logsIn = async (email: string, word: string) =>
    (
      await request("POST", "/v1/auth/login", {
        body: { email, password: word },
      })
    ).status;
  const forget = async () => {
    await db
      .update(schema.users)
      .set({ passwordHash: null })
      .where(eq(schema.users.id, sam.id));
    await db
      .delete(schema.loginMethods)
      .where(
        and(
          eq(schema.loginMethods.userId, sam.id),
          eq(schema.loginMethods.kind, "password"),
        ),
      );
  };

  test("the one typed before is set once they are back, and no answer repeats it", async () => {
    const word = made();
    const started = await begin(sam.session, word);
    expect(
      decodeURIComponent(started.headers.getSetCookie().join()),
    ).not.toContain(word);
    expect(await started.clone().text()).not.toContain(word);
    expect(await logsIn(SAM, word)).toBe(401);
    const finish = await answered(started, a, again(SAM_AT_A));
    const done = await finish([sam.session]);
    try {
      expect(done.status).toBe(200);
      const text = await done.text();
      expect(text).not.toContain(word);
      expect(
        providerLoginCallbackResponseSchema.parse(JSON.parse(text)),
      ).toEqual({ outcome: "reauthenticated", action: ACTION });
      expect(await logsIn(SAM, word)).toBe(200);
      // They have one now, and it confirms what they do next.
      expect(await refusalOf(await begin(sam.session, made()))).toEqual({
        status: 409,
        code: "REVISION_CONFLICT",
        reason: "has_password",
      });
    } finally {
      await forget();
    }
  });

  test("one made meanwhile is not replaced", async () => {
    const [first, second] = [made(), made()];
    const late = await answered(
      await begin(sam.session, second),
      a,
      again(SAM_AT_A),
    );
    const early = await answered(
      await begin(sam.session, first),
      a,
      again(SAM_AT_A),
    );
    try {
      expect((await early([sam.session])).status).toBe(200);
      expect(await refusalOf(await late([sam.session]))).toEqual({
        status: 409,
        code: "REVISION_CONFLICT",
        reason: "has_password",
      });
      expect(await logsIn(SAM, first)).toBe(200);
      expect(await logsIn(SAM, second)).toBe(401);
    } finally {
      await forget();
    }
  });

  test("another account's sign-in sets none", async () => {
    const word = made();
    const finish = await answered(
      await begin(sam.session, word),
      a,
      again(samAt("someone-else")),
    );
    expect((await finish([sam.session])).status).toBe(403);
    expect(await logsIn(SAM, word)).toBe(401);
  });

  test("[보안] a member starts none, and one who stopped being an owner on the way ends with none", async () => {
    const at = { sub: "demoted-at-a", email: "demoted@example.com" };
    const demoted = await joinAtA(at);
    const word = made();
    const finish = await answered(
      await begin(demoted.session, word),
      a,
      again(at),
    );
    await db
      .update(schema.memberships)
      .set({ role: "member" })
      .where(eq(schema.memberships.userId, demoted.id));
    expect((await finish([demoted.session])).status).toBe(403);
    const refused = await begin(demoted.session, word);
    expect(refused.status).toBe(403);
    expect(await logsIn(at.email, word)).toBe(401);
  });

  test("it is sent with this action alone, and this action with it", async () => {
    expect((await begin(sam.session)).status).toBe(400);
    expect((await begin(sam.session, "short")).status).toBe(400);
    const elsewhere = await request("POST", START, {
      body: { ...transferTo(pat.id), new_password: made() },
      cookies: [sam.session],
    });
    expect(elsewhere.status).toBe(400);
  });
});

describe("while password sign-in is closed", () => {
  test("the role goes to nobody without a password", async () => {
    const next = await joinAtA({
      sub: "heir-at-a",
      email: "heir@example.com",
    });
    await db
      .update(schema.loginSettings)
      .set({ passwordLogin: "emergency_only", emergencyLoginUserId: pat.id });
    try {
      const finish = await answered(await start(sam.session, next.id), a, {
        ...SAM_AT_A,
        auth_time: nowSeconds(),
      });
      expect(await expectNothingMoved(() => finish([sam.session]))).toEqual({
        status: 409,
        code: "REVISION_CONFLICT",
        reason: "no_password",
      });
    } finally {
      await db.update(schema.loginSettings).set({ passwordLogin: "on" });
    }
  });
});

describe("to somebody who came back with a new company account", () => {
  test("the role goes to them once they signed in with it", async () => {
    const heir = { sub: "back-at-a", email: "back@example.com" };
    const next = await joinAtA(heir);
    const by = {
      kind: "user",
      id: sam.id,
      ownerId: workspaceId,
      actor: { userId: sam.id },
    } as unknown as Parameters<typeof directory>[2];
    const followed = await directory(db, KEY, by, "scim");
    const listed = (externalId: string) =>
      followed.add(account({ externalId, userName: heir.email }));
    await followed.store.removePerson(followed.providerId, await listed("e-1"));
    await listed("e-2");
    const actor = acting(by);
    const back = await schema.createPostgresMemberStore(db).setAccess({
      decision: allowFor(actor),
      actor,
      userId: next.id,
      scope: "membership",
      disabled: false,
      newCompanyAccount: true,
      reason: null,
      receiptId: randomUUID(),
    });
    expect(back.outcome).toBe("changed");
    await db
      .update(schema.memberships)
      .set({ role: "owner" })
      .where(eq(schema.memberships.userId, next.id));
    const finish = await answered(await start(sam.session, next.id), a, {
      ...SAM_AT_A,
      auth_time: nowSeconds(),
    });
    expect(await expectNothingMoved(() => finish([sam.session]))).toEqual({
      status: 409,
      code: "REVISION_CONFLICT",
      reason: "new_account_unused",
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
    request("POST", `/v1/workspace/hidden-conversations/${id}/deletion`, {
      body: { reason: "secret", session_count: 0, current_password },
      cookies: [who.session],
    });

  test("a password books it, and a wrong one, another owner's or a second one does not", async () => {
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

  test("a way to sign in that is not confirmed books nothing, whether found at the start or at the end", async () => {
    const id = await hidden();
    const mark = (confirmed: boolean) =>
      db
        .update(schema.loginMethods)
        .set({ confirmed })
        .where(eq(schema.loginMethods.userId, sam.id));
    const finish = await answered(await begin(id), a, {
      ...SAM_AT_A,
      auth_time: Math.floor(Date.now() / 1000),
    });
    await mark(false);
    for (const refused of [await finish([sam.session]), await begin(id)]) {
      expect(refused.status).toBe(403);
      expect(await refused.json()).toMatchObject({
        error: { details: { reason_code: "method_unconfirmed" } },
      });
    }
    expect(await booked(id)).toEqual(UNBOOKED);
    await mark(true);
  });

  test("[보안] an owner books one in their own list, and one that is not there is told apart from none by nobody", async () => {
    const id = await hidden();
    await nameOwner(PAT);
    const booking = async (hiddenId: string) =>
      refusalOf(
        await (
          await answered(await begin(hiddenId), a, {
            ...SAM_AT_A,
            auth_time: nowSeconds(),
          })
        )([sam.session]),
      );
    const elsewhere = await booking(id);
    expect(elsewhere).toMatchObject({ status: 404, code: "NOT_FOUND" });
    expect(await booking(randomUUID())).toEqual(elsewhere);
    expect(await booked(id)).toEqual(UNBOOKED);

    await db
      .update(schema.hiddenConversations)
      .set({ hiddenByUserId: sam.id })
      .where(eq(schema.hiddenConversations.id, id));
    const finish = await answered(await begin(id), a, {
      ...SAM_AT_A,
      auth_time: nowSeconds(),
    });
    expect((await finish([sam.session])).status).toBe(200);
    expect((await booked(id))?.by).toBe(sam.id);
  });

  test("[보안] who stopped being an owner while they signed in books nothing", async () => {
    const at = { sub: "deleter-at-a", email: "deleter@example.com" };
    const demoted = await joinAtA(at);
    const id = await hidden();
    await db
      .update(schema.hiddenConversations)
      .set({ hiddenByUserId: demoted.id })
      .where(eq(schema.hiddenConversations.id, id));
    const finish = await answered(await begin(id, demoted.session), a, {
      ...at,
      auth_time: nowSeconds(),
    });
    await db
      .update(schema.memberships)
      .set({ role: "member" })
      .where(eq(schema.memberships.userId, demoted.id));
    expect((await finish([demoted.session])).status).toBe(403);
    expect((await begin(id, demoted.session)).status).toBe(403);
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
