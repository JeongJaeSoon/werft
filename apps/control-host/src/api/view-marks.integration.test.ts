import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  viewMarkResponseSchema,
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
const HOME = "/v1/auth/me/view-marks/home";

for (const engine of ENGINES) {
  describe(`a person's view marks over the API (${engine})`, () => {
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
        const database = await createTempDatabase({ prefix: "view_marks" });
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

    async function signedIn(name: string) {
      const userId = randomUUID();
      await db.insert(users).values({
        id: userId,
        email: `${name}@example.com`,
        displayName: name,
      });
      await db
        .insert(memberships)
        .values({ workspaceId, userId, role: "member" });
      const token = generateWebSessionToken();
      await db.insert(webSessions).values({
        id: randomUUID(),
        userId,
        tokenHash: hashWebSessionToken(token),
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      });
      const headers = {
        ...BROWSER,
        Cookie: `${WEB_SESSION_COOKIE_NAME}=${token}`,
      };
      const read = async () => {
        const response = await app.request(HOME, { headers });
        expect(response.status).toBe(200);
        return viewMarkResponseSchema.parse(await response.json()).seen_at;
      };
      const mark = async (seenAt: string) => {
        const response = await app.request(HOME, {
          method: "PUT",
          headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify({ seen_at: seenAt }),
        });
        expect(response.status).toBe(200);
        return viewMarkResponseSchema.parse(await response.json()).seen_at;
      };
      return { read, mark };
    }

    const hoursAgo = (hours: number) =>
      new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();

    test("a mark round-trips for its person only, and never moves back", async () => {
      const ada = await signedIn("ada");
      const bob = await signedIn("bob");
      const later = hoursAgo(1);

      expect(await ada.read()).toBeNull();
      expect(await ada.mark(later)).toBe(later);
      expect(await ada.mark(hoursAgo(4))).toBe(later);
      expect(await ada.read()).toBe(later);
      expect(await bob.read()).toBeNull();
    });

    test("marks sent at once keep the latest, whatever order they land in", async () => {
      const ada = await signedIn("ada");
      const latest = hoursAgo(1);
      const times = [hoursAgo(5), latest, hoursAgo(3), hoursAgo(2)];

      await Promise.all(times.map((time) => ada.mark(time)));

      expect(await ada.read()).toBe(latest);
    });
  });
}
