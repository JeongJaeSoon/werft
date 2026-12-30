import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { SecretBox } from "@werft-ai/platform";
import {
  givenDigests,
  webAddressDigests,
} from "@werft-ai/system/web-addresses";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresSessionPurge,
  rewrapInstallationMasterKey,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { secretValues, webAddresses, writtenWebAddresses } from "../schema.ts";
import {
  createPostgresSecretStore,
  openSecretStamped,
  secretTransaction,
} from "../secrets/index.ts";
import { dmTalkWorld } from "../testing/dm-talk.ts";
import { dmWork } from "../testing/dm-work.ts";
import { seedSessionCleanup } from "../testing/session-cleanups.ts";
import {
  fixtureWebAddressKey,
  newTestBox,
  testBox,
} from "../testing/web-address-key.ts";
import { keepWebAddressKey, webAddressDigester } from "./web-address-key.ts";
import {
  keepGivenToTool,
  keepMetAddresses,
  sessionMetAddress,
} from "./web-addresses.ts";

const ASKED = "https://asked.example/a?id=1";
const MADE = "https://made.example/x?q=mine";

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
    given: () =>
      keepGivenToTool(db, testBox, place, givenDigests({ note: MADE })),
    /** A tool answers with the address; whether it is met then. */
    answered: async (address: string, box: SecretBox) => {
      await keepMetAddresses(db, box, place, "tool", [
        webAddressDigests(address),
      ]);
      return sessionMetAddress(db, box, place, address);
    },
  };
}

async function purge(sessionId: string) {
  await seedSessionCleanup(db, {
    sessionId,
    workspaceId: world.workspaceId,
    state: "purging",
  });
  await createPostgresSessionPurge(db, "disabled").rows(sessionId);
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

test("[보안] whoever reads the rows alone cannot check a guessed address, in a live session's or in what stays", async () => {
  const one = await session();
  await one.given();
  const live = await db
    .select({
      digest: webAddresses.digest,
      beginnings: webAddresses.beginnings,
      kind: webAddresses.kind,
    })
    .from(webAddresses)
    .where(eq(webAddresses.personId, dm.userId));
  expect(new Set(live.map(({ kind }) => kind))).toEqual(
    new Set(["met", "given", "host", "value"]),
  );
  await purge(one.place.sessionId);
  const left = await db
    .select({
      digest: writtenWebAddresses.digest,
      beginnings: writtenWebAddresses.beginnings,
    })
    .from(writtenWebAddresses)
    .where(eq(writtenWebAddresses.personId, dm.userId));
  expect(left).toHaveLength(1);
  const kept = [...live, ...left].flatMap(({ digest, beginnings }) => [
    hexOf(digest).slice(0, 16),
    ...(beginnings ?? []).map((one) =>
      BigInt.asUintN(64, one).toString(16).padStart(16, "0"),
    ),
  ]);

  const guessed = [ASKED, MADE]
    .flatMap((address) => {
      const { exact, letters, host } = webAddressDigests(address);
      const root = webAddressDigests(new URL("/", address).href).exact;
      return [
        exact,
        host,
        `host ${root}`,
        `host ${new URL(address).host}`,
      ].concat(Array.from(letters, (_, at) => letters.slice(0, at + 1)));
    })
    .concat(givenDigests({ note: MADE }).values);
  const plain = guessed.flatMap((digest) => [
    Buffer.from(digest, "base64url").toString("hex").slice(0, 16),
    createHash("sha256").update(digest).digest("hex").slice(0, 16),
    ...[one.place.personId, one.place.sessionId].map((salt) =>
      createHash("sha256")
        .update(`${salt}\n${digest}`)
        .digest("hex")
        .slice(0, 16),
    ),
  ]);
  expect(kept.filter((digest) => plain.includes(digest))).toEqual([]);
  // With the key, the same guesses are found.
  const digester = await webAddressDigester(db, testBox);
  const keyed = guessed
    .flatMap((digest) => [
      digester.ofPerson(one.place, digest),
      digester.ofSession(one.place.sessionId, digest),
      ...digester.beginnings(one.place, digest).slice(-1),
    ])
    .map((digest) => hexOf(digest).slice(0, 16));
  expect(kept.filter((digest) => keyed.includes(digest))).toEqual(kept);
});

test("[보안] after a new master key, what the assistant wrote before is still its own words", async () => {
  const live = await session();
  await live.given();
  const gone = await session();
  const inGone = "https://gone.example/y";
  await keepGivenToTool(db, testBox, gone.place, givenDigests({ inGone }));
  await purge(gone.place.sessionId);
  const after = await session("look into it");

  const next = newTestBox();
  const moved = await rewrapInstallationMasterKey(db, testBox, next);
  expect(moved.stopped).toBeNull();
  try {
    expect(await after.answered(MADE, next)).toBe(false);
    expect(await after.answered(inGone, next)).toBe(false);
    expect(await after.answered("https://new.example/", next)).toBe(true);
    expect(await sessionMetAddress(db, next, live.place, ASKED)).toBe(true);
    // The key before opens it no more.
    await expect(
      sessionMetAddress(db, testBox, live.place, ASKED),
    ).rejects.toThrow("did not open");
  } finally {
    await rewrapInstallationMasterKey(db, next, testBox);
  }
});

test("[보안] without the key, or with one that does not open, nothing is met or kept, and none takes its place", async () => {
  const one = await session();
  await one.given();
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
      () => sessionMetAddress(db, box, one.place, ASKED),
      () =>
        keepMetAddresses(db, box, one.place, "tool", [webAddressDigests(MADE)]),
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
  const { exact } = webAddressDigests(ASKED);
  const digests = async () => {
    const digester = await webAddressDigester(db, testBox);
    return [
      hexOf(digester.ofPerson(place, exact)),
      hexOf(digester.ofSession("s", exact)),
    ];
  };
  const first = await digests();
  expect(await digests()).toEqual(first);
  await db.execute(sql`DELETE FROM web_addresses`);
  await db.execute(sql`DELETE FROM written_web_addresses`);
  await db
    .delete(secretValues)
    .where(eq(secretValues.purpose, "web_address_key"));
  await fixtureWebAddressKey(db);
  const second = await digests();
  expect(second.filter((digest) => first.includes(digest))).toEqual([]);
});
