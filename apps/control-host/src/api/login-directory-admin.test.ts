// Following a sign-in provider's accounts, from who may set it up to what a
// check of Google's does: over a real store and a stand-in for Google.
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { Principal } from "@werft-ai/contracts";
import { LOGIN_FLOW_TTL_MINUTES, scopesForRole } from "@werft-ai/contracts";
import {
  createPostgresLoginDirectoryAdminStore,
  createPostgresLoginDirectoryStore,
  createPostgresLoginProviderStore,
  type Database,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import {
  accessOf,
  addressOf,
  makePrimary,
} from "@werft-ai/db/testing/login-directory";
import { seedLoginProvider } from "@werft-ai/db/testing/login-provider";
import { idOf, person } from "@werft-ai/db/testing/people";
import { createLogger, MemoryLogSink } from "@werft-ai/observability";
import {
  type Caller,
  callerFor,
  createAuthorizationPolicy,
  SecretKey,
} from "@werft-ai/platform";
import { refusal } from "@werft-ai/platform/testing/refusal";
import {
  type MockOidcServer,
  startMockOidcServer,
} from "@werft-ai/testkit/fakes/oidc";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  checkDirectories,
  createGoogleDirectory,
  DIRECTORY_SCOPE,
} from "./google-directory.ts";
import { createLoginDirectoryAdmin } from "./login-directory-admin.ts";
import {
  GOOGLE_ISSUER,
  OidcUnavailableError,
  type ProviderRequest,
  providerRequest,
  startFlow,
} from "./oidc/index.ts";
import { primaryOwnerIs } from "./test-support/primary-owner.ts";

const ORIGIN = "https://werft.example.invalid";
const ADMIN_EMAIL = "it-admin@hanbit.example";
const SESSION = randomUUID();
const made = () => randomBytes(18).toString("base64url");
const key = SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");
const client = { clientId: "werft-google", clientSecret: made() };

type User = {
  id: string;
  primaryEmail: string;
  aliases?: string[];
  suspended?: boolean;
  archived?: boolean;
};

let idp: MockOidcServer;
let pg: PGlite;
let db: Database;
let owner: Caller;
let otherOwner: Caller;
let kim: Caller;
let googleId: string;
let scimId: string;
let log: MemoryLogSink;

/** What the stand-in answers; a test changes it. */
let google: {
  scope: string;
  refreshToken: string | undefined;
  users: User[];
  deleted: User[];
  /** Google's id of the company the accounts are of. */
  company: string | undefined;
  /** Answers instead of a page of accounts. */
  refuses: { status: number; reason?: string } | null;
  /** Answers instead of a new access token. */
  tokenStatus: number;
  asked: URL[];
};

const answer = (body: unknown, status = 200) => ({
  status,
  text: JSON.stringify(body),
});

const request: ProviderRequest = async (url, init, _policy) => {
  const target = new URL(url);
  if (target.host === "admin.googleapis.com") {
    google.asked.push(target);
    const { refuses } = google;
    if (refuses) {
      if (refuses.status >= 500) throw new OidcUnavailableError("answered", "");
      // Another shape than an account's, as a success.
      if (refuses.status === 200) return answer({ users: [{ id: "g-kim" }] });
      const errors = refuses.reason ? [{ reason: refuses.reason }] : [];
      return answer({ error: { errors } }, refuses.status);
    }
    // One account a page, so that a check has pages to read.
    const all =
      target.searchParams.get("showDeleted") === "true"
        ? google.deleted
        : google.users;
    const at = Number(target.searchParams.get("pageToken") ?? 0);
    return answer({
      users: all
        .slice(at, at + 1)
        .map((user) => ({ ...user, customerId: google.company })),
      ...(at + 1 < all.length && { nextPageToken: String(at + 1) }),
    });
  }
  const form = new URLSearchParams(String(init.body ?? ""));
  if (form.get("grant_type") === "refresh_token") {
    return form.get("refresh_token") === google.refreshToken
      ? answer({ access_token: made() }, google.tokenStatus)
      : answer({ error: "invalid_grant" }, 400);
  }
  const { status, text } = await providerRequest(
    `http://127.0.0.1:${idp.port}${target.pathname}`,
    init,
    { plainHttp: "loopback" },
  );
  return target.pathname === "/token" && status === 200
    ? answer({
        ...JSON.parse(text),
        scope: google.scope,
        refresh_token: google.refreshToken,
      })
    : { status, text };
};

beforeAll(async () => {
  idp = await startMockOidcServer({ ...client, issuer: GOOGLE_ISSUER });
});
afterAll(() => idp.stop());

beforeEach(async () => {
  pg = await migratedPGlite();
  db = drizzle(pg, { schema }) as unknown as Database;
  const workspaceId = randomUUID();
  await db
    .insert(schema.workspaces)
    .values({ id: workspaceId, slug: "ws", name: "ws" });
  owner = await person(db, workspaceId, "owner");
  otherOwner = await person(db, workspaceId, "owner");
  kim = await person(db, workspaceId, "member");
  await makePrimary(db, owner);
  const secret = { key, value: client.clientSecret };
  googleId = (
    await seedLoginProvider(
      db,
      {
        issuer: GOOGLE_ISSUER,
        displayName: "Google",
        tokenEndpoint: "https://oauth2.googleapis.com/token",
        jwksUri: "https://www.googleapis.com/jwks",
        clientId: client.clientId,
        tokenAuthMethod: "client_secret_post",
      },
      secret,
    )
  ).id;
  scimId = (
    await seedLoginProvider(
      db,
      { issuer: "https://sso.hanbit.example", clientId: client.clientId },
      secret,
    )
  ).id;
  log = new MemoryLogSink();
  google = {
    scope: `openid email ${DIRECTORY_SCOPE}`,
    refreshToken: made(),
    users: [
      { id: "g-admin", primaryEmail: ADMIN_EMAIL },
      { id: "g-kim", primaryEmail: addressOf(kim) },
    ],
    deleted: [],
    company: "C-1",
    refuses: null,
    tokenStatus: 200,
    asked: [],
  };
}, 60_000);
afterEach(() => pg.close());

const logger = () => createLogger({ sinks: [log] });
const store = () => createPostgresLoginDirectoryStore(db, key);
const directory = () =>
  createGoogleDirectory({ consoleOrigin: ORIGIN, request });
const check = () =>
  checkDirectories({ store: store(), google: directory(), logger: logger() });
const dueNow = () =>
  db.update(schema.loginDirectories).set({ nextCheckAt: new Date(0) });

const service = () =>
  createLoginDirectoryAdmin({
    authorization: createAuthorizationPolicy({
      identity: primaryOwnerIs(idOf(owner)),
      agents: { agentOf: async () => null, relationTo: async () => null },
      decisions: { record: async () => {} },
    }),
    store: createPostgresLoginDirectoryAdminStore(db, key),
    directories: store(),
    providers: createPostgresLoginProviderStore(db, key),
    google: directory(),
    checkNow: () => {},
    flowKey: createHash("sha256").update(client.clientSecret).digest(),
    consoleOrigin: ORIGIN,
    logger: logger(),
  });

/** The administrator agrees at Google; what the browser brings back. */
async function consent() {
  const { authorizationUrl, cookieValue } = await service().startGoogle(
    owner,
    googleId,
    SESSION,
  );
  const back = await idp.authorize(authorizationUrl, {
    sub: "g-admin",
    email: ADMIN_EMAIL,
  });
  return { authorizationUrl, ...back, cookieValue, sessionId: SESSION };
}
const connect = async () =>
  service().finishGoogle(owner, googleId, await consent());
const stateOf = async () =>
  (await service().get(owner, googleId)).directory?.state;
const reasonOf = async (attempt: Promise<unknown>) =>
  ((await refusal(attempt)).details as { reason_code?: string } | undefined)
    ?.reason_code;

describe("who may follow a provider", () => {
  test("an owner reads how it is followed, and only the primary owner changes it", async () => {
    const admin = service();
    const apiKey = callerFor(
      {
        kind: "api_key",
        id: randomUUID(),
        owner_id: owner.ownerId,
        workspace_id: owner.ownerId,
        scopes: [...scopesForRole("owner")],
      } as Principal,
      { kind: "api" },
      randomUUID(),
    );
    expect(await admin.get(otherOwner, scimId)).toEqual({
      kind: "scim",
      scim_url: `${ORIGIN}/v1/scim/v2/${scimId}`,
      directory: null,
      to_connect: [],
    });
    for (const who of [kim, apiKey]) {
      expect((await refusal(admin.get(who, scimId))).code).toBe("FORBIDDEN");
    }
    const finish = { state: "s", code: "c", sessionId: "", cookieValue: "" };
    for (const who of [otherOwner, kim, apiKey]) {
      for (const change of [
        admin.createToken(who, scimId),
        admin.startGoogle(who, googleId, SESSION),
        admin.finishGoogle(who, googleId, finish),
        admin.confirm(who, googleId, []),
        admin.disconnect(who, scimId),
      ]) {
        expect((await refusal(change)).code).toBe("FORBIDDEN");
      }
    }
    expect(await db.select().from(schema.loginDirectories)).toEqual([]);
  });

  test("an owner reads who is to connect another account themselves once it is deleted", async () => {
    await db
      .insert(schema.unlinkedMembers)
      .values({ providerId: scimId, userId: idOf(kim), addressHeld: true });
    expect((await service().get(otherOwner, scimId)).to_connect).toEqual([
      {
        user_id: idOf(kim),
        display_name: "member",
        email: addressOf(kim),
        stuck: false,
      },
    ]);
    expect((await service().get(otherOwner, googleId)).to_connect).toEqual([]);
  });

  test("each kind is followed its own way, and only while it is on", async () => {
    const admin = service();
    expect((await admin.get(owner, googleId)).kind).toBe("google");
    const wrong = [
      admin.createToken(owner, googleId),
      admin.startGoogle(owner, scimId, SESSION),
    ];
    for (const change of wrong) {
      expect((await refusal(change)).code).toBe("BAD_REQUEST");
    }
    await db.update(schema.loginProviders).set({ enabled: false });
    expect(await reasonOf(admin.createToken(owner, scimId))).toBe(
      "provider_off",
    );
    expect(await reasonOf(admin.startGoogle(owner, googleId, SESSION))).toBe(
      "provider_off",
    );
    expect((await refusal(admin.get(owner, randomUUID()))).code).toBe(
      "NOT_FOUND",
    );
  });

  test("a new token takes the place of the last at once, and only a hash is kept", async () => {
    const admin = service();
    const first = await admin.createToken(owner, scimId);
    const second = await admin.createToken(owner, scimId);
    const opens = (token: string) =>
      store().scimCaller(scimId, createHash("sha256").update(token).digest());
    expect(await opens(first.token)).toBe(false);
    expect(await opens(second.token)).toBe(true);
    const kept = JSON.stringify([
      await db.select().from(schema.loginDirectories),
      await db.select().from(schema.receipts),
      log.records,
    ]);
    expect(kept).not.toContain(second.token);
    const read = await admin.get(owner, scimId);
    expect(read).not.toHaveProperty("token");
    expect(read.directory).toMatchObject({ state: "on" });
    expect(read.directory?.heard_at).not.toBeNull();
    await admin.disconnect(owner, scimId);
    expect(await opens(second.token)).toBe(false);
  });
});

describe("a Google administrator's consent", () => {
  test("asks for one permission to read accounts, which a sign-in does not", async () => {
    const { authorizationUrl } = await consent();
    const query = new URL(authorizationUrl).searchParams;
    expect(query.get("scope")).toBe(`openid email ${DIRECTORY_SCOPE}`);
    expect(query.get("access_type")).toBe("offline");
    expect(query.get("redirect_uri")).toBe(
      `${ORIGIN}/auth/callback/${googleId}`,
    );
    const found = await createPostgresLoginProviderStore(db, key).findForSignIn(
      googleId,
    );
    if (!found) throw new Error("no provider");
    const { authorizationUrl: signIn } = startFlow({
      endpoints: {
        ...found.provider,
        tokenAuthMethods: [],
        pkceAdvertised: true,
      },
      client: {
        ...client,
        tokenAuthMethod: "client_secret_post",
        redirectUri: ORIGIN,
      },
    });
    expect(new URL(signIn).searchParams.get("scope")).toBe(
      "openid email profile",
    );
  });

  test("connects, waiting for the first check", async () => {
    const connected = await connect();
    expect(connected.directory).toMatchObject({
      state: "checking",
      account_email: ADMIN_EMAIL,
      heard_at: null,
    });
    expect(connected.scim_url).toBeNull();
    const receipts = await db.select().from(schema.receipts);
    expect(receipts.map(({ result }) => result)).toContainEqual({
      provider_id: googleId,
      kind: "google",
    });
    expect(JSON.stringify(receipts)).not.toContain(ADMIN_EMAIL);
  });

  test("is taken only from the session that asked for it, in time and once", async () => {
    const back = await consent();
    const other = await consent();
    const finish = (
      over: Partial<Parameters<ReturnType<typeof service>["finishGoogle"]>[2]>,
    ) =>
      reasonOf(service().finishGoogle(owner, googleId, { ...back, ...over }));
    expect(await finish({ sessionId: randomUUID() })).toBe(
      "consent_not_proven",
    );
    expect(await finish({ cookieValue: undefined })).toBe("consent_not_proven");
    expect(await finish({ cookieValue: other.cookieValue })).toBe(
      "consent_not_proven",
    );
    expect(await finish({ state: other.state })).toBe("consent_not_proven");
    expect(await reasonOf(service().finishGoogle(owner, scimId, back))).toBe(
      "consent_not_proven",
    );
    setSystemTime(Date.now() + (LOGIN_FLOW_TTL_MINUTES + 1) * 60_000);
    expect(await finish({}).finally(() => setSystemTime())).toBe(
      "consent_not_proven",
    );
    await service().finishGoogle(owner, googleId, back);
    // Google takes a code once.
    expect(await finish({})).toBe("consent_not_proven");
  });

  const refusals: Array<[string, string, () => void]> = [
    [
      "permission_missing",
      "the permission was left out",
      () => {
        google.scope = "openid email";
      },
    ],
    [
      "consent_not_lasting",
      "no lasting token came",
      () => {
        google.refreshToken = undefined;
      },
    ],
    [
      "not_an_administrator",
      "the account may not read the others",
      () => {
        google.refuses = { status: 403, reason: "forbidden" };
      },
    ],
    [
      "admin_api_off",
      "the API is off",
      () => {
        google.refuses = { status: 403, reason: "accessNotConfigured" };
      },
    ],
  ];
  for (const [reason, why, set] of refusals) {
    test(`connects nothing when ${why}`, async () => {
      set();
      expect(await reasonOf(connect())).toBe(reason);
      expect(await db.select().from(schema.loginDirectories)).toEqual([]);
      expect(
        JSON.stringify(await db.select().from(schema.receipts)),
      ).not.toContain(ADMIN_EMAIL);
    });
  }

  test.each([
    [
      "a busy Google",
      () => {
        google.refuses = { status: 403, reason: "quotaExceeded" };
      },
    ],
    [
      "one that does not say which company it is of",
      () => {
        google.company = undefined;
      },
    ],
  ])("%s is not an answer about the account", async (_what, set) => {
    set();
    expect((await refusal(connect())).code).toBe("BACKEND_UNAVAILABLE");
    expect(await db.select().from(schema.loginDirectories)).toEqual([]);
  });
});

describe("a check of Google's accounts", () => {
  test("those off already are named first, and turned off once the owner agrees", async () => {
    google.users = [
      { id: "g-kim", primaryEmail: addressOf(kim), suspended: true },
      { id: "g-stranger", primaryEmail: "s@hanbit.example", suspended: true },
    ];
    await connect();
    await check();
    const { directory: found } = await service().get(owner, googleId);
    expect(found?.state).toBe("confirm");
    expect(found?.to_confirm.map((one) => one.user_id)).toEqual([idOf(kim)]);
    expect(await accessOf(db, kim)).toBe("in");
    expect(await reasonOf(service().confirm(owner, googleId, []))).toBe(
      "directory_people_changed",
    );
    const agreed = await service().confirm(owner, googleId, [idOf(kim)]);
    expect(agreed.directory).toMatchObject({ state: "on", to_confirm: [] });
    expect(await accessOf(db, kim)).toBe("disabled:login_provider");
  });

  const kimAs = (over: Partial<User>) => ({
    id: "g-kim",
    primaryEmail: addressOf(kim),
    ...over,
  });

  test("connected to another company, it is a first one again, and to the same one it is not", async () => {
    await connect();
    await check();
    await connect();
    expect(await stateOf()).toBe("on");
    google.company = "C-2";
    google.users = [kimAs({ suspended: true })];
    await connect();
    expect(await stateOf()).toBe("checking");
    await check();
    expect(await stateOf()).toBe("confirm");
    expect(await accessOf(db, kim)).toBe("in");
  });

  test("with nobody left to ask about, it does not ask", async () => {
    google.users = [kimAs({ suspended: true })];
    await connect();
    await check();
    expect(await stateOf()).toBe("confirm");
    await db
      .update(schema.memberships)
      .set({ disabledAt: new Date() })
      .where(eq(schema.memberships.userId, idOf(kim)));
    expect(await stateOf()).toBe("checking");
    await check();
    expect(await stateOf()).toBe("on");
  });

  test("goes on when something else fails", async () => {
    await connect();
    const failing = { ...store(), actOnNews: () => Promise.reject("cut off") };
    await checkDirectories({
      store: failing,
      google: directory(),
      logger: logger(),
    });
    expect(await stateOf()).toBe("on");
    expect(JSON.stringify(log.records)).toContain("cut off");
  });

  test("suspended, archived and deleted turn off, being unlisted does not, and back on returns", async () => {
    await connect();
    await check();
    expect(await stateOf()).toBe("on");
    const checked = async (users: User[], deleted: User[] = []) => {
      google.users = users;
      google.deleted = deleted;
      await dueNow();
      await check();
      return accessOf(db, kim);
    };
    const off = "disabled:login_provider";
    expect(await checked([])).toBe("in");
    expect(await checked([kimAs({ suspended: true })])).toBe(off);
    expect(await checked([kimAs({})])).toBe("in");
    expect(await checked([kimAs({ archived: true })])).toBe(off);
    expect(await checked([kimAs({})])).toBe("in");
    // On the second page of those deleted.
    const gone = { id: "g-gone", primaryEmail: "gone@hanbit.example" };
    expect(await checked([], [gone, kimAs({})])).toBe(off);
    expect(await checked([kimAs({})])).toBe("in");
  });

  test("is made once an hour", async () => {
    await connect();
    await check();
    const { length } = google.asked;
    expect(length).toBeGreaterThan(0);
    await check();
    expect(google.asked).toHaveLength(length);
  });

  test("one that fails turns nobody off, and a consent no longer taken asks for another", async () => {
    await connect();
    await check();
    google.users = [kimAs({ suspended: true })];
    const failing = async (set: () => void) => {
      set();
      await dueNow();
      await check();
      expect(await accessOf(db, kim)).toBe("in");
      return stateOf();
    };
    // For a while, Google not answering is nothing to tell anybody.
    for (const refuses of [
      { status: 503 },
      { status: 429 },
      { status: 200 },
      { status: 403, reason: "userRateLimitExceeded" },
    ]) {
      expect(await failing(() => Object.assign(google, { refuses }))).toBe(
        "on",
      );
    }
    expect(
      await failing(() => {
        google.refuses = { status: 403, reason: "forbidden" };
      }),
    ).toBe("broken");
    google.refuses = null;
    const taken = google.refreshToken;
    const refreshToken = made();
    expect(await failing(() => Object.assign(google, { refreshToken }))).toBe(
      "broken",
    );
    expect(JSON.stringify(log.records)).not.toContain(taken);

    // Connected again, it goes on as it was agreed before.
    await connect();
    expect(await stateOf()).toBe("on");
    await check();
    expect(await accessOf(db, kim)).toBe("disabled:login_provider");
  });
});
