import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  authMeResponseSchema,
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  countSessionsResponseSchema,
  createSessionResponseSchema,
  getSessionResponseSchema,
  listSessionsResponseSchema,
  type RoutineLocalTime,
  type RoutineTimeZone,
  SESSION_SCOPE_VALUES,
  sessionShareSchema,
  WEB_SESSION_COOKIE_NAME,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  agentReleases,
  agents,
  apiKeys,
  createDatabaseAgentAuthority,
  createDatabaseIdentityReader,
  createPostgresAgentStore,
  createPostgresDecisionLog,
  createPostgresSessionControl,
  createPostgresSessionReader,
  createPostgresSessionShareStore,
  createPostgresSessionUnitOfWork,
  type Database,
  DatabaseIdentityStore,
  memberships,
  memberTeamMembers,
  memberTeams,
  routines,
  sessions,
  slackInstallations,
  users,
  webSessions,
  workspaces,
} from "@werft-ai/db";
import {
  fixtureTeam,
  holdFixtureTeam,
} from "@werft-ai/db/testing/fixture-team";
import {
  createAuthorizationPolicy,
  createSessionService,
  createSessionShareService,
  type SessionCatalog,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import {
  createTempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { and, eq } from "drizzle-orm";
import { drizzle as drizzlePostgres } from "drizzle-orm/node-postgres";
import { drizzle } from "drizzle-orm/pglite";
import { Pool } from "pg";
import { testCatalog } from "../testing/catalog.ts";
import {
  agentOfRelease,
  allowRepositories,
  releaseIn,
  sessionReleases,
} from "../testing/releases.ts";
import { createApiApp } from "./app.ts";
import { generateWebSessionToken, hashWebSessionToken } from "./auth.ts";
import { DatabaseApiKeyStore, generateApiKey, hashApiKey } from "./keys.ts";
import { PasswordChecks } from "./password-checks.ts";
import { registerAuthRoutes } from "./routes/access-control/auth.ts";
import { registerSessionShareRoutes } from "./routes/access-control/session-shares.ts";
import { registerSessionRoutes } from "./routes/sessions/sessions.ts";

// Who sees a new session is chosen as it opens, and a person signed in to
// the console has that choice kept for their next one in the workspace.

const ENGINES = testDatabaseUrl() ? ["PostgreSQL"] : ["PGlite"];

const catalog: SessionCatalog = testCatalog({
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
});

type Scope = "private" | "workspace";

for (const engine of ENGINES) {
  describe(`a new session's share scope, chosen and remembered (${engine})`, () => {
    let db: Database;
    let close = async () => {};
    let app: ReturnType<typeof createApiApp>;
    const workspaceId = randomUUID();
    const otherWorkspaceId = randomUUID();
    let releaseId = "";
    let storageLimitBytes = 1e15;

    beforeAll(async () => {
      if (engine === "PGlite") {
        const client = await migratedPGlite();
        db = drizzle(client, { schema }) as unknown as Database;
        close = () => client.close();
      } else {
        const database = await createTempDatabase({
          prefix: "new_session_share_scope",
        });
        const pool = new Pool({ connectionString: database.url, max: 8 });
        db = drizzlePostgres(pool, { schema });
        close = async () => {
          await pool.end();
          await database.drop();
        };
      }
      await db.insert(workspaces).values([
        { id: workspaceId, slug: "acme", name: "Acme" },
        { id: otherWorkspaceId, slug: "other", name: "Other" },
      ]);
      releaseId = await releaseIn(db, workspaceId);
      await allowRepositories(db, workspaceId, ["sample-app"]);
      // Everyone below is inside the agent, so the share alone decides who
      // sees a session.
      await holdFixtureTeam(db, workspaceId);
      const identity = new DatabaseIdentityStore(db);
      const authorization = createAuthorizationPolicy({
        identity: createDatabaseIdentityReader(db),
        agents: createDatabaseAgentAuthority(db),
        sessions: createPostgresSessionShareStore(db),
        decisions: createPostgresDecisionLog(db),
      });
      const service = createSessionService({
        place: { observe: async () => {} },
        // Read on every start, so a test can fill the installation's storage.
        limits: async () => ({
          storageLimitBytes,
          sessionCostLimitUsd: 1_000,
          sessionTokenLimit: null,
        }),
        authorization,
        inputs: createPostgresSessionUnitOfWork(db),
        controls: createPostgresSessionControl(db),
        reader: createPostgresSessionReader(db),
        catalog,
        releases: sessionReleases(db, catalog),
      });
      app = createApiApp({
        keyStore: new DatabaseApiKeyStore(db),
        identity,
        authorization,
        registerRoutes: (router) => {
          registerAuthRoutes(router, {
            identity,
            passwords: new PasswordChecks(),
          });
          registerSessionRoutes(router, service);
          registerSessionShareRoutes(
            router,
            createSessionShareService({
              authorization,
              store: createPostgresSessionShareStore(db),
            }),
            service,
          );
        },
      });
    }, 60_000);
    afterAll(() => close());

    type Person = {
      userId: string;
      web: Record<string, string>;
      key: () => Promise<Record<string, string>>;
    };

    /** A member (or owner) of the workspace, inside the agent, signed in. */
    async function person(role: "member" | "owner" = "member") {
      const userId = randomUUID();
      await db.insert(users).values({
        id: userId,
        email: `${userId}@example.com`,
        displayName: userId.slice(0, 8),
      });
      await db.insert(memberships).values({ workspaceId, userId, role });
      await db.insert(memberTeamMembers).values({
        id: randomUUID(),
        workspaceId,
        role: "manager",
        teamId: await fixtureTeam(db, workspaceId),
        userId,
      });
      const token = generateWebSessionToken();
      await db.insert(webSessions).values({
        id: randomUUID(),
        userId,
        tokenHash: hashWebSessionToken(token),
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      });
      const web = {
        [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
        Cookie: `${WEB_SESSION_COOKIE_NAME}=${token}`,
      };
      // The person's own API key in the workspace.
      const key = async () => {
        const plaintext = generateApiKey();
        await db.insert(apiKeys).values({
          id: randomUUID(),
          ownerId: workspaceId,
          workspaceId,
          keyHash: hashApiKey(plaintext),
          scopes: [...SESSION_SCOPE_VALUES],
          kind: "personal",
          createdByUserId: userId,
        });
        return { Authorization: `Bearer ${plaintext}` };
      };
      return { userId, web, key } satisfies Person;
    }

    const send = (
      method: string,
      path: string,
      headers: Record<string, string>,
      body?: unknown,
    ) =>
      app.request(path, {
        method,
        headers: { "Content-Type": "application/json", ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });

    /** Starts a session; `scope` undefined sends no share_scope. */
    const start = async (
      headers: Record<string, string>,
      scope: string | undefined,
      key: string = randomUUID(),
      extra: Record<string, unknown> = {},
    ) =>
      send(
        "POST",
        "/v1/sessions",
        { ...headers, "Idempotency-Key": key },
        {
          ...(extra.preview === true
            ? { settings_id: releaseId }
            : { agent_id: await agentOfRelease(db, releaseId) }),
          repository_id: "sample-app",
          message: "Summarise the minutes.",
          ...(scope === undefined ? {} : { share_scope: scope }),
          ...extra,
        },
      );

    async function started(response: Response): Promise<string> {
      expect(response.status).toBe(201);
      return createSessionResponseSchema.parse(await response.json())
        .session_id;
    }

    /** What /v1/auth/me tells the console a new session starts with. */
    async function defaultOf(who: Person): Promise<Scope | undefined> {
      const response = await send("GET", "/v1/auth/me", who.web);
      expect(response.status).toBe(200);
      return authMeResponseSchema.parse(await response.json()).session_defaults
        ?.share_scope;
    }

    /** The stored choice: null until the person first chooses. */
    async function stored(who: Person, workspace = workspaceId) {
      const [row] = await db
        .select({ scope: memberships.newSessionShareScope })
        .from(memberships)
        .where(
          and(
            eq(memberships.workspaceId, workspace),
            eq(memberships.userId, who.userId),
          ),
        );
      return row?.scope;
    }

    async function shareOf(who: Person, sessionId: string) {
      const response = await send(
        "GET",
        `/v1/sessions/${sessionId}/share`,
        who.web,
      );
      expect(response.status).toBe(200);
      const share = sessionShareSchema.parse(await response.json());
      return { scope: share.scope, revision: share.revision };
    }

    async function sees(who: Person, sessionId: string) {
      const detail = await send("GET", `/v1/sessions/${sessionId}`, who.web);
      const list = await send("GET", "/v1/sessions", who.web);
      expect(list.status).toBe(200);
      const listed = listSessionsResponseSchema
        .parse(await list.json())
        .items.some((item) => item.id === sessionId);
      return { detail: detail.status, listed };
    }

    test("a first-time person has no choice kept and is told workspace; a session opened as such is workspace at revision 0", async () => {
      const ada = await person();
      expect(await stored(ada)).toBeNull();
      expect(await defaultOf(ada)).toBe("workspace");
      const sessionId = await started(await start(ada.web, "workspace"));
      expect(await shareOf(ada, sessionId)).toEqual({
        scope: "workspace",
        revision: 0,
      });
      expect(await stored(ada)).toBe("workspace");
    });

    test("pages and counts the ended union and withholds routine provenance outside its agent", async () => {
      const opener = await person("owner");
      const viewer = await person();
      await db
        .delete(memberTeamMembers)
        .where(eq(memberTeamMembers.userId, viewer.userId));
      const title = randomUUID();
      const matching: string[] = [];
      for (const [status, admissionState, scope, visible] of [
        ["idle", "closed", "workspace", true],
        ["stopped", "stopped", "workspace", true],
        ["failed", "stopped", "workspace", true],
        ["failed", "recovery_required", "workspace", false],
        ["idle", "active", "workspace", false],
        ["stopped", "closed", "private", false],
      ] as const) {
        const id = await started(
          await start(opener.web, scope, randomUUID(), { title }),
        );
        await db
          .update(sessions)
          .set({ status, admissionState })
          .where(eq(sessions.id, id));
        if (visible) matching.push(id);
      }
      const [sessionId] = matching;
      if (!sessionId) throw new Error("Missing closed session fixture");
      const [release] = await db
        .select({ agentId: agentReleases.agentId })
        .from(agentReleases)
        .where(eq(agentReleases.id, releaseId));
      if (!release) throw new Error("Missing release fixture");
      const installationId = randomUUID();
      await db.insert(slackInstallations).values({
        id: installationId,
        workspaceId,
        appId: "A0END",
        teamId: "T0END",
      });
      const routine = { id: randomUUID(), name: "Daily report" };
      await db.insert(routines).values({
        ...routine,
        workspaceId,
        agentId: release.agentId,
        installationId,
        channelId: "C0END",
        instructions: "Summarise the minutes.",
        schedule: { kind: "daily", time: "09:00" as RoutineLocalTime },
        timeZone: "Asia/Seoul" as RoutineTimeZone,
        state: "on",
      });
      await db
        .update(sessions)
        .set({
          requesterKind: "routine",
          requesterId: routine.id,
          // A person's title: the routine's own name would not find it here.
          titleRenamedAt: new Date(),
        })
        .where(eq(sessions.id, sessionId));

      const filter = `?status=idle,stopped,failed&admission_state=closed,stopped&q=${title}`;
      const items = [];
      let cursor = "";
      for (let pageNumber = 0; pageNumber < matching.length; pageNumber++) {
        const response = await send(
          "GET",
          `/v1/sessions${filter}&limit=1${cursor}`,
          viewer.web,
        );
        expect(response.status).toBe(200);
        const page = listSessionsResponseSchema.parse(await response.json());
        expect(page.items).toHaveLength(1);
        items.push(...page.items);
        cursor =
          page.next_cursor === null
            ? ""
            : `&cursor=${encodeURIComponent(page.next_cursor)}`;
      }
      expect(cursor).toBe("");
      expect(items.map((item) => item.id).sort()).toEqual(matching.sort());
      expect(
        items.find((item) => item.id === sessionId)?.routine_source,
      ).toEqual({ withheld: true });
      expect(
        items
          .filter((item) => item.id !== sessionId)
          .every((item) => item.routine_source === null),
      ).toBe(true);

      const totals = await send(
        "GET",
        `/v1/sessions/counts${filter}`,
        viewer.web,
      );
      expect(totals.status).toBe(200);
      expect(
        countSessionsResponseSchema.parse(await totals.json()),
      ).toMatchObject({
        counts: { idle: 1, stopped: 1, failed: 1 },
        total: 3,
      });
      for (const [who, source] of [
        [
          opener,
          {
            id: routine.id,
            name: routine.name,
            schedule_text: "Daily at 09:00 (Asia/Seoul)",
          },
        ],
        [viewer, { withheld: true }],
      ] as const) {
        const response = await send(
          "GET",
          `/v1/sessions/${sessionId}`,
          who.web,
        );
        expect(response.status).toBe(200);
        expect(
          getSessionResponseSchema.parse(await response.json()).routine_source,
        ).toEqual(source);
      }
    });

    test("opened as private: only its creator sees it, another member and an owner get not_found; the creator's next /v1/auth/me says private", async () => {
      const ada = await person();
      const bob = await person();
      const admin = await person("owner");
      const sessionId = await started(await start(ada.web, "private"));
      expect((await shareOf(ada, sessionId)).scope).toBe("private");
      expect(await sees(ada, sessionId)).toEqual({ detail: 200, listed: true });
      for (const other of [bob, admin]) {
        expect(await sees(other, sessionId)).toEqual({
          detail: 404,
          listed: false,
        });
      }
      expect(await defaultOf(ada)).toBe("private");
    });

    test("opened again as workspace, the kept choice goes back to workspace", async () => {
      const ada = await person();
      await started(await start(ada.web, "private"));
      expect(await defaultOf(ada)).toBe("private");
      await started(await start(ada.web, "workspace"));
      expect(await defaultOf(ada)).toBe("workspace");
      expect(await stored(ada)).toBe("workspace");
    });

    test("one person's choice is not another's: B in the same workspace keeps none", async () => {
      const ada = await person();
      const bob = await person();
      await started(await start(ada.web, "private"));
      expect(await stored(bob)).toBeNull();
      expect(await defaultOf(bob)).toBe("workspace");
    });

    test("one workspace's choice is not another's: the same person keeps none in W2", async () => {
      const ada = await person();
      await db.insert(memberships).values({
        workspaceId: otherWorkspaceId,
        userId: ada.userId,
        role: "member",
        // After the first, so a sign-in still lands in the first workspace.
        createdAt: new Date(Date.now() + 60 * 60 * 1000),
      });
      await started(await start(ada.web, "private"));
      expect(await stored(ada)).toBe("private");
      expect(await stored(ada, otherWorkspaceId)).toBeNull();
    });

    test("an API key's private opens a private session and leaves its person's kept choice as it was", async () => {
      const ada = await person();
      const key = await ada.key();
      const sessionId = await started(await start(key, "private"));
      expect((await shareOf(ada, sessionId)).scope).toBe("private");
      expect(await stored(ada)).toBeNull();
      await started(await start(ada.web, "workspace"));
      await started(await start(key, "private"));
      expect(await stored(ada)).toBe("workspace");
    });

    test("an agent key's session is no person's: private is refused with its reason as it opens and after, and changes nothing", async () => {
      const [release] = await db
        .select({ agentId: agentReleases.agentId })
        .from(agentReleases)
        .where(eq(agentReleases.id, releaseId));
      const plaintext = generateApiKey();
      await db.insert(apiKeys).values({
        id: randomUUID(),
        ownerId: workspaceId,
        workspaceId,
        keyHash: hashApiKey(plaintext),
        scopes: [...SESSION_SCOPE_VALUES],
        kind: "agent",
        agentId: release?.agentId ?? "",
        createdByUserId: (await person()).userId,
      });
      const key = { Authorization: `Bearer ${plaintext}` };
      const reason = async (response: Response) => ({
        status: response.status,
        reason: (await response.json()).error?.details?.reason_code,
      });
      const count = async () => (await db.select().from(sessions)).length;
      const before = await count();
      expect(await reason(await start(key, "private"))).toEqual({
        status: 400,
        reason: "session_without_starter",
      });
      expect(await count()).toBe(before);

      const sessionId = await started(await start(key, "workspace"));
      const admin = await person("owner");
      expect(
        await reason(
          await send("POST", `/v1/sessions/${sessionId}/share`, admin.web, {
            scope: "private",
          }),
        ),
      ).toEqual({ status: 409, reason: "session_without_starter" });
      expect(await shareOf(admin, sessionId)).toEqual({
        scope: "workspace",
        revision: 0,
      });
    });

    test("a request without share_scope opens workspace-wide even when the sender's kept choice is private, and keeps it", async () => {
      const ada = await person();
      await started(await start(ada.web, "private"));
      const fromWeb = await started(await start(ada.web, undefined));
      const fromKey = await started(await start(await ada.key(), undefined));
      for (const sessionId of [fromWeb, fromKey]) {
        expect(await shareOf(ada, sessionId)).toEqual({
          scope: "workspace",
          revision: 0,
        });
      }
      expect(await stored(ada)).toBe("private");
    });

    test("continuing in a team session (remember_share_scope: false) opens as sent and leaves the kept choice as it was", async () => {
      const ada = await person();
      await started(await start(ada.web, "private"));
      expect(await stored(ada)).toBe("private");
      const continued = { remember_share_scope: false };
      const team = await started(
        await start(ada.web, "workspace", randomUUID(), continued),
      );
      expect(await shareOf(ada, team)).toEqual({
        scope: "workspace",
        revision: 0,
      });
      expect(await stored(ada)).toBe("private");
      expect(await defaultOf(ada)).toBe("private");
      // Never chosen in the new-session window, nothing is kept either.
      const bob = await person();
      const mine = await started(
        await start(bob.web, "private", randomUUID(), continued),
      );
      expect((await shareOf(bob, mine)).scope).toBe("private");
      expect(await stored(bob)).toBeNull();
    });

    test("a preview stays private and changes no kept choice, whatever it sends", async () => {
      const admin = await person("owner");
      const [release] = await db
        .select({ agentId: agentReleases.agentId })
        .from(agentReleases)
        .where(eq(agentReleases.id, releaseId));
      const agentId = release?.agentId ?? "";
      const activate = (activeReleaseId: string | null) =>
        db
          .update(agents)
          .set({
            activeReleaseId,
            activationRevision: activeReleaseId === null ? -1 : 0,
          })
          .where(eq(agents.id, agentId));
      // Only an agent not published yet has previews.
      await activate(null);
      try {
        const sessionId = await started(
          await start(admin.web, "workspace", randomUUID(), { preview: true }),
        );
        expect((await shareOf(admin, sessionId)).scope).toBe("private");
        expect(await stored(admin)).toBeNull();
      } finally {
        await activate(releaseId);
      }
    });

    test("a refused start keeps no choice, and a replay of the same key writes none again", async () => {
      const ada = await person();
      const [release] = await db
        .select({ agentId: agentReleases.agentId })
        .from(agentReleases)
        .where(eq(agentReleases.id, releaseId));
      const agentId = release?.agentId ?? "";
      await db
        .update(agents)
        .set({ status: "paused" })
        .where(eq(agents.id, agentId));
      try {
        const refused = await start(ada.web, "private");
        expect(refused.status).toBe(409);
        expect(await stored(ada)).toBeNull();
      } finally {
        await db
          .update(agents)
          .set({ status: "active" })
          .where(eq(agents.id, agentId));
      }
      const key = randomUUID();
      const first = await started(await start(ada.web, "private", key));
      await started(await start(ada.web, "workspace"));
      expect(await stored(ada)).toBe("workspace");
      // The same key and body give the first session back and write nothing.
      expect(await started(await start(ada.web, "private", key))).toBe(first);
      expect(await stored(ada)).toBe("workspace");
      // Another scope under that key is another body.
      expect((await start(ada.web, "workspace", key)).status).toBe(409);
    });

    test("a start the installation's full storage refuses, inside the transaction, keeps no choice", async () => {
      const ada = await person();
      await started(await start(ada.web, "private"));
      expect(await stored(ada)).toBe("private");
      storageLimitBytes = 1;
      try {
        const refused = await start(ada.web, "workspace");
        expect(refused.status).toBe(413);
        expect(await stored(ada)).toBe("private");
      } finally {
        storageLimitBytes = 1e15;
      }
      await started(await start(ada.web, "workspace"));
      expect(await stored(ada)).toBe("workspace");
    });

    test("changing a session's share later leaves the kept choice as it was", async () => {
      const ada = await person();
      // A private session is not widened, so the change is a narrowing.
      const sessionId = await started(await start(ada.web, "workspace"));
      const changed = await send(
        "POST",
        `/v1/sessions/${sessionId}/share`,
        ada.web,
        { scope: "private" },
      );
      expect(changed.status).toBe(200);
      expect((await shareOf(ada, sessionId)).scope).toBe("private");
      expect(await stored(ada)).toBe("workspace");
    });

    test("private_channel, people, team or anything else is 400 and keeps nothing", async () => {
      const ada = await person();
      for (const scope of ["private_channel", "people", "team", "everyone"]) {
        const response = await start(ada.web, scope);
        expect({ scope, status: response.status }).toEqual({
          scope,
          status: 400,
        });
      }
      expect(await stored(ada)).toBeNull();
    });

    test("an agent's audience_limited: false while its managing team is the holding team, true on a team of its own", async () => {
      const [release] = await db
        .select({ agentId: agentReleases.agentId })
        .from(agentReleases)
        .where(eq(agentReleases.id, releaseId));
      const agentId = release?.agentId ?? "";
      const store = createPostgresAgentStore(db);
      const read = async () =>
        (await store.get(workspaceId, agentId))?.agent.audience_limited;
      expect(await read()).toBe(false);
      const holding = await fixtureTeam(db, workspaceId);
      const teamId = randomUUID();
      await db
        .insert(memberTeams)
        .values({ id: teamId, workspaceId, name: "research" });
      // An agent keeps someone to administer it.
      await db.insert(memberTeamMembers).values({
        id: randomUUID(),
        workspaceId,
        role: "manager",
        teamId,
        userId: (await person()).userId,
      });
      await db
        .update(agents)
        .set({ managingTeamId: teamId })
        .where(eq(agents.id, agentId));
      try {
        expect(await read()).toBe(true);
      } finally {
        await db
          .update(agents)
          .set({ managingTeamId: holding })
          .where(eq(agents.id, agentId));
      }
    });
  });
}
