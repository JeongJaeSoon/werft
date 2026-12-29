import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { asc, isNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  loginMethods,
  loginSettings,
  webSessions,
  workspaces,
} from "../schema.ts";
import { idOf, person } from "../testing/people.ts";
import { endOthersPasswordSessions } from "./login-settings.ts";

let client: PGlite;
let db: Database;
let primary: string;
beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  const ws = randomUUID();
  await db.insert(workspaces).values({ id: ws, slug: "ws", name: "ws" });
  primary = idOf(await person(db, ws, "owner"));
  const earlier = idOf(await person(db, ws, "owner"));
  // Of each, a session by password, one from before a session recorded its
  // method, and one by a provider.
  for (const [who, userId] of [
    ["earlier", earlier],
    ["primary", primary],
  ] as const) {
    const method = async (kind: "password" | "oidc") => {
      const id = randomUUID();
      const outside = kind === "password" ? null : who;
      await db
        .insert(loginMethods)
        .values({ id, userId, kind, issuer: outside, subject: outside });
      return id;
    };
    for (const [name, loginMethodId] of [
      ["old", null],
      ["password", await method("password")],
      ["provider", await method("oidc")],
    ] as const) {
      await db.insert(webSessions).values({
        id: randomUUID(),
        userId,
        tokenHash: crypto.getRandomValues(Buffer.alloc(32)),
        expiresAt: new Date(Date.now() + 60_000),
        userAgent: `${who} ${name}`,
        loginMethodId,
      });
    }
  }
}, 60_000);
afterEach(() => client.close());

const signedIn = async () =>
  (
    await db
      .select({ name: webSessions.userAgent })
      .from(webSessions)
      .where(isNull(webSessions.revokedAt))
      .orderBy(asc(webSessions.userAgent))
  ).map((row) => row.name);
const PRIMARY = ["primary old", "primary password", "primary provider"];

test("while passwords are closed, only who still signs in with one keeps a password session", async () => {
  await db
    .update(loginSettings)
    .set({ passwordLogin: "emergency_only", emergencyLoginUserId: primary });
  expect(await endOthersPasswordSessions(db)).toBe(2);
  expect(await signedIn()).toEqual(["earlier provider", ...PRIMARY]);
  expect(await endOthersPasswordSessions(db)).toBe(0);
});

test("while passwords are open nobody is signed out", async () => {
  await db.update(loginSettings).set({ emergencyLoginUserId: primary });
  expect(await endOthersPasswordSessions(db)).toBe(0);
  expect(await signedIn()).toEqual([
    "earlier old",
    "earlier password",
    "earlier provider",
    ...PRIMARY,
  ]);
});
