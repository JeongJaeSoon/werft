import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { Photo } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  loginMethods,
  memberships,
  receipts,
  userPhotos,
  users,
  webSessions,
  workspaces,
} from "../schema.ts";
import { seedLoginProvider } from "../testing/login-provider.ts";
import { createPostgresLoginMethodStore } from "./login-methods.ts";
import { disableLoginProvider } from "./login-providers.ts";
import { createPostgresProfileStore } from "./profiles.ts";

const ISSUER = "https://accounts.example.invalid";
const OTHER_ISSUER = "https://idp.example.invalid";

let client: PGlite;
let db: Database;
let profiles: ReturnType<typeof createPostgresProfileStore>;
let methods: ReturnType<typeof createPostgresLoginMethodStore>;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  profiles = createPostgresProfileStore(db);
  methods = createPostgresLoginMethodStore(db);
  await seedLoginProvider(db, { issuer: ISSUER });
  await seedLoginProvider(db, { issuer: OTHER_ISSUER });
});

afterAll(async () => {
  await client.close();
});

async function newWorkspace() {
  const id = randomUUID();
  await db
    .insert(workspaces)
    .values({ id, slug: `ws-${id.slice(0, 8)}`, name: "ws" });
  return id;
}

async function newPerson(displayName = "Kim") {
  const workspaceId = await newWorkspace();
  const userId = randomUUID();
  await db.insert(users).values({
    id: userId,
    email: `${userId}@example.invalid`,
    displayName,
    passwordHash: "argon2id$placeholder",
  });
  await db.insert(memberships).values({ workspaceId, userId, role: "member" });
  await db
    .insert(loginMethods)
    .values({ id: randomUUID(), userId, kind: "password" });
  return { userId, workspaceId };
}
type Person = Awaited<ReturnType<typeof newPerson>>;

/** Links an external account to the person, as a sign-in names it. */
async function linked({ userId }: Person, issuer = ISSUER) {
  const id = randomUUID();
  const source = { userId, issuer, subject: randomUUID() };
  await db
    .insert(loginMethods)
    .values({ id, kind: "oidc", ...source, emailAtLink: null });
  return { id, source };
}

async function unlink({ userId, workspaceId }: Person, loginMethodId: string) {
  const sessionId = randomUUID();
  await db.insert(webSessions).values({
    id: sessionId,
    userId,
    tokenHash: randomBytes(32),
    expiresAt: new Date(Date.now() + 60_000),
  });
  return methods.unlink({
    loginMethodId,
    userId,
    workspaceId,
    sessionId,
    maxAgeMs: 60_000,
    receiptId: randomUUID(),
    requestId: randomUUID(),
  });
}

const photo = (contentType: Photo["contentType"] = "image/png"): Photo => ({
  contentType,
  bytes: randomBytes(40),
});

const naming = (person: Person, displayName: string) => ({
  ...person,
  displayName,
  receiptId: randomUUID(),
  requestId: randomUUID(),
});

async function nameOf({ userId }: Person) {
  const [row] = await db.select().from(users).where(eq(users.id, userId));
  return row?.displayName;
}

const renames = ({ workspaceId }: Person) =>
  db
    .select({
      actor: sql<string>`${receipts.actor} ->> 'actor_user_id'`,
      result: receipts.result,
    })
    .from(receipts)
    .where(
      and(
        eq(receipts.ownerId, workspaceId),
        eq(receipts.operation, "rename_self"),
      ),
    )
    .orderBy(receipts.createdAt);

describe("a person's own name", () => {
  test("a rename changes the name and adds a receipt, and leaves the earlier one as it was", async () => {
    const person = await newPerson("Kim");
    expect(await profiles.renameSelf(naming(person, "Lee"))).toEqual({
      outcome: "saved",
    });
    const [first] = await renames(person);
    expect(first).toEqual({
      actor: person.userId,
      result: { from: "Kim", to: "Lee" },
    });
    await profiles.renameSelf(naming(person, "Park"));
    expect(await nameOf(person)).toBe("Park");
    expect(await renames(person)).toEqual([
      first,
      { actor: person.userId, result: { from: "Lee", to: "Park" } },
    ] as never);
  });

  test("the name the person already has writes no receipt", async () => {
    const person = await newPerson("Kim");
    await profiles.renameSelf(naming(person, "Kim"));
    expect(await renames(person)).toEqual([]);
  });

  test("a person who left the workspace, or was suspended, changes nothing", async () => {
    const left = await newPerson("Kim");
    await db
      .update(memberships)
      .set({ disabledAt: new Date() })
      .where(eq(memberships.userId, left.userId));
    const suspended = await newPerson("Kim");
    await db
      .update(users)
      .set({ disabledAt: new Date() })
      .where(eq(users.id, suspended.userId));
    const elsewhere = {
      ...(await newPerson("Kim")),
      workspaceId: await newWorkspace(),
    };
    for (const person of [left, suspended, elsewhere]) {
      expect(await profiles.renameSelf(naming(person, "Lee"))).toEqual({
        outcome: "not_member",
      });
      expect(await nameOf(person)).toBe("Kim");
      expect(await renames(person)).toEqual([]);
    }
  });

  test("a sign-in names only a person whose name is blank", async () => {
    for (const blank of ["", "  "]) {
      const person = await newPerson(blank);
      await profiles.fillBlankName(naming(person, "Google Kim"));
      expect(await nameOf(person)).toBe("Google Kim");
      expect(await renames(person)).toEqual([
        {
          actor: person.userId,
          result: { from: "", to: "Google Kim", via: "login_provider" },
        },
      ] as never);
    }
    const old = await newPerson("Kim");
    await profiles.fillBlankName(naming(old, "Google Kim"));
    expect(await nameOf(old)).toBe("Kim");
    expect(await renames(old)).toEqual([]);

    const renamed = await newPerson("");
    await profiles.renameSelf(naming(renamed, "Lee"));
    await profiles.fillBlankName(naming(renamed, "Google Kim"));
    expect(await nameOf(renamed)).toBe("Lee");
  });
});

describe("a person's photo", () => {
  test("a sign-in stores it, replaces a changed one and deletes one that is gone", async () => {
    const person = await newPerson();
    const { source } = await linked(person);
    const read = () => profiles.readPhoto(person.workspaceId, person.userId);
    expect(await read()).toBeNull();

    const first = photo("image/png");
    await profiles.syncPhoto(source, first);
    const stored = await read();
    expect(stored?.contentType).toBe("image/png");
    expect(Buffer.from(stored?.bytes ?? [])).toEqual(Buffer.from(first.bytes));
    expect(await profiles.photoVersion(person.userId)).toBe(
      stored?.version as string,
    );

    const second = photo("image/webp");
    await profiles.syncPhoto(source, second);
    const replaced = await read();
    expect(replaced?.contentType).toBe("image/webp");
    expect(Buffer.from(replaced?.bytes ?? [])).toEqual(
      Buffer.from(second.bytes),
    );
    expect(replaced?.version).not.toBe(stored?.version);

    await profiles.syncPhoto(source, null);
    expect(await read()).toBeNull();
    expect(await profiles.photoVersion(person.userId)).toBeNull();
  });

  test("the same photo again writes nothing", async () => {
    const person = await newPerson();
    const { source } = await linked(person);
    const same = photo();
    const long = new Date("2026-01-01T00:00:00Z");
    await profiles.syncPhoto(source, same);
    await db
      .update(userPhotos)
      .set({ updatedAt: long })
      .where(eq(userPhotos.userId, person.userId));
    await profiles.syncPhoto(source, same);
    const [row] = await db
      .select({ updatedAt: userPhotos.updatedAt })
      .from(userPhotos)
      .where(eq(userPhotos.userId, person.userId));
    expect(row?.updatedAt).toEqual(long);
  });

  test("a sign-in with an account that has no photo leaves the one another account gave", async () => {
    const person = await newPerson();
    const giver = await linked(person);
    const other = await linked(person, OTHER_ISSUER);
    await profiles.syncPhoto(giver.source, photo());
    await profiles.syncPhoto(other.source, null);
    expect(await profiles.photoVersion(person.userId)).not.toBeNull();
  });

  test("a photo that arrives for a person who is no longer there is not stored", async () => {
    const left = await newPerson();
    const suspended = await newPerson();
    const never = await newPerson();
    const leftSource = (await linked(left)).source;
    const suspendedSource = (await linked(suspended)).source;
    await db
      .update(memberships)
      .set({ disabledAt: new Date() })
      .where(eq(memberships.userId, left.userId));
    await db
      .update(users)
      .set({ disabledAt: new Date() })
      .where(eq(users.id, suspended.userId));
    for (const source of [
      leftSource,
      suspendedSource,
      { userId: never.userId, issuer: ISSUER, subject: randomUUID() },
      // Another person's account.
      { ...leftSource, userId: never.userId },
    ]) {
      await profiles.syncPhoto(source, photo());
      expect(await profiles.photoVersion(source.userId)).toBeNull();
    }
  });

  test("turning the provider off for the installation deletes nobody's", async () => {
    const issuer = "https://off.example.invalid";
    const provider = await seedLoginProvider(db, { issuer });
    const person = await newPerson();
    const { source } = await linked(person, issuer);
    await profiles.syncPhoto(source, photo());
    expect(await disableLoginProvider(db, provider.id)).not.toBeNull();
    expect(await profiles.photoVersion(person.userId)).not.toBeNull();
  });

  test("only the person's own workspace reads it", async () => {
    const person = await newPerson();
    const { source } = await linked(person);
    await profiles.syncPhoto(source, photo());
    expect(
      await profiles.readPhoto(person.workspaceId, person.userId),
    ).not.toBeNull();
    expect(
      await profiles.readPhoto(await newWorkspace(), person.userId),
    ).toBeNull();
  });
});

describe("unlinking the account that gave the photo", () => {
  test("deletes the photo, keeps the name, and a photo still on its way is not stored", async () => {
    const person = await newPerson("Kim");
    const { id, source } = await linked(person);
    await profiles.syncPhoto(source, photo());
    expect((await methods.list(person.userId)).methods).toContainEqual(
      expect.objectContaining({ id, photoSource: true }),
    );
    expect(await unlink(person, id)).toMatchObject({ outcome: "unlinked" });
    expect(await profiles.photoVersion(person.userId)).toBeNull();
    expect(await nameOf(person)).toBe("Kim");

    await profiles.syncPhoto(source, photo());
    expect(await profiles.photoVersion(person.userId)).toBeNull();
  });

  test("a person without a photo unlinks as before", async () => {
    const person = await newPerson();
    const { id } = await linked(person);
    expect((await methods.list(person.userId)).methods).toContainEqual(
      expect.objectContaining({ id, photoSource: false }),
    );
    expect(await unlink(person, id)).toMatchObject({ outcome: "unlinked" });
  });

  test("a photo from another account stays", async () => {
    const person = await newPerson();
    const giver = await linked(person);
    const other = await linked(person, OTHER_ISSUER);
    await profiles.syncPhoto(giver.source, photo());
    expect((await methods.list(person.userId)).methods).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: giver.id, photoSource: true }),
        expect.objectContaining({ id: other.id, photoSource: false }),
      ]),
    );
    expect(await unlink(person, other.id)).toMatchObject({
      outcome: "unlinked",
    });
    expect(await profiles.photoVersion(person.userId)).not.toBeNull();
  });
});
