import { afterEach, describe, expect, test } from "bun:test";
import {
  createDecipheriv,
  generateKeyPairSync,
  randomBytes,
} from "node:crypto";
import { rmSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import {
  CONVERSATION_TURN_LEASE_MS,
  conversationInputIdSchema,
  conversationRuntimeIdSchema,
  type SecretPurpose,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  createPostgresConversationTurnQueue,
  createPostgresEgressCaStore,
  createPostgresInstallationSettingsStore,
  createPostgresSecretStore,
  type Database,
  egressCas,
  keyCustody,
  providerConnections,
  readKeyCustody,
  secretValues,
  workspaces,
} from "@werft-ai/db";
import { migrate } from "@werft-ai/db/migrate";
import {
  type SecretBox,
  SecretKey,
  sealWithKey,
  secretAad,
} from "@werft-ai/platform";
import {
  type FakeKeyWrapper,
  fakeKeyWrapper,
} from "@werft-ai/platform/testing/key-wrapper";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  type ConfiguredKey,
  MasterKeyError,
  moveToKey,
  openSecretBox,
} from "../apps/control-host/src/wiring/secret-box.ts";
import {
  openSecretsOf,
  secretTransaction,
  writeSecretInTx,
} from "../packages/db/src/secrets/index.ts";
import { conversationTurnQueueFixture } from "../packages/db/src/testing/conversation-turn-queue.ts";
import { migrationsThrough } from "../packages/db/src/testing/migrations-through.ts";

// What an installation starts on and what a move of its key leaves, over
// every table with something sealed. Keys are made here and never printed: a
// check on one asks a yes or no.

const open: PGlite[] = [];
afterEach(async () => {
  for (const pool of open.splice(0)) await pool.close();
});

const overPool = (pool: PGlite) => {
  open.push(pool);
  return drizzle(pool, { schema }) as unknown as Database;
};
const freshDb = async () => overPool(await migratedPGlite());

const hexKey = () => {
  const bytes = randomBytes(32);
  const key: ConfiguredKey = {
    kind: "key",
    key: SecretKey.fromHex(bytes.toString("hex"), "test"),
  };
  return { bytes, key };
};

/** Key services by address, as each server's own client would reach them. */
function services(...wrappers: FakeKeyWrapper[]) {
  const wrapperOf = async (ref: string) => {
    const found = wrappers.find((wrapper) => wrapper.ref === ref);
    if (found === undefined) throw new Error("another service was reached for");
    return found;
  };
  const keyOf = (wrapper: FakeKeyWrapper): ConfiguredKey => ({
    kind: "service",
    ref: wrapper.ref,
  });
  return { wrapperOf, keyOf };
}

const PURPOSES: SecretPurpose[] = [
  "slack_config_token",
  "slack_signing_secret",
  "slack_client_secret",
];
const NOW = new Date("2026-12-27T00:00:00.000Z");

/** Something in every table, as a running installation leaves it. */
async function filled(db: Database, box: SecretBox) {
  const fixture = await conversationTurnQueueFixture(db);
  const turn = await fixture.turn();
  await createPostgresConversationTurnQueue(db, box).enqueue(turn, {
    inputId: conversationInputIdSchema.parse(crypto.randomUUID()),
    attempt: 1,
    priorityClass: "called",
    requester: { kind: "user", id: "U0MOVE" },
    takeBy: new Date(NOW.getTime() + 30_000),
    now: NOW,
  });
  await createPostgresEgressCaStore(db, () => box).trusted();
  const slots = PURPOSES.map((purpose) => ({
    slot: {
      workspaceId: turn.scope.workspace_id,
      owner: { kind: "workspace" as const },
      purpose,
    },
    value: randomBytes(18).toString("base64url"),
  }));
  const store = createPostgresSecretStore(db, box);
  for (const { slot, value } of slots) await store.put(slot, value);

  const opensOf = async (on: Database, by: SecretBox) => {
    const secrets = createPostgresSecretStore(on, by);
    const opened = await Promise.all(
      slots.map(async ({ slot, value }) =>
        secrets.get(slot).then(
          (read) => read === value,
          () => false,
        ),
      ),
    );
    const signs = await createPostgresEgressCaStore(on, () => by)
      .signLeaf({
        host: "api.example.com",
        subjectSpki: generateKeyPairSync("ec", {
          namedCurve: "P-256",
        }).publicKey.export({ format: "der", type: "spki" }),
      })
      .then(
        () => true,
        () => false,
      );
    return { opened, signs };
  };
  return {
    turn,
    /** Every stored value and the authority's key open. */
    opens: async (by: SecretBox, on = db) => {
      const { opened, signs } = await opensOf(on, by);
      return opened.every(Boolean) && signs;
    },
    opensAny: async (by: SecretBox, on = db) => {
      const { opened, signs } = await opensOf(on, by);
      return opened.some(Boolean) || signs;
    },
    /** The queued turn is handed out: asked last, since it is taken. */
    turnIsTaken: async (by: SecretBox, on = db) => {
      const taken = await createPostgresConversationTurnQueue(on, by).lease({
        runtimeId: conversationRuntimeIdSchema.parse(crypto.randomUUID()),
        now: NOW,
        leaseMs: CONVERSATION_TURN_LEASE_MS,
      });
      return taken?.turn_id === turn.turn_id;
    },
  };
}

const refusal = (work: Promise<unknown>) =>
  work.then(
    () => null,
    (error: unknown) =>
      error instanceof MasterKeyError ? error.code : String(error),
  );

const sealedRows = async (db: Database) =>
  JSON.stringify([
    await db.select().from(secretValues).orderBy(secretValues.id),
    await db.select().from(egressCas).orderBy(egressCas.id),
  ]);

/** `wrapper` stops answering after `count` more keys are wrapped. */
function cutAfter(wrapper: FakeKeyWrapper, count: number) {
  let left = count;
  wrapper.onCall = async () => {
    if (wrapper.calls.at(-1)?.kind !== "wrap") return;
    if (left === 0) wrapper.failing = "no_answer";
    left -= 1;
  };
  return () => {
    wrapper.onCall = null;
    wrapper.failing = null;
  };
}

describe("an installation from the release before", () => {
  // The migrations of the release before this one, a value sealed as that
  // release sealed it, and then this release's migrations.
  test("[보안] starts on the key it had with nothing changed, and its values open", async () => {
    const pool = new PGlite();
    const db = overPool(pool);
    const before = migrationsThrough("20261226204833_key_custody", {
      exclusive: true,
    });
    try {
      await migrate(drizzle(pool), { migrationsFolder: before });
    } finally {
      rmSync(before, { recursive: true, force: true });
    }
    const { bytes, key } = hexKey();
    const workspaceId = crypto.randomUUID();
    const fields = {
      id: crypto.randomUUID(),
      workspaceId,
      ownerRef: "workspace" as const,
      purpose: "slack_config_token" as const,
      secretVersion: 3,
      keyVersion: 1,
    };
    const value = randomBytes(18).toString("base64url");
    const sealed = sealWithKey(bytes, secretAad(fields), value);
    await db.execute(
      sql`INSERT INTO workspaces (id, slug, name) VALUES (${workspaceId}::uuid, 'w', 'w')`,
    );
    await db.execute(sql`INSERT INTO secret_values
      (id, workspace_id, owner_ref, purpose, secret_version, key_version, nonce, ciphertext, last4)
      VALUES (${fields.id}::uuid, ${workspaceId}::uuid, ${fields.ownerRef}, ${fields.purpose},
        3, 1, ${sealed.nonce}, ${sealed.ciphertext}, ${value.slice(-4)})`);

    await migrate(drizzle(pool), {
      migrationsFolder: "packages/db/migrations",
    });
    const { box, trouble } = await openSecretBox(db, key);

    const read = await createPostgresSecretStore(db, box).get({
      workspaceId,
      owner: { kind: "workspace" },
      purpose: "slack_config_token",
    });
    expect(read === value).toBe(true);
    expect(await db.select().from(keyCustody)).toEqual([]);
    expect(await trouble()).toBeNull();
  }, 120_000);
});

describe("the first start on a key service's key", () => {
  test("[보안] of many servers starting at once one keeps its work key, and all have the same", async () => {
    const db = await freshDb();
    const kms = fakeKeyWrapper();
    const { wrapperOf, keyOf } = services(kms);
    // Every one has read that there is none before any keeps its own.
    let waiting = 0;
    let release = () => {};
    const all = new Promise<void>((resolve) => {
      release = resolve;
    });
    kms.onCall = async () => {
      if (kms.calls.at(-1)?.kind !== "wrap") return;
      waiting += 1;
      if (waiting === 6) release();
      await all;
    };
    const boxes = await Promise.all(
      Array.from({ length: 6 }, () => openSecretBox(db, keyOf(kms), wrapperOf)),
    );
    const keys = await Promise.all(boxes.map(({ box }) => box.useKey("turns")));
    expect(new Set(keys.map((key) => key.toString("hex"))).size).toBe(1);
    expect((await db.select().from(keyCustody)).length).toBe(1);
  }, 60_000);

  test("it keeps everything, and the next start opens it", async () => {
    const db = await freshDb();
    const kms = fakeKeyWrapper();
    const { wrapperOf, keyOf } = services(kms);
    const { box } = await openSecretBox(db, keyOf(kms), wrapperOf);
    const values = await filled(db, box);
    for (const row of await db.select().from(secretValues)) {
      expect(row.keyRef).toBe(kms.ref);
    }
    const again = await openSecretBox(db, keyOf(kms), wrapperOf);
    expect(await values.opens(again.box)).toBe(true);
    expect(await values.turnIsTaken(again.box)).toBe(true);
  }, 60_000);

  test.each([
    ["no_answer", false],
    ["no_credentials", false],
    ["key_disabled", true],
    ["no_permission", true],
  ] as const)(
    "a service that says %s stops it with that error, and nothing is kept",
    async (reason, refused) => {
      const db = await freshDb();
      const kms = fakeKeyWrapper();
      const { wrapperOf, keyOf } = services(kms);
      kms.failing = reason;
      await expect(
        openSecretBox(db, keyOf(kms), wrapperOf),
      ).rejects.toMatchObject({ reason, refused });
      expect(await db.select().from(keyCustody)).toEqual([]);
    },
    60_000,
  );
});

describe("a start on another key than the values are under", () => {
  test("[보안] a key service's key over values the key itself sealed is refused, and nothing is kept", async () => {
    const db = await freshDb();
    const { key } = hexKey();
    await filled(db, (await openSecretBox(db, key)).box);
    const kms = fakeKeyWrapper();
    const { wrapperOf, keyOf } = services(kms);
    expect(await refusal(openSecretBox(db, keyOf(kms), wrapperOf))).toBe(
      "master_key_not_in_use",
    );
    expect(await db.select().from(keyCustody)).toEqual([]);
  }, 60_000);

  test("[보안] the key itself, or another service's key, over a key service's is refused, and the address in the database is not asked", async () => {
    const db = await freshDb();
    const kms = fakeKeyWrapper();
    const other = fakeKeyWrapper();
    const { wrapperOf, keyOf } = services(kms, other);
    await openSecretBox(db, keyOf(kms), wrapperOf);
    kms.calls.length = 0;
    expect(await refusal(openSecretBox(db, hexKey().key, wrapperOf))).toBe(
      "master_key_not_in_use",
    );
    expect(await refusal(openSecretBox(db, keyOf(other), wrapperOf))).toBe(
      "master_key_not_in_use",
    );
    expect(kms.calls).toEqual([]);
  }, 60_000);
});

type Way = {
  name: string;
  keys: () => {
    from: ConfiguredKey;
    to: ConfiguredKey;
    wrapperOf: (ref: string) => Promise<FakeKeyWrapper>;
    /** Wraps what the move seals; null where the key itself does. */
    target: FakeKeyWrapper | null;
  };
};
const WAYS: Way[] = [
  {
    name: "the key itself to a key service's",
    keys: () => {
      const kms = fakeKeyWrapper();
      const { wrapperOf, keyOf } = services(kms);
      return { from: hexKey().key, to: keyOf(kms), wrapperOf, target: kms };
    },
  },
  {
    name: "a key service's key to the key itself",
    keys: () => {
      const kms = fakeKeyWrapper();
      const { wrapperOf, keyOf } = services(kms);
      return { from: keyOf(kms), to: hexKey().key, wrapperOf, target: null };
    },
  },
  {
    name: "one key service's key to another's",
    keys: () => {
      const kms = fakeKeyWrapper();
      const next = fakeKeyWrapper();
      const { wrapperOf, keyOf } = services(kms, next);
      return { from: keyOf(kms), to: keyOf(next), wrapperOf, target: next };
    },
  },
];

describe.each(WAYS)("a move from $name", ({ keys }) => {
  test("[보안] everything opens under the new key and nothing under the old, and each start takes only the key in use", async () => {
    const db = await freshDb();
    const { from, to, wrapperOf } = keys();
    const old = (await openSecretBox(db, from, wrapperOf)).box;
    const values = await filled(db, old);

    const result = await moveToKey(db, from, to, wrapperOf);

    expect(result.stopped).toBeNull();
    expect(result.tables).toEqual({
      egress_cas: { rewrapped: 1, alreadyNew: 0, skipped: 0 },
      secret_values: { rewrapped: 3, alreadyNew: 0, skipped: 0 },
      conversation_turn_queue: { rewrapped: 1, alreadyNew: 0, skipped: 0 },
    });
    expect(await refusal(openSecretBox(db, from, wrapperOf))).toBe(
      "master_key_not_in_use",
    );
    const { box } = await openSecretBox(db, to, wrapperOf);
    expect(await values.opens(box)).toBe(true);
    expect(await values.opensAny(old)).toBe(false);
    expect(await values.turnIsTaken(box)).toBe(true);
  }, 60_000);

  test("run again when done it changes nothing", async () => {
    const db = await freshDb();
    const { from, to, wrapperOf } = keys();
    await filled(db, (await openSecretBox(db, from, wrapperOf)).box);
    await moveToKey(db, from, to, wrapperOf);
    const [rows, custody] = [await sealedRows(db), await readKeyCustody(db)];
    const again = await moveToKey(db, from, to, wrapperOf);
    expect(again.stopped).toBeNull();
    expect(again.tables.secret_values).toEqual({
      rewrapped: 0,
      alreadyNew: 3,
      skipped: 0,
    });
    expect(await sealedRows(db)).toBe(rows);
    expect(await readKeyCustody(db)).toEqual(custody);
  }, 60_000);

  /** Cut with some rows under each key. */
  async function cut() {
    const db = await freshDb();
    const { from, to, wrapperOf, target } = keys();
    const values = await filled(
      db,
      (await openSecretBox(db, from, wrapperOf)).box,
    );
    if (target !== null) {
      // The work key, the authority's and one secret's are wrapped.
      const mend = cutAfter(target, 3);
      await expect(moveToKey(db, from, to, wrapperOf)).rejects.toMatchObject({
        reason: "no_answer",
      });
      mend();
    } else {
      let writes = 0;
      const cutDb = new Proxy(db, {
        get(on, property) {
          const field = Reflect.get(on, property);
          if (property !== "transaction") {
            return typeof field === "function" ? field.bind(on) : field;
          }
          return (work: (tx: Database) => Promise<unknown>) => {
            writes += 1;
            if (writes === 3) throw new Error("cut");
            return on.transaction(work);
          };
        },
      });
      await expect(moveToKey(cutDb, from, to, wrapperOf)).rejects.toThrow(
        "cut",
      );
    }
    const refs = new Set(
      (await db.select().from(secretValues)).map((row) => row.keyRef),
    );
    expect(refs.size).toBe(2);
    return { db, from, to, wrapperOf, values };
  }

  test("[보안] cut off, no server starts on either key, and the same command goes on to the end", async () => {
    const { db, from, to, wrapperOf, values } = await cut();
    for (const key of [from, to]) {
      expect(await refusal(openSecretBox(db, key, wrapperOf))).toBe(
        "master_key_moving",
      );
    }
    const result = await moveToKey(db, from, to, wrapperOf);
    expect(result.stopped).toBeNull();
    expect(result.tables.secret_values).toEqual({
      rewrapped: 2,
      alreadyNew: 1,
      skipped: 0,
    });
    const { box } = await openSecretBox(db, to, wrapperOf);
    expect(await values.opens(box)).toBe(true);
    expect(await values.turnIsTaken(box)).toBe(true);
  }, 60_000);

  test("[보안] cut off, the two keys swapped take everything back", async () => {
    const { db, from, to, wrapperOf, values } = await cut();
    expect((await moveToKey(db, to, from, wrapperOf)).stopped).toBeNull();
    const { box } = await openSecretBox(db, from, wrapperOf);
    expect(await values.opens(box)).toBe(true);
    expect(await values.turnIsTaken(box)).toBe(true);
    expect(await refusal(openSecretBox(db, to, wrapperOf))).toBe(
      "master_key_not_in_use",
    );
  }, 60_000);

  test("[보안] cut off, a move to a third key is refused and changes nothing", async () => {
    const { db, from, wrapperOf } = await cut();
    const third = fakeKeyWrapper();
    const before = [await sealedRows(db), await readKeyCustody(db)];
    await expect(
      moveToKey(db, from, { kind: "service", ref: third.ref }, wrapperOf),
    ).rejects.toMatchObject({
      code: "master_key_not_in_use",
      message: expect.stringContaining("being moved between two other keys"),
    });
    expect([await sealedRows(db), await readKeyCustody(db)]).toEqual(before);
  }, 60_000);

  test("two runs of it at once end as one", async () => {
    const db = await freshDb();
    const { from, to, wrapperOf } = keys();
    const values = await filled(
      db,
      (await openSecretBox(db, from, wrapperOf)).box,
    );
    const both = await Promise.all([
      moveToKey(db, from, to, wrapperOf),
      moveToKey(db, from, to, wrapperOf),
    ]);
    expect(both.map(({ stopped }) => stopped)).toEqual([null, null]);
    const { box } = await openSecretBox(db, to, wrapperOf);
    expect(await values.opens(box)).toBe(true);
    expect(await values.turnIsTaken(box)).toBe(true);
  }, 60_000);
});

describe("a move that should not begin", () => {
  test("[보안] an old key that is not the installation's stops before the mark: the servers still start", async () => {
    const db = await freshDb();
    const { key } = hexKey();
    const values = await filled(db, (await openSecretBox(db, key)).box);
    const kms = fakeKeyWrapper();
    const { wrapperOf, keyOf } = services(kms);
    const result = await moveToKey(db, hexKey().key, keyOf(kms), wrapperOf);
    expect(result.stopped?.reason).toBe("opens_with_neither_key");
    expect(await db.select().from(keyCustody)).toEqual([]);
    expect(await values.opens((await openSecretBox(db, key)).box)).toBe(true);
  }, 60_000);

  test("a new key the service does not let this server use stops before the mark", async () => {
    const db = await freshDb();
    const { key } = hexKey();
    await filled(db, (await openSecretBox(db, key)).box);
    const kms = fakeKeyWrapper();
    kms.failing = "no_permission";
    const { wrapperOf, keyOf } = services(kms);
    await expect(
      moveToKey(db, key, keyOf(kms), wrapperOf),
    ).rejects.toMatchObject({ reason: "no_permission" });
    expect(await db.select().from(keyCustody)).toEqual([]);
  }, 60_000);

  test("two keys of which neither is in use are refused", async () => {
    const db = await freshDb();
    const kms = fakeKeyWrapper();
    const { wrapperOf, keyOf } = services(kms);
    await openSecretBox(db, keyOf(kms), wrapperOf);
    await expect(
      moveToKey(db, hexKey().key, hexKey().key, wrapperOf),
    ).rejects.toMatchObject({
      code: "master_key_not_in_use",
      message: expect.stringContaining("neither of the two keys"),
    });
  }, 60_000);
});

describe("going back", () => {
  test("[보안] moved to a key service and back to the key, every value is as the release before reads it", async () => {
    const db = await freshDb();
    const { bytes, key } = hexKey();
    const { box: first } = await openSecretBox(db, key);
    const values = await filled(db, first);
    const kms = fakeKeyWrapper();
    const { wrapperOf, keyOf } = services(kms);
    await moveToKey(db, key, keyOf(kms), wrapperOf);
    await moveToKey(db, keyOf(kms), key, wrapperOf);

    // As that release opens a stored value: AES-256-GCM under the key
    // itself, with no column of this release read.
    for (const row of await db.select().from(secretValues)) {
      expect([row.wrappedKey, row.keyRef]).toEqual([null, null]);
      const sealed = Buffer.from(row.ciphertext);
      const decipher = createDecipheriv("aes-256-gcm", bytes, row.nonce);
      decipher.setAAD(
        Buffer.from(
          [
            row.id,
            row.workspaceId,
            row.ownerRef,
            row.purpose,
            row.secretVersion,
            row.keyVersion,
          ].join("|"),
        ),
      );
      decipher.setAuthTag(sealed.subarray(-16));
      const value = Buffer.concat([
        decipher.update(sealed.subarray(0, -16)),
        decipher.final(),
      ]).toString("utf8");
      expect(value.slice(-4) === row.last4).toBe(true);
    }
    expect(await db.select().from(keyCustody)).toEqual([]);
    expect(await values.opens(first)).toBe(true);
    expect(await values.turnIsTaken(first)).toBe(true);
  }, 60_000);

  test("[보안] without moving back, the key the installation had before opens nothing", async () => {
    const db = await freshDb();
    const { key } = hexKey();
    const { box: first } = await openSecretBox(db, key);
    const values = await filled(db, first);
    const kms = fakeKeyWrapper();
    const { wrapperOf, keyOf } = services(kms);
    await moveToKey(db, key, keyOf(kms), wrapperOf);
    expect(await values.opensAny(first)).toBe(false);
  }, 60_000);

  test("[보안] a backup from before the move opens with the key of that time, and not with the new one", async () => {
    const pool = await migratedPGlite();
    const db = overPool(pool);
    const { key } = hexKey();
    const values = await filled(db, (await openSecretBox(db, key)).box);
    const backup = await pool.dumpDataDir("none");
    const kms = fakeKeyWrapper();
    const { wrapperOf, keyOf } = services(kms);
    await moveToKey(db, key, keyOf(kms), wrapperOf);

    const restored = overPool(new PGlite({ loadDataDir: backup }));
    expect(await refusal(openSecretBox(restored, keyOf(kms), wrapperOf))).toBe(
      "master_key_not_in_use",
    );
    const { box } = await openSecretBox(restored, key);
    expect(await values.opens(box, restored)).toBe(true);
    expect(await values.turnIsTaken(box, restored)).toBe(true);
  }, 60_000);
});

test("[보안] no transaction waits on a slow key service, while values are kept, opened and moved", async () => {
  const SLOW_MS = 400;
  const plain = await freshDb();
  let open = 0;
  let longest = 0;
  let transactions = 0;
  const db = new Proxy(plain, {
    get(on, property) {
      const field = Reflect.get(on, property);
      if (property !== "transaction") {
        return typeof field === "function" ? field.bind(on) : field;
      }
      return (work: (tx: Database) => Promise<unknown>, config: undefined) =>
        on.transaction(async (tx) => {
          const began = performance.now();
          open += 1;
          transactions += 1;
          try {
            return await work(tx);
          } finally {
            open -= 1;
            longest = Math.max(longest, performance.now() - began);
          }
        }, config);
    },
  });
  const kms = fakeKeyWrapper();
  const next = fakeKeyWrapper();
  const askedInside: string[] = [];
  for (const wrapper of [kms, next]) {
    wrapper.onCall = async () => {
      if (open > 0) askedInside.push(wrapper.calls.at(-1)?.kind ?? "");
      await Bun.sleep(SLOW_MS);
    };
  }
  const { wrapperOf, keyOf } = services(kms, next);
  const start = async (wrapper: FakeKeyWrapper) =>
    (await openSecretBox(db, keyOf(wrapper), wrapperOf)).box;
  const values = await filled(db, await start(kms));
  expect(await values.opens(await start(kms), db)).toBe(true);
  await moveToKey(db, keyOf(kms), keyOf(next), wrapperOf);
  expect(await values.opens(await start(next), db)).toBe(true);

  expect(askedInside).toEqual([]);
  expect(kms.calls.length + next.calls.length).toBeGreaterThan(10);
  expect(transactions).toBeGreaterThan(5);
  expect(longest).toBeLessThan(SLOW_MS);
}, 60_000);

test.each(["no_answer", "key_disabled", "no_permission"] as const)(
  "[보안] a stored model key the service does not open (%s) reads as not opened, never as unset",
  async (reason) => {
    const db = await freshDb();
    await conversationTurnQueueFixture(db);
    const kms = fakeKeyWrapper();
    const { wrapperOf, keyOf } = services(kms);
    const { box } = await openSecretBox(db, keyOf(kms), wrapperOf);
    const value = randomBytes(18).toString("base64url");
    const [workspace] = await db.select().from(workspaces);
    // The row and its value commit together, as the console saves them.
    await secretTransaction(db, box, async (tx, keys) => {
      await tx.insert(providerConnections).values({
        id: "main",
        definition: {
          kind: "litellm",
          endpoint: "http://llm.internal:4000",
          billing: "none",
          auth: { kind: "bearer", stored: "connection:main" },
        },
        credentialSource: "stored",
        origin: "console",
        models: [],
      });
      await writeSecretInTx(
        tx,
        keys,
        {
          workspaceId: workspace?.id as string,
          owner: { kind: "connection", id: "main" },
          purpose: "settings_credential",
        },
        value,
      );
    });
    const read = (await openSecretBox(db, keyOf(kms), wrapperOf)).box;
    kms.failing = reason;
    const settings = await createPostgresInstallationSettingsStore(
      db,
      read,
    ).read({ openStored: true });
    expect([...settings.stored.keys()]).toEqual([]);
    expect([...(settings.notOpened ?? [])]).toEqual(["connection:main"]);
    // A reader that does not go on without the value gets the reason.
    await expect(
      read.withKeysAtHand((keys) =>
        openSecretsOf(
          db,
          keys,
          workspace?.id as string,
          "settings_credential",
          ["connection:main"],
        ),
      ),
    ).rejects.toMatchObject({ name: "KeyServiceError", reason });
    kms.failing = null;
    const back = await createPostgresInstallationSettingsStore(db, read).read({
      openStored: true,
    });
    expect(back.stored.get("connection:main") === value).toBe(true);
    expect([...(back.notOpened ?? [])]).toEqual([]);
  },
  60_000,
);

test("a write says whether the slot held another value before", async () => {
  const db = await freshDb();
  await conversationTurnQueueFixture(db);
  const kms = fakeKeyWrapper();
  const { wrapperOf, keyOf } = services(kms);
  const { box } = await openSecretBox(db, keyOf(kms), wrapperOf);
  const [workspace] = await db.select().from(workspaces);
  const write = (value: string) =>
    secretTransaction(db, box, (tx, keys) =>
      writeSecretInTx(
        tx,
        keys,
        {
          workspaceId: workspace?.id as string,
          owner: { kind: "workspace" },
          purpose: "slack_config_token",
        },
        value,
      ),
    );
  const value = randomBytes(18).toString("base64url");
  expect(await write(value)).toBe(true);
  expect(await write(value)).toBe(false);
  expect(await write(randomBytes(18).toString("base64url"))).toBe(true);
}, 60_000);

test("a value written while its row is being moved is moved as it was written", async () => {
  const db = await freshDb();
  const { key } = hexKey();
  const { box: old } = await openSecretBox(db, key);
  const values = await filled(db, old);
  const [row] = await db
    .select()
    .from(secretValues)
    .orderBy(secretValues.id)
    .limit(1);
  if (row === undefined) throw new Error("no row");
  const slot = {
    workspaceId: values.turn.scope.workspace_id,
    owner: { kind: "workspace" as const },
    purpose: row.purpose as SecretPurpose,
  };
  const written = randomBytes(18).toString("base64url");
  const kms = fakeKeyWrapper();
  const { wrapperOf, keyOf } = services(kms);
  kms.onCall = async () => {
    // The work key, the authority's, then this row's: read, not yet locked.
    if (kms.calls.filter(({ kind }) => kind === "wrap").length !== 3) return;
    kms.onCall = null;
    await createPostgresSecretStore(db, old).put(slot, written);
  };
  expect((await moveToKey(db, key, keyOf(kms), wrapperOf)).stopped).toBeNull();
  const { box } = await openSecretBox(db, keyOf(kms), wrapperOf);
  const read = await createPostgresSecretStore(db, box).get(slot);
  expect(read === written).toBe(true);
  const [after] = await db
    .select()
    .from(secretValues)
    .where(eq(secretValues.id, row.id));
  expect(after?.secretVersion).toBe(row.secretVersion + 1);
}, 60_000);
