// The calls Okta, Entra and OneLogin make, in the shapes their documents give,
// against a real store: what they get back and whom they turn off.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  createPostgresLoginDirectoryAdminStore,
  createPostgresLoginDirectoryStore,
  createPostgresLoginProviderAdminStore,
  type Database,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import {
  accessOf,
  addressOf,
  directory,
  makePrimary,
} from "@werft-ai/db/testing/login-directory";
import { person } from "@werft-ai/db/testing/people";
import { createLogger, MemoryLogSink } from "@werft-ai/observability";
import { type Caller, SecretKey } from "@werft-ai/platform";
import { mint } from "@werft-ai/system";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createApiApp } from "../../app.ts";
import { registerScimRoutes } from "./scim.ts";

const ORIGIN = "https://werft.example.invalid";
const USER = "urn:ietf:params:scim:schemas:core:2.0:User";
const PATCH = "urn:ietf:params:scim:api:messages:2.0:PatchOp";
const key = SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");

let client: PGlite;
let db: Database;
let admin: Caller;
let kim: Caller;
let app: ReturnType<typeof createApiApp>;
let log: MemoryLogSink;
let followed: Awaited<ReturnType<typeof directory>>;
let token: string;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  const workspaceId = randomUUID();
  await db
    .insert(schema.workspaces)
    .values({ id: workspaceId, slug: "ws", name: "ws" });
  admin = await person(db, workspaceId, "owner");
  kim = await person(db, workspaceId, "member");
  await makePrimary(db, admin);
  followed = await directory(db, key, admin, "scim");
  token = await newToken();
  log = new MemoryLogSink();
  const logger = createLogger({ sinks: [log] });
  app = createApiApp({
    logger,
    registerPublicRoutes: (router) =>
      registerScimRoutes(router, {
        store: createPostgresLoginDirectoryStore(db, key),
        consoleOrigin: ORIGIN,
        logger,
      }),
  });
}, 60_000);
afterEach(() => client.close());

async function newToken() {
  const made = mint("directoryToken");
  await createPostgresLoginDirectoryAdminStore(db, key).setScimToken({
    providerId: followed.providerId,
    tokenHash: createHash("sha256").update(made).digest(),
    audit: followed.audit(),
  });
  return made;
}

type Answer = {
  status: number;
  // biome-ignore lint/suspicious/noExplicitAny: each test reads the shape it is about.
  body: any;
  type: string | null;
};
async function call(
  method: string,
  path: string,
  body?: object,
  headers: Record<string, string> = {},
): Promise<Answer> {
  const answer = await app.request(
    `/v1/scim/v2/${followed.providerId}${path}`,
    {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/scim+json",
        ...headers,
      },
      ...(body && { body: JSON.stringify(body) }),
    },
  );
  const text = await answer.text();
  return {
    status: answer.status,
    body: text === "" ? null : JSON.parse(text),
    type: answer.headers.get("Content-Type"),
  };
}
const found = (userName: string) =>
  call(
    "GET",
    `/Users?filter=${encodeURIComponent(`userName eq "${userName}"`)}`,
  );

describe("as each service calls", () => {
  test("Okta: its connection test, a person taken up, turned off by PUT and by PATCH, and on again", async () => {
    const userName = addressOf(kim);
    for (const list of ["Users", "Groups"]) {
      expect(await call("GET", `/${list}?startIndex=1&count=100`)).toEqual({
        status: 200,
        type: "application/scim+json",
        body: {
          schemas: ["urn:ietf:params:scim:api:messages:2.0:ListResponse"],
          totalResults: 0,
          startIndex: 1,
          itemsPerPage: 0,
          Resources: [],
        },
      });
    }
    expect((await found(userName)).body.totalResults).toBe(0);
    const user = {
      schemas: [USER],
      userName,
      name: { givenName: "Kim", middleName: "", familyName: "Lee" },
      emails: [{ primary: true, value: userName, type: "work" }],
      displayName: "Kim Lee",
      locale: "en-US",
      externalId: "00ujl29u0le5T6Aj10h7",
      groups: [],
      password: "",
      active: true,
    };
    const made = await call("POST", "/Users", user);
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({
      schemas: [USER],
      userName,
      externalId: user.externalId,
      name: { givenName: "Kim", familyName: "Lee" },
      active: true,
      meta: {
        resourceType: "User",
        location: `${ORIGIN}/v1/scim/v2/${followed.providerId}/Users/${made.body.id}`,
      },
    });
    const at = `/Users/${made.body.id}`;
    expect((await call("GET", at)).body).toEqual(made.body);

    // An app made with the wizard sends all of it.
    const put = await call("PUT", at, { ...user, active: false });
    expect([put.status, put.body.active]).toEqual([200, false]);
    expect(await accessOf(db, kim)).toBe("disabled:login_provider");
    await call("PUT", at, user);
    expect(await accessOf(db, kim)).toBe("in");
    const patch = await call("PATCH", at, {
      schemas: [PATCH],
      Operations: [{ op: "replace", value: { active: false } }],
    });
    expect([patch.status, patch.body.active]).toEqual([200, false]);
    expect(await accessOf(db, kim)).toBe("disabled:login_provider");
    // Off, they are still found, as somebody who is off.
    expect((await found(userName)).body.Resources).toMatchObject([
      { id: made.body.id, active: false },
    ]);
  });

  test("Entra: a filter without quotes, `Replace` with a path, `False` as text, and DELETE a month later", async () => {
    const none = await call(
      "GET",
      `/Users?filter=${encodeURIComponent("externalId eq jyoung")}`,
    );
    expect([none.status, none.body.totalResults]).toEqual([200, 0]);
    const made = await call("POST", "/Users", {
      schemas: [
        USER,
        "urn:ietf:params:scim:schemas:extension:enterprise:2.0:User",
      ],
      externalId: "jyoung",
      userName: addressOf(kim),
      active: true,
      emails: [{ primary: true, type: "work", value: addressOf(kim) }],
      meta: { resourceType: "User" },
      name: { familyName: "Young", givenName: "Joy" },
    });
    const at = `/Users/${made.body.id}`;
    const renamed = await call("PATCH", at, {
      schemas: [PATCH],
      Operations: [
        {
          op: "Replace",
          path: 'emails[type eq "work"].value',
          value: "young@example.invalid",
        },
        { op: "Replace", path: "name.familyName", value: "Younger" },
        { op: "Add", path: "manager", value: [{ value: "somebody" }] },
      ],
    });
    expect(renamed.body).toMatchObject({
      active: true,
      name: { familyName: "Younger", givenName: "Joy" },
      emails: [{ primary: true, type: "work", value: "young@example.invalid" }],
    });
    const active = (value: unknown) =>
      call("PATCH", at, {
        schemas: [PATCH],
        Operations: [{ op: "Replace", path: "active", value }],
      });
    expect((await active("False")).body.active).toBe(false);
    expect(await accessOf(db, kim)).toBe("disabled:login_provider");
    expect((await active("True")).body.active).toBe(true);
    expect(await accessOf(db, kim)).toBe("in");
    await active(false);
    expect((await call("DELETE", at)).status).toBe(204);
    expect((await call("DELETE", at)).status).toBe(404);
    expect((await call("GET", at)).status).toBe(404);
    expect((await found(addressOf(kim))).body.totalResults).toBe(0);
    expect(await accessOf(db, kim)).toBe("disabled:login_provider");
  });

  test("OneLogin: asks for somebody who is not there, then suspends by PUT with no id of its own", async () => {
    const json = { Accept: "application/json" };
    const none = await call(
      "GET",
      `/Users?filter=${encodeURIComponent('userName eq "nobody"')}`,
      undefined,
      json,
    );
    expect(none).toMatchObject({
      status: 200,
      type: "application/json",
      body: { totalResults: 0 },
    });
    const user = {
      schemas: [USER],
      externalId: "",
      userName: addressOf(kim),
      name: { givenName: "Taylor", familyName: "Toure" },
      displayName: "ttoure",
      title: "Director",
      active: true,
      emails: [{ value: addressOf(kim), primary: true }],
      groups: [],
    };
    const made = await call("POST", "/Users", user);
    expect(made.body).not.toHaveProperty("externalId");
    await call("PUT", `/Users/${made.body.id}`, { ...user, active: false });
    expect(await accessOf(db, kim)).toBe("disabled:login_provider");
    await call("DELETE", `/Users/${made.body.id}`);
    expect(await accessOf(db, kim)).toBe("disabled:login_provider");
  });
});

describe("an account that is off, found by its user name and given another externalId", () => {
  test.each([
    ["PUT", (user: object) => user],
    [
      "PATCH with paths",
      () => ({
        schemas: [PATCH],
        Operations: [
          { op: "replace", path: "externalId", value: "e-2" },
          { op: "replace", path: "active", value: true },
        ],
      }),
    ],
    [
      "PATCH with no path",
      () => ({
        schemas: [PATCH],
        Operations: [
          { op: "replace", value: { externalId: "e-2", active: true } },
        ],
      }),
    ],
  ])("by %s: the member stays off", async (how, body) => {
    const userName = addressOf(kim);
    const user = {
      schemas: [USER],
      userName,
      emails: [{ primary: true, value: userName, type: "work" }],
    };
    await call("POST", "/Users", { ...user, externalId: "e-1", active: true });
    const at = `/Users/${(await found(userName)).body.Resources[0].id}`;
    await call("PATCH", at, {
      schemas: [PATCH],
      Operations: [{ op: "replace", value: { active: false } }],
    });
    const said = await call(
      how.startsWith("PUT") ? "PUT" : "PATCH",
      at,
      body({ ...user, externalId: "e-2", active: true }),
    );
    expect([said.status, said.body.externalId, said.body.active]).toEqual([
      200,
      "e-2",
      true,
    ]);
    expect(await accessOf(db, kim)).toBe("disabled:login_provider");
  });
});

describe("the list is the service's own", () => {
  test("a person it adds, renames or gives another address is no member here, and nobody here is on it by themselves", async () => {
    const people = () =>
      db
        .select({
          id: schema.users.id,
          email: schema.users.email,
          name: schema.users.displayName,
        })
        .from(schema.users);
    const before = await people();
    expect((await found(addressOf(kim))).body.totalResults).toBe(0);
    const made = await call("POST", "/Users", {
      userName: addressOf(kim),
      displayName: "Another name",
    });
    await call("PUT", `/Users/${made.body.id}`, {
      userName: "moved@example.invalid",
    });
    await call("POST", "/Users", { userName: "new@example.invalid" });
    expect(await people()).toEqual(before);
    expect(await accessOf(db, kim)).toBe("in");
  });

  test("what says nothing of `active`, or takes it away, turns nobody off or on", async () => {
    const userName = addressOf(kim);
    const user = { userName, externalId: "kim" };
    const made = await call("POST", "/Users", user);
    const at = `/Users/${made.body.id}`;
    const quiet = async () => {
      await call("PUT", at, user);
      await call("PATCH", at, {
        Operations: [{ op: "remove", path: "active" }],
      });
    };
    const said = async () => [
      (await call("GET", at)).body.active,
      (await found(userName)).body.Resources[0].active,
      await accessOf(db, kim),
    ];
    const off = [false, false, "disabled:login_provider"];
    await quiet();
    expect(await said()).toEqual([undefined, undefined, "in"]);
    await call("PUT", at, { ...user, active: false });
    await quiet();
    expect(await said()).toEqual(off);

    // What it said before it was turned off here is not known any more.
    await createPostgresLoginProviderAdminStore(db, key).disable({
      id: followed.providerId,
      audit: followed.audit(),
    });
    await db.update(schema.loginProviders).set({ enabled: true });
    await quiet();
    expect(await said()).toEqual([undefined, undefined, off[2]]);
    await call("PUT", at, { ...user, active: true });
    expect(await said()).toEqual([true, true, "in"]);
  });

  test("pages keep their order, and a user name is one person's, whatever its case", async () => {
    for (const name of ["a", "b", "c"]) {
      await call("POST", "/Users", { userName: `${name}@example.invalid` });
    }
    const page = await call("GET", "/Users?startIndex=2&count=1");
    expect(page.body).toMatchObject({
      totalResults: 3,
      startIndex: 2,
      itemsPerPage: 1,
      Resources: [{ userName: "b@example.invalid" }],
    });
    expect(
      await call("POST", "/Users", { userName: "A@example.invalid" }),
    ).toMatchObject({
      status: 409,
      body: {
        schemas: ["urn:ietf:params:scim:api:messages:2.0:Error"],
        status: "409",
        scimType: "uniqueness",
      },
    });
  });

  test.each([
    ["a user with no name", "POST", "/Users", { active: false }],
    [
      "a word for `active` that is neither",
      "POST",
      "/Users",
      { userName: "a", active: "off" },
    ],
    ["another filter", "GET", '/Users?filter=active eq "true"', undefined],
    [
      "a filter with a character no name has",
      "GET",
      `/Users?filter=${encodeURIComponent('userName eq "a\\u0000"')}`,
      undefined,
    ],
    [
      "a page that is too far",
      "GET",
      "/Users?startIndex=99999999999999999999",
      undefined,
    ],
    [
      "`active` in another case",
      "POST",
      "/Users",
      { userName: "a", Active: false },
    ],
  ] as const)("%s is refused", async (_what, method, path, body) => {
    expect((await call(method, path, body)).status).toBe(400);
  });

  test.each([
    ["`active` in another case", "PUT", { Active: false }],
    ["a list of changes", "PATCH", { value: [{ active: false }] }],
    ["a change of nothing named", "PATCH", { value: "active" }],
    ["emails that are no list", "PATCH", { value: { emails: "a@b.c" } }],
    ["emails that are no emails", "PATCH", { value: { emails: ["a@b.c"] } }],
    ["a name that is no name", "PATCH", { value: { name: "Kim" } }],
  ] as const)(
    "%s is refused of somebody it has, and changes nothing",
    async (_what, method, change) => {
      const userName = addressOf(kim);
      const { body } = await call("POST", "/Users", { userName, active: true });
      const at = `/Users/${body.id}`;
      const parts = [
        { path: 'emails[type eq "work"].value', value: "a@example.invalid" },
        { path: "name.givenName", value: "Kim" },
      ];
      const sent =
        method === "PUT"
          ? { userName, ...change }
          : {
              Operations: [change, ...parts].map((one) => ({
                op: "replace",
                ...one,
              })),
            };
      expect((await call(method, at, sent)).status).toBe(400);
      expect((await call("GET", at)).body).toEqual(body);
      expect(await accessOf(db, kim)).toBe("in");
    },
  );
});

describe("the token", () => {
  const status = async (path = "/Users") => (await call("GET", path)).status;

  test("another one, one replaced, or a provider's that is off or not followed gets a bare 401", async () => {
    expect(await status()).toBe(200);
    const replaced = token;
    token = await newToken();
    expect(await status()).toBe(200);
    const live = token;
    for (const wrong of [replaced, mint("directoryToken"), ""]) {
      token = wrong;
      expect(await call("GET", "/Users")).toMatchObject({
        status: 401,
        body: { status: "401", detail: "The token is not valid" },
      });
    }
    token = live;
    const mine = followed.providerId;
    const other = await directory(db, key, admin, "scim");
    followed = { ...followed, providerId: other.providerId };
    expect(await status()).toBe(401);
    followed = { ...followed, providerId: mine };
    await createPostgresLoginProviderAdminStore(db, key).disable({
      id: mine,
      audit: followed.audit(),
    });
    expect(await status()).toBe(401);
  });

  test("is asked for before the body is read", async () => {
    token = mint("directoryToken");
    const answer = await app.request(
      `/v1/scim/v2/${followed.providerId}/Users`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: new ReadableStream({
          pull: () => {
            throw new Error("the body was read");
          },
        }),
      },
    );
    expect(answer.status).toBe(401);
  });

  test("opens nothing beside SCIM, and is in no log line", async () => {
    const elsewhere = await app.request("/v1", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(elsewhere.status).toBe(401);
    expect(await status("/Bulk")).toBe(404);
    await call("POST", "/Users", { userName: addressOf(kim), active: false });
    expect(log.records.length).toBeGreaterThan(0);
    expect(JSON.stringify(log.records)).not.toContain(token);
    const receipts = await db.select().from(schema.receipts);
    expect(receipts.length).toBeGreaterThan(0);
    expect(JSON.stringify(receipts)).not.toContain(token);
  });
});
