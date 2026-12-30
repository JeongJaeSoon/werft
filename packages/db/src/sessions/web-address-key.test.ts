import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { SecretBox } from "@werft-ai/platform";
import { webAddressDigest } from "@werft-ai/system/web-addresses";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { rewrapInstallationMasterKey } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { secretValues, webAddresses } from "../schema.ts";
import {
  createPostgresSecretStore,
  openSecretStamped,
  secretTransaction,
} from "../secrets/index.ts";
import { dmTalkWorld } from "../testing/dm-talk.ts";
import { dmWork } from "../testing/dm-work.ts";
import {
  fixtureWebAddressKey,
  newTestBox,
  testBox,
} from "../testing/web-address-key.ts";
import { keepWebAddressKey, webAddressDigester } from "./web-address-key.ts";
import { keepWebAddresses, webAddressKindOf } from "./web-addresses.ts";

const ASKED = "https://asked.example/a?id=1";
const TOLD = "https://told.example/x?q=mine";

let client: PGlite;
let db: Database;
let world: Awaited<ReturnType<typeof dmTalkWorld>>;
let dm: Awaited<ReturnType<typeof world.person>>;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await dmTalkWorld(db, { kind: "assistant" });
}, 60_000);
afterAll(() => client.close());
beforeEach(async () => {
  dm = await world.person();
});

/** A session of the person's, who asked for `ASKED` in it. */
async function session(asked = `read ${ASKED}`) {
  const { sessionId } = await dmWork(db, world).askedFor(dm, asked);
  const place = { personId: dm.userId as string, sessionId };
  return {
    place,
    told: (address = TOLD, box: SecretBox = testBox) =>
      keepWebAddresses(db, box, place, "ask", [address]),
  };
}

const keyRow = async () => {
  const [row, ...more] = await db
    .select()
    .from(secretValues)
    .where(eq(secretValues.purpose, "web_address_key"));
  expect(more).toEqual([]);
  return row;
};

const slot = (workspaceId: string) => ({
  workspaceId,
  owner: { kind: "web_addresses", id: "key" } as const,
  purpose: "web_address_key" as const,
});

/** The key itself, as whoever holds the master key opens it. */
const keyItself = async () => {
  const opened = await testBox.withKeysAtHand((keys) =>
    openSecretStamped(db, keys, slot(world.workspaceId)),
  );
  if (!opened?.value) throw new Error("no key");
  return opened.value;
};

const hexOf = (digest: Uint8Array) => Buffer.from(digest).toString("hex");

test("[보안] whoever reads the rows alone cannot check a guessed address", async () => {
  const one = await session();
  await one.told();
  const rows = await db
    .select({ digest: webAddresses.digest, kind: webAddresses.kind })
    .from(webAddresses)
    .where(eq(webAddresses.personId, dm.userId));
  expect(new Set(rows.map(({ kind }) => kind))).toEqual(
    new Set(["met", "ask"]),
  );
  const kept = rows.map(({ digest }) => hexOf(digest));
  const guessed = [ASKED, TOLD].flatMap((address) => [
    address,
    webAddressDigest(address),
  ]);
  const salts = [one.place.personId, one.place.sessionId];
  const plain = guessed.flatMap((guess) => [
    Buffer.from(guess, "base64url").toString("hex"),
    ...["", ...salts.map((salt) => `${salt}\n`)].map((salt) =>
      createHash("sha256").update(`${salt}${guess}`).digest("hex"),
    ),
  ]);
  expect(kept.filter((digest) => plain.includes(digest))).toEqual([]);
  // With the key, the same guesses are found.
  const digester = await webAddressDigester(db, testBox);
  const keyed = guessed.map((guess) =>
    hexOf(digester.ofPerson(one.place, guess)),
  );
  expect(kept.filter((digest) => keyed.includes(digest))).toEqual(kept);
});

test("[보안] after a new master key, what came up before is still known for what it was", async () => {
  const live = await session();
  await live.told();
  const next = newTestBox();
  const moved = await rewrapInstallationMasterKey(db, testBox, next);
  expect(moved.stopped).toBeNull();
  const came = (box: SecretBox, address: string) =>
    webAddressKindOf(db, box, live.place, address);
  try {
    expect(await came(next, ASKED)).toBe("met");
    expect(await came(next, TOLD)).toBe("ask");
    await live.told("https://new.example/", next);
    expect(await came(next, "https://new.example/")).toBe("ask");
    // The key before opens it no more.
    await expect(came(testBox, ASKED)).rejects.toThrow("did not open");
  } finally {
    await rewrapInstallationMasterKey(db, next, testBox);
  }
});

test("[보안] without the key, or with one that does not open, nothing is met or kept, and none takes its place", async () => {
  const one = await session();
  await one.told();
  const before = await keyRow();
  const key = await keyItself();
  const count = async () =>
    (
      await db
        .select()
        .from(webAddresses)
        .where(eq(webAddresses.personId, dm.userId))
    ).length;
  const rows = await count();
  const refusals: unknown[] = [];
  const refusedWith = async (box: SecretBox | undefined) => {
    for (const work of [
      () => webAddressKindOf(db, box, one.place, ASKED),
      () => keepWebAddresses(db, box, one.place, "ask", [TOLD]),
    ]) {
      const error = await work().then(
        () => null,
        (thrown: unknown) => thrown,
      );
      expect(error).toBeInstanceOf(Error);
      refusals.push(error);
    }
  };
  const other = newTestBox();
  await refusedWith(undefined);
  await refusedWith(other);
  // Turning an assistant on again leaves one that does not open as it is.
  await secretTransaction(db, other, keepWebAddressKey);
  await fixtureWebAddressKey(db);
  expect(await keyRow()).toEqual(before);

  if (before === undefined) throw new Error("no key row");
  await db.delete(secretValues).where(eq(secretValues.id, before.id));
  try {
    await refusedWith(testBox);
    // Beside digests of the key that is gone, no other is made.
    await expect(fixtureWebAddressKey(db)).rejects.toThrow("that is gone");
    expect(await keyRow()).toBeUndefined();
  } finally {
    await db.insert(secretValues).values(before);
  }
  expect(await count()).toBe(rows);
  for (const error of refusals) {
    expect(`${(error as Error).stack} ${JSON.stringify(error)}`).not.toContain(
      key,
    );
  }
});

test("[보안] no other secret's reader reads the key, and its row holds it sealed", async () => {
  const store = createPostgresSecretStore(db, testBox);
  await expect(store.get(slot(world.workspaceId))).rejects.toThrow();
  await expect(
    (async () => store.describe(slot(world.workspaceId)))(),
  ).rejects.toThrow();
  const row = await keyRow();
  const key = await keyItself();
  expect(Buffer.from(key, "base64url")).toHaveLength(32);
  const sealed = `${JSON.stringify(row)} ${Buffer.from(row?.ciphertext ?? []).toString("latin1")}`;
  expect(sealed).not.toContain(key);
});

test("[보안] another key makes another digest of the same address", async () => {
  const place = { personId: dm.userId as string };
  const digest = async () => {
    const digester = await webAddressDigester(db, testBox);
    return hexOf(digester.ofPerson(place, webAddressDigest(ASKED)));
  };
  const first = await digest();
  expect(await digest()).toBe(first);
  await db.execute(sql`DELETE FROM web_addresses`);
  await db
    .delete(secretValues)
    .where(eq(secretValues.purpose, "web_address_key"));
  await fixtureWebAddressKey(db);
  expect(await digest()).not.toBe(first);
});
