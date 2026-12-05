import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  listLoginSessionsResponseSchema,
  WEB_SESSION_COOKIE_NAME,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  type Database,
  memberships,
  users,
  webSessions,
  workspaces,
} from "@werft-ai/db";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import {
  createTempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { drizzle as drizzlePostgres } from "drizzle-orm/node-postgres";
import { drizzle } from "drizzle-orm/pglite";
import { Pool } from "pg";
import { createApiApp } from "./app.ts";
import {
  DatabaseIdentityStore,
  generateWebSessionToken,
  hashWebSessionToken,
} from "./auth.ts";
import { PasswordChecks } from "./password-checks.ts";
import { registerAuthRoutes } from "./routes/access-control/auth.ts";

const ENGINES = testDatabaseUrl() ? ["PostgreSQL"] : ["PGlite"];
const BROWSER = { [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE };
const MINE = "/v1/auth/me/login-sessions";

for (const engine of ENGINES) {
  describe(`a person's own sign-ins over the API (${engine})`, () => {
    let db: Database;
    let close = async () => {};
    let app: ReturnType<typeof createApiApp>;
    const workspaceId = randomUUID();

    beforeEach(async () => {
      if (engine === "PGlite") {
        const client = await migratedPGlite();
        db = drizzle(client, { schema }) as unknown as Database;
        close = () => client.close();
      } else {
        const database = await createTempDatabase({ prefix: "login_sessions" });
        const pool = new Pool({ connectionString: database.url, max: 4 });
        db = drizzlePostgres(pool, { schema });
        close = async () => {
          await pool.end();
          await database.drop();
        };
      }
      await db
        .insert(workspaces)
        .values({ id: workspaceId, slug: "acme", name: "Acme" });
      const identity = new DatabaseIdentityStore(db);
      app = createApiApp({
        authMode: "api-key",
        identity,
        keyStore: { find: async () => null },
        registerRoutes: (router) =>
          registerAuthRoutes(router, {
            identity,
            passwords: new PasswordChecks(),
          }),
      });
    }, 60_000);
    afterEach(() => close());

    async function person(name: string) {
      const userId = randomUUID();
      await db.insert(users).values({
        id: userId,
        email: `${name}@example.com`,
        displayName: name,
      });
      await db
        .insert(memberships)
        .values({ workspaceId, userId, role: "member" });
      return userId;
    }

    /** A signed-in browser of the user: the session's id and its cookie. */
    async function signIn(userId: string) {
      const token = generateWebSessionToken();
      const id = randomUUID();
      await db.insert(webSessions).values({
        id,
        userId,
        tokenHash: hashWebSessionToken(token),
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        userAgent: "Mozilla/5.0",
      });
      const cookie = `${WEB_SESSION_COOKIE_NAME}=${token}`;
      const send = (method: string, path: string) =>
        app.request(path, { method, headers: { ...BROWSER, Cookie: cookie } });
      return { id, send };
    }

    const me = async (browser: {
      send: (method: string, path: string) => Response | Promise<Response>;
    }) => (await browser.send("GET", "/v1/auth/me")).status;

    test("the list shows only the caller's sessions, marks the one asking, and holds no address or place", async () => {
      const ada = await person("ada");
      const here = await signIn(ada);
      const there = await signIn(ada);
      const bobs = await signIn(await person("bob"));

      const listed = await here.send("GET", MINE);
      expect(listed.status).toBe(200);
      const raw = (await listed.json()) as {
        sessions: Record<string, unknown>[];
      };
      const body = listLoginSessionsResponseSchema.parse(raw);
      expect(body.sessions.map(({ id, current }) => ({ id, current }))).toEqual(
        expect.arrayContaining([
          { id: here.id, current: true },
          { id: there.id, current: false },
        ]),
      );
      expect(body.sessions).toHaveLength(2);
      expect(body.sessions.map((row) => row.id)).not.toContain(bobs.id);
      for (const row of raw.sessions) {
        expect(Object.keys(row).sort()).toEqual([
          "created_at",
          "current",
          "expires_at",
          "id",
          "last_seen_at",
          "login_method",
          "user_agent",
        ]);
      }
      expect(JSON.stringify(raw)).not.toMatch(
        /"(ip|ip_address|location|city|country)"/,
      );
    });

    test("ending one session makes its cookie answer 401 on the next request; another user's id is 404", async () => {
      const ada = await person("ada");
      const here = await signIn(ada);
      const there = await signIn(ada);
      const bobs = await signIn(await person("bob"));

      const refused = await here.send("DELETE", `${MINE}/${bobs.id}`);
      expect(refused.status).toBe(404);
      expect(await me(bobs)).toBe(200);

      expect((await here.send("DELETE", `${MINE}/${there.id}`)).status).toBe(
        204,
      );
      expect(await me(there)).toBe(401);
      expect(await me(here)).toBe(200);
      expect((await here.send("DELETE", `${MINE}/${there.id}`)).status).toBe(
        404,
      );
    });

    test("ending every other session keeps this one, and a second call ends none", async () => {
      const ada = await person("ada");
      const here = await signIn(ada);
      const elsewhere = [await signIn(ada), await signIn(ada)];
      const bobs = await signIn(await person("bob"));

      const first = await here.send("POST", `${MINE}/revoke-others`);
      expect(first.status).toBe(200);
      expect(await first.json()).toEqual({ sessions_revoked: 2 });
      for (const browser of elsewhere) expect(await me(browser)).toBe(401);
      expect(await me(here)).toBe(200);
      expect(await me(bobs)).toBe(200);

      const second = await here.send("POST", `${MINE}/revoke-others`);
      expect(await second.json()).toEqual({ sessions_revoked: 0 });
    });

    test("ending the session that asks clears its cookie and signs it out", async () => {
      const here = await signIn(await person("ada"));
      const ended = await here.send("DELETE", `${MINE}/${here.id}`);
      expect(ended.status).toBe(204);
      expect(ended.headers.getSetCookie().join()).toContain(
        `${WEB_SESSION_COOKIE_NAME}=;`,
      );
      expect(await me(here)).toBe(401);
    });
  });
}
