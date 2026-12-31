import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import {
  authMeResponseSchema,
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  LOGIN_FLOW_COOKIE_NAME,
  WEB_SESSION_COOKIE_NAME,
} from "@werft-ai/contracts";
import type {
  IdentityStore,
  InviteSignUpResult,
  LoginMethodStore,
  LoginProvider,
  LoginProviderStore,
  Photo,
  ProfileStore,
  ResolvedWebSession,
} from "@werft-ai/platform";
import {
  type MockOidcClaims,
  type MockOidcServer,
  startMockOidcServer,
} from "@werft-ai/testkit/fakes/oidc";
import { createApiApp } from "./app.ts";
import { createGooglePhotoSync } from "./google-photo.ts";
import { GOOGLE_ISSUER } from "./oidc/index.ts";
import { PasswordChecks } from "./password-checks.ts";
import { createProviderLogin } from "./provider-login.ts";
import {
  registerAuthRoutes,
  registerPublicAuthRoutes,
} from "./routes/access-control/auth.ts";

// A person's name and photo through the API, over stores that keep what they
// are told. What the database does with it is in db's profiles.test.ts.

const made = () => randomBytes(18).toString("base64url");
const CLIENT_ID = "client-id.apps.example";
const CLIENT_KEY = made();
const PROVIDER_ID = randomUUID();
const PICTURE = "https://lh3.googleusercontent.com/a/photo";
const PNG = Buffer.concat([
  Buffer.from("89504e470d0a1a0a", "hex"),
  randomBytes(32),
]);

let google: MockOidcServer;
let other: MockOidcServer;
beforeAll(async () => {
  const client = { clientId: CLIENT_ID, clientSecret: CLIENT_KEY };
  google = await startMockOidcServer({ ...client, issuer: GOOGLE_ISSUER });
  other = await startMockOidcServer(client);
});
afterAll(() => {
  google.stop();
  other.stop();
});

function harness(
  options: {
    idp?: MockOidcServer;
    fetchPhoto?: () => Promise<Buffer>;
    profiles?: Partial<ProfileStore>;
    joins?: InviteSignUpResult;
  } = {},
) {
  const idp = options.idp ?? google;
  const at = `http://127.0.0.1:${idp.port}`;
  const session: ResolvedWebSession = {
    sessionId: randomUUID(),
    userId: randomUUID(),
    email: "alice@example.com",
    displayName: "Alice",
    locale: null,
    workspaceId: randomUUID(),
    role: "member",
    expiresAt: new Date(Date.now() + 60_000),
  };
  const signedIn = {
    outcome: "signed_in" as const,
    userId: session.userId,
    workspaceId: session.workspaceId,
    role: "member" as const,
    expiresAt: session.expiresAt,
  };
  const locales: unknown[] = [];
  const identity = {
    resolveWebSession: async () => session,
    renewWebSession: async () => null,
    signInWithExternalIdentity: async () => ({ ...signedIn, via: "linked" }),
    setUserLocale: async (...args: unknown[]) => {
      locales.push(args);
    },
    findWorkspace: async (id: string) => ({
      id,
      slug: "ws",
      name: "ws",
      settings: {},
      createdAt: new Date(),
      primaryOwnerUserId: null,
      primaryOwnerName: null,
    }),
    keysRevokedByAdmin: async () => [],
    primaryOwnerGivenBy: async () => null,
    newAdminsToldTo: async () => [],
    teamManagersMadeAt: async () => null,
  } as unknown as IdentityStore;
  const provider: LoginProvider = {
    id: PROVIDER_ID,
    displayName: "Mock",
    issuer: idp.issuer,
    authorizationEndpoint: `${at}/authorize`,
    tokenEndpoint: `${at}/token`,
    jwksUri: `${at}/jwks`,
    userinfoEndpoint: null,
    signingAlgs: ["RS256"],
    issParameterRequired: false,
    clientId: CLIENT_ID,
    tokenAuthMethod: "client_secret_post",
    allowedDomains: [],
    jitRole: null,
    requireVerifiedEmail: true,
    enabled: true,
    configRevision: 1,
  };
  const providers: LoginProviderStore = {
    listEnabled: async () => [provider],
    findForSignIn: async () => ({ provider, clientSecret: CLIENT_KEY }),
  };
  const renames: Parameters<ProfileStore["renameSelf"]>[0][] = [];
  const fills: Parameters<ProfileStore["fillBlankName"]>[0][] = [];
  const photos: (Photo | null)[] = [];
  const profiles: ProfileStore = {
    renameSelf: async (input) => {
      renames.push(input);
      return { outcome: "saved" };
    },
    fillBlankName: async (input) => {
      fills.push(input);
    },
    syncPhoto: async (_, photo) => {
      photos.push(photo);
    },
    photoVersions: async () => new Map(),
    readPhoto: async () => null,
    ...options.profiles,
  };
  const syncs: Promise<void>[] = [];
  const sync = createGooglePhotoSync({
    profiles,
    request: async () => {
      const bytes = await (options.fetchPhoto ?? (async () => PNG))();
      return { status: 200, text: "", bytes, headers: new Headers() };
    },
  });
  const auth = {
    identity,
    providers: createProviderLogin({
      providers,
      consoleOrigin: "http://localhost:5173",
      flowKey: randomBytes(32),
    }),
    loginMethods: {
      inviteForSignUp: async () => ({
        outcome: "pending",
        inviteId: randomUUID(),
      }),
      signUpWithInvite: async () =>
        options.joins ?? { ...signedIn, via: "invite" },
      changes: async () => [],
    } as unknown as LoginMethodStore,
    passwords: new PasswordChecks(),
    profiles,
    syncPhoto: (...args: Parameters<typeof sync>) => {
      const run = sync(...args);
      syncs.push(run);
      return run;
    },
  };
  const app = createApiApp({
    identity,
    keyStore: { find: async () => null },
    photoVersions: profiles.photoVersions,
    registerPublicRoutes: (router) => registerPublicAuthRoutes(router, auth),
    registerRoutes: (router) => registerAuthRoutes(router, auth),
  });
  const send = (method: string, path: string, body?: unknown, cookie = "") =>
    app.request(path, {
      method,
      headers: {
        [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
        "Content-Type": "application/json",
        Cookie: cookie || `${WEB_SESSION_COOKIE_NAME}=${made()}`,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  /** A whole provider sign-in, as a browser goes through it. */
  const signIn = async (
    claims: Partial<MockOidcClaims>,
    flow: "start" | "invite/start" = "start",
  ) => {
    const started = await send(
      "POST",
      `/v1/auth/providers/${PROVIDER_ID}/${flow}`,
      flow === "start"
        ? undefined
        : { invite_token: randomBytes(32).toString("base64url") },
    );
    const { authorization_url } = await started.json();
    const cookie = started.headers
      .getSetCookie()
      .map((set) => set.split(";")[0] ?? "")
      .find((set) => set.startsWith(`${LOGIN_FLOW_COOKIE_NAME}=`));
    const back = await idp.authorize(authorization_url, {
      sub: "1001",
      email: "alice@example.com",
      ...claims,
    });
    return send(
      "POST",
      "/v1/auth/oidc/callback",
      { provider_id: PROVIDER_ID, ...back },
      cookie,
    );
  };
  return { send, signIn, session, renames, fills, photos, locales, syncs };
}

describe("PATCH /v1/auth/me", () => {
  test("a person renames themselves, and nothing else changes", async () => {
    const h = harness();
    const answer = await h.send("PATCH", "/v1/auth/me", {
      display_name: "  김서연 ",
    });
    expect(answer.status).toBe(204);
    expect(h.renames).toEqual([
      {
        userId: h.session.userId,
        workspaceId: h.session.workspaceId,
        displayName: "김서연",
        receiptId: expect.any(String),
        requestId: answer.headers.get("X-Request-Id") as string,
      },
    ]);
    expect(h.locales).toEqual([]);
  });

  test("a language alone renames nobody", async () => {
    const h = harness();
    await h.send("PATCH", "/v1/auth/me", { locale: "ko" });
    expect(h.renames).toEqual([]);
    expect(h.locales).toEqual([[h.session.userId, "ko"]]);
  });

  test("no body names another person, and a name that breaks the rule is not saved", async () => {
    const h = harness();
    const someone = randomUUID();
    for (const body of [
      {},
      { display_name: "Eve", user_id: someone },
      { display_name: "Eve", id: someone },
      { display_name: " " },
      { display_name: "Eve\nadmin" },
      { display_name: "a".repeat(65) },
    ]) {
      expect((await h.send("PATCH", "/v1/auth/me", body)).status).toBe(400);
    }
    const query = `/v1/auth/me?user_id=${someone}`;
    await h.send("PATCH", query, { display_name: "Eve" });
    expect(h.renames.map((rename) => rename.userId)).toEqual([
      h.session.userId,
    ]);
  });

  test("a person who stopped being a member meanwhile is refused, and their language stays", async () => {
    const h = harness({
      profiles: { renameSelf: async () => ({ outcome: "not_member" }) },
    });
    const answer = await h.send("PATCH", "/v1/auth/me", {
      display_name: "Eve",
      locale: "ko",
    });
    expect(answer.status).toBe(403);
    expect(h.locales).toEqual([]);
  });
});

describe("GET /v1/auth/me", () => {
  test("names the photo's address, which changes with the photo, and no address without one", async () => {
    let version: string | null = null;
    const h = harness({
      profiles: {
        photoVersions: async (_, [userId = ""]) =>
          new Map(version === null ? [] : [[userId, version]]),
      },
    });
    const user = async () =>
      authMeResponseSchema.parse(
        await (await h.send("GET", "/v1/auth/me")).json(),
      ).user;
    expect(await user()).not.toHaveProperty("photo_url");
    version = "a1";
    expect((await user())?.photo_url).toBe(
      `/v1/members/${h.session.userId}/photo?v=a1`,
    );
  });
});

describe("a Google sign-in", () => {
  test.each(["start", "invite/start"] as const)(
    "offers the account's name and brings its photo (%s)",
    async (flow) => {
      const h = harness();
      const answer = await h.signIn(
        { name: " Alice\nKim ", picture: PICTURE },
        flow,
      );
      expect(answer.status).toBe(200);
      expect(h.fills).toMatchObject([
        {
          userId: h.session.userId,
          workspaceId: h.session.workspaceId,
          displayName: "Alice Kim",
        },
      ]);
      await Promise.all(h.syncs);
      expect(h.photos).toEqual([{ contentType: "image/png", bytes: PNG }]);
    },
  );

  test("ends without waiting for a photo server that never answers", async () => {
    let answerPhoto = (_: Buffer) => {};
    const h = harness({
      fetchPhoto: () =>
        new Promise((resolve) => {
          answerPhoto = resolve;
        }),
    });
    const answer = await h.signIn({ picture: PICTURE });
    expect(answer.status).toBe(200);
    expect(answer.headers.getSetCookie().join()).toContain(
      WEB_SESSION_COOKIE_NAME,
    );
    expect(h.syncs).toHaveLength(1);
    expect(h.photos).toEqual([]);
    answerPhoto(PNG);
    await Promise.all(h.syncs);
    expect(h.photos).toHaveLength(1);
  });

  test("succeeds when neither the name nor the photo can be stored", async () => {
    const down = async () => {
      throw new Error("connection lost");
    };
    const h = harness({ profiles: { fillBlankName: down, syncPhoto: down } });
    const answer = await h.signIn({ name: "Alice", picture: PICTURE });
    expect(answer.status).toBe(200);
    await Promise.all(h.syncs);
  });

  test("from an invite is refused alike for an invite that ended and an account that is a member's, and changes nobody", async () => {
    const answers: unknown[] = [];
    for (const outcome of ["invite_gone", "listed_as_member"] as const) {
      const h = harness({ joins: { outcome } });
      const answer = await h.signIn({ name: "Alice" }, "invite/start");
      expect(answer.status).toBe(401);
      const { error } = await answer.json();
      answers.push({ ...error, request_id: null });
      expect(h.fills).toEqual([]);
    }
    expect(answers[0]).toMatchObject({ code: "UNAUTHORIZED", details: null });
    expect(answers[1]).toEqual(answers[0]);
  });

  test("offers no name when Google gives none", async () => {
    const h = harness();
    await h.signIn({ name: " \u200b " });
    expect(h.fills).toEqual([]);
  });

  test("another provider's name and picture change nothing", async () => {
    const h = harness({ idp: other });
    const answer = await h.signIn({ name: "Alice", picture: PICTURE });
    expect(answer.status).toBe(200);
    await Promise.all(h.syncs);
    expect(h.fills).toEqual([]);
    expect(h.photos).toEqual([]);
  });
});
