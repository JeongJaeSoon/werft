import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import type { WebSessionId } from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import {
  createTempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { eq } from "drizzle-orm";
import { drizzle as drizzlePostgres } from "drizzle-orm/node-postgres";
import { drizzle } from "drizzle-orm/pglite";
import { Pool } from "pg";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  loginMethods,
  memberships,
  users,
  webSessions,
  workspaces,
} from "../schema.ts";
import { seedLoginProvider } from "../testing/login-provider.ts";
import {
  listLoginSessions,
  revokeLoginSession,
  revokeOtherLoginSessions,
} from "./login-sessions.ts";

const ENGINES = testDatabaseUrl() ? ["PostgreSQL"] : ["PGlite"];
const ISSUER = "https://idp.example.com";
const HOUR = 60 * 60 * 1000;

for (const engine of ENGINES) {
  describe(`a person's own sign-ins (${engine})`, () => {
    let db: Database;
    let close = async () => {};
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

    async function session(
      userId: string,
      values: Partial<typeof webSessions.$inferInsert> = {},
    ) {
      const id = randomUUID() as WebSessionId;
      await db.insert(webSessions).values({
        id,
        userId,
        tokenHash: createHash("sha256").update(id).digest(),
        expiresAt: new Date(Date.now() + HOUR),
        ...values,
      });
      return id;
    }

    const revokedAt = async (id: string) =>
      (
        await db
          .select({ at: webSessions.revokedAt })
          .from(webSessions)
          .where(eq(webSessions.id, id))
      )[0]?.at ?? null;

    test("the list holds only the user's live sessions, most recently used first, with how each signed in", async () => {
      const ada = await person("ada");
      const bob = await person("bob");
      const provider = await seedLoginProvider(db, {
        issuer: ISSUER,
        displayName: "Example IdP",
      });
      const password = randomUUID();
      const external = randomUUID();
      await db.insert(loginMethods).values([
        { id: password, userId: ada, kind: "password" },
        {
          id: external,
          userId: ada,
          kind: "oidc",
          issuer: provider.issuer,
          subject: "1001",
        },
      ]);
      const now = Date.now();
      const neverSeen = await session(ada, {
        loginMethodId: password,
        createdAt: new Date(now - 1000),
        userAgent: "Firefox",
      });
      const seenEarlier = await session(ada, {
        loginMethodId: external,
        createdAt: new Date(now - 3 * HOUR),
        lastSeenAt: new Date(now - 2 * HOUR),
      });
      const seenLater = await session(ada, {
        createdAt: new Date(now - 5 * HOUR),
        lastSeenAt: new Date(now - HOUR),
      });
      await session(ada, { revokedAt: new Date(now - 1000) });
      await session(ada, {
        expiresAt: new Date(now - 1000),
        createdAt: new Date(now - 2000),
      });
      await session(bob);

      const listed = await listLoginSessions(db, ada);
      expect(listed.map((row) => row.id)).toEqual([
        seenLater,
        seenEarlier,
        neverSeen,
      ]);
      expect(listed.map((row) => row.loginMethod)).toEqual([
        null,
        { kind: "oidc", providerDisplayName: "Example IdP" },
        { kind: "password", providerDisplayName: null },
      ]);
      expect(listed[2]?.userAgent).toBe("Firefox");
    });

    test("ties in use and age fall back to the id, so the order never wavers", async () => {
      const ada = await person("ada");
      const at = new Date(Date.now() - HOUR);
      const ids = [
        await session(ada, { createdAt: at }),
        await session(ada, { createdAt: at }),
        await session(ada, { createdAt: at }),
      ];
      const listed = await listLoginSessions(db, ada);
      expect(listed.map((row) => row.id)).toEqual([...ids].sort().reverse());
    });

    test("ending one session ends only the user's own", async () => {
      const ada = await person("ada");
      const bob = await person("bob");
      const adas = await session(ada);
      const bobs = await session(bob);

      expect(await revokeLoginSession(db, ada, bobs)).toBe(false);
      expect(await revokedAt(bobs)).toBeNull();

      expect(await revokeLoginSession(db, ada, adas)).toBe(true);
      expect(await revokedAt(adas)).not.toBeNull();
      // Already ended: nothing left to end.
      expect(await revokeLoginSession(db, ada, adas)).toBe(false);
    });

    test("ending the others keeps the one asked from and every other user's", async () => {
      const ada = await person("ada");
      const bob = await person("bob");
      const here = await session(ada);
      const elsewhere = [await session(ada), await session(ada)];
      const bobs = await session(bob);

      expect(await revokeOtherLoginSessions(db, ada, here)).toBe(2);
      expect(await revokedAt(here)).toBeNull();
      for (const id of elsewhere) expect(await revokedAt(id)).not.toBeNull();
      expect(await revokedAt(bobs)).toBeNull();
      expect(await revokeOtherLoginSessions(db, ada, here)).toBe(0);
    });
  });
}
