import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { type LoginProvider, SecretKey } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { createPostgresLoginProviderAdminStore } from "./login-providers.ts";

let client: PGlite | undefined;
let db: Database;
let workspaceId: string;
let owner: string;

beforeEach(async () => {
  await client?.close();
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  workspaceId = randomUUID();
  owner = randomUUID();
  await db.insert(schema.workspaces).values({
    id: workspaceId,
    slug: `ws-${workspaceId}`,
    name: "ws",
  });
  await db.insert(schema.users).values({
    id: owner,
    email: `${owner}@example.invalid`,
    displayName: "owner",
  });
  await db
    .insert(schema.memberships)
    .values({ workspaceId, userId: owner, role: "admin" });
  await db
    .update(schema.workspaces)
    .set({ primaryOwnerUserId: owner })
    .where(eq(schema.workspaces.id, workspaceId));
});

afterAll(async () => {
  await client?.close();
});

const store = () =>
  createPostgresLoginProviderAdminStore(
    db,
    SecretKey.fromHex(randomUUID().replaceAll("-", "").repeat(2), "test"),
  );
const audit = () => ({
  userId: owner,
  workspaceId,
  receiptId: randomUUID(),
  requestId: randomUUID(),
});

async function provider(
  displayName: string,
  allowedDomains: string[],
  jitRole: LoginProvider["jitRole"],
) {
  const id = randomUUID();
  const issuer = `https://${id}.example.invalid`;
  await db.insert(schema.loginProviders).values({
    id,
    displayName,
    issuer,
    authorizationEndpoint: `${issuer}/authorize`,
    tokenEndpoint: `${issuer}/token`,
    jwksUri: `${issuer}/jwks`,
    signingAlgs: ["RS256"],
    tokenAuthMethod: "client_secret_basic",
    issParameterRequired: false,
    pkceAdvertised: true,
    discoveryCheckedAt: new Date(),
    createdBy: owner,
    allowedDomains,
    jitRole,
  });
  return id;
}
/** The four a provider can stand in; the last was saved before a rule forbade it. */
async function everyKind() {
  await provider("domains, invited", ["a.example"], null);
  await provider("domains, open", ["b.example"], "member");
  await provider("no domains, invited", [], null);
  await provider("no domains, open", [], "member");
}
const rows = () =>
  db
    .select()
    .from(schema.loginProviders)
    .orderBy(asc(schema.loginProviders.displayName));
const read = async () =>
  (await rows()).map(({ id, revision }) => ({ id, revision }));
const roles = async () =>
  Object.fromEntries(
    (await rows()).map((row) => [row.displayName, row.jitRole]),
  );
const receipts = async () =>
  (await db.select().from(schema.receipts)).filter(
    (one) => one.operation === "update_login_provider",
  );

describe("who may join, set on every provider at once", () => {
  test.each([
    [
      null,
      {
        "domains, invited": null,
        "domains, open": null,
        "no domains, invited": null,
        "no domains, open": null,
      },
      ["domains, open", "no domains, open"],
    ],
    [
      "member",
      {
        "domains, invited": "member",
        "domains, open": "member",
        // Nobody joins by themselves without a domain list.
        "no domains, invited": null,
        "no domains, open": "member",
      },
      ["domains, invited"],
    ],
  ] as const)(
    "%p: only the providers that change get a new revision and a receipt",
    async (jitRole, after, changed) => {
      await everyKind();
      const before = await rows();
      expect(
        await store().setJitRole({
          jitRole,
          read: await read(),
          audit: audit(),
        }),
      ).toEqual({ outcome: "updated" });
      expect(await roles()).toEqual(after);
      const moved = (await rows()).filter(
        (row, index) => row.revision !== before[index]?.revision,
      );
      expect(moved.map((row) => row.displayName)).toEqual([...changed]);
      expect(moved.map((row) => row.configRevision - 1)).toEqual(
        before
          .filter((row) => moved.some((one) => one.id === row.id))
          .map((row) => row.configRevision),
      );
      expect(
        (await receipts())
          .map((one) => (one.result as { provider_id?: string }).provider_id)
          .sort(),
      ).toEqual(moved.map((row) => row.id).sort());
    },
  );

  test.each([
    [
      "an older revision",
      (all: Read) => [{ ...first(all), revision: 0 }, ...all.slice(1)],
    ],
    ["one left out, as when it was added since", (all: Read) => all.slice(1)],
    [
      "one more, as when it was deleted since",
      (all: Read) => [...all, { id: randomUUID(), revision: 1 }],
    ],
    [
      "another in its place",
      (all: Read) => [{ id: randomUUID(), revision: 1 }, ...all.slice(1)],
    ],
  ])("%s writes nothing", async (_name, stale) => {
    await everyKind();
    const before = await rows();
    for (const jitRole of [null, "member"] as const) {
      expect(
        await store().setJitRole({
          jitRole,
          read: stale(await read()),
          audit: audit(),
        }),
      ).toEqual({ outcome: "stale" });
    }
    expect(await rows()).toEqual(before);
    expect(await receipts()).toEqual([]);
  });

  test("a deleted provider is neither asked for nor changed", async () => {
    await everyKind();
    const gone = await provider("gone", ["c.example"], "member");
    await store().delete({ id: gone, audit: audit() });
    expect(
      await store().setJitRole({
        jitRole: null,
        read: (await read()).filter((one) => one.id !== gone),
        audit: audit(),
      }),
    ).toEqual({ outcome: "updated" });
    expect((await roles()).gone).toBe("member");
  });
});

type Read = { id: string; revision: number }[];
function first(all: Read) {
  const [one] = all;
  if (!one) throw new Error("no provider");
  return one;
}
