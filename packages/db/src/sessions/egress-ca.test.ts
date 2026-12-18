import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  X509Certificate,
} from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  ENDED_ATTEMPT_STATES,
  scopesForRole,
  type WorkerCapabilities,
} from "@werft-ai/contracts";
import {
  callerFor,
  derivedSecretKey,
  type EgressCaRecord,
  openWithKey,
  SecretDecryptError,
  SecretKey,
  type SessionCatalog,
} from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { attempts, memberships, users, workspaces } from "../schema.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { claimedSession, sessionClaim } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";
import { createPostgresEgressCaStore, EGRESS_CA_KEY_USE } from "./egress-ca.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const HOST = "api.example.com";
const CATALOG: SessionCatalog = testSessionCatalog({
  provider: {
    kind: "litellm",
    endpoint: "https://litellm.invalid",
    auth: {
      kind: "api_key",
      value: "provider-key",
      ref: { stored: "connection:test-connection" },
    },
  },
  models: ["claude-sonnet-5"],
  repositories: {
    "sample-app": {
      url: "https://example.invalid/app.git",
      branch: "main",
      auth: { kind: "github_app", registered: true },
    },
  },
});

const masterKey = () =>
  SecretKey.fromHex(randomBytes(32).toString("hex"), "test");

let pool: PGlite;
let db: Database;
let key: SecretKey;
let clock: Date;
const ws = crypto.randomUUID();
const adminId = crypto.randomUUID();

const storeWith = (with_: () => SecretKey = () => key) =>
  createPostgresEgressCaStore(db, with_, { now: () => clock });

const change = (
  mode: "staged" | "now",
  role: "admin" | "member" = "admin",
) => ({
  principal: callerFor(
    {
      kind: "user",
      id: adminId,
      workspace_id: ws,
      role,
      scopes: [...scopesForRole(role)],
    },
    { kind: "web" },
    crypto.randomUUID(),
  ),
  actorUserId: adminId,
  workspaceId: ws,
  mode,
});

type Stored = {
  id: string;
  state: string;
  certificate: Uint8Array;
  fingerprint: string;
  key_version: number | null;
  key_nonce: Uint8Array | null;
  key_ciphertext: Uint8Array | null;
  retired_at: Date | null;
  created_at: Date;
};
const stored = async () =>
  (await pool.query<Stored>("SELECT * FROM egress_cas ORDER BY created_at, id"))
    .rows;
/** A row as a trusted list holds it, read without settling anything. */
const recordOfRow = (row: Stored): EgressCaRecord => ({
  id: row.id,
  state: row.state as EgressCaRecord["state"],
  certificate: row.certificate,
  fingerprint: row.fingerprint,
  createdAt: row.created_at,
  notAfter: row.created_at,
  trustedUntil: null,
});
const receiptsOf = async () =>
  (
    await pool.query<{
      operation: string;
      actor: unknown;
      result: Record<string, { id: string; fingerprint: string }>;
    }>(
      "SELECT operation, actor, result FROM receipts WHERE operation IN ('create_egress_ca', 'rotate_egress_ca') ORDER BY created_at, id",
    )
  ).rows;

const askerSpki = () =>
  generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey.export({
    format: "der",
    type: "spki",
  });

/** The fingerprint of the authority that signed a new leaf for HOST. */
async function signerOfNewLeaf(
  store: ReturnType<typeof storeWith>,
  among: readonly EgressCaRecord[],
): Promise<string | undefined> {
  const { certificate } = await store.signLeaf({
    host: HOST,
    subjectSpki: askerSpki(),
  });
  const leaf = new X509Certificate(certificate);
  return among.find((record) =>
    leaf.verify(new X509Certificate(record.certificate).publicKey),
  )?.fingerprint;
}

/**
 * An open run of a worker that announced `egress_trust`, its claim handed
 * what `trusted` answers: by default what is trusted now. `end` closes it.
 */
async function olderRun(
  trusted: () => Promise<readonly EgressCaRecord[]> = () =>
    storeWith().trusted(),
  capabilities: WorkerCapabilities = { egress_trust: true },
) {
  const worker = await claimedSession(
    db,
    testWorkerGateway(db, CATALOG, {
      egressTrust: { trusted, onUnread: () => {} },
    }),
    testCaller(crypto.randomUUID()),
    { capabilities },
  );
  const id = worker.scope.attempt_id;
  return {
    id,
    end: () =>
      db
        .update(attempts)
        .set({ state: ENDED_ATTEMPT_STATES[0], endedAt: new Date() })
        .where(eq(attempts.id, id)),
  };
}

beforeEach(async () => {
  pool = await migratedPGlite();
  db = drizzle(pool, { schema }) as unknown as Database;
  key = masterKey();
  clock = new Date();
  await db
    .insert(workspaces)
    .values({ id: ws, slug: "egress", name: "egress" });
  await db.insert(users).values({
    id: adminId,
    email: "admin@example.com",
    displayName: "admin",
  });
  await db
    .insert(memberships)
    .values({ workspaceId: ws, userId: adminId, role: "admin" });
});

afterEach(async () => {
  await pool.close();
});

describe("the first authority", () => {
  test("is made at the first leaf, signs it, and leaves a system receipt of its id and fingerprint", async () => {
    const store = storeWith();
    expect((await store.read()).records).toEqual([]);
    expect(await stored()).toEqual([]);

    const asker = askerSpki();
    const { certificate, notAfter } = await store.signLeaf({
      host: HOST,
      subjectSpki: asker,
    });
    const rows = await stored();
    expect(rows.map((row) => row.state)).toEqual(["current"]);
    const [row] = rows;
    if (!row) throw new Error("no authority");
    const ca = new X509Certificate(Buffer.from(row.certificate));
    const leaf = new X509Certificate(certificate);
    expect(leaf.checkIssued(ca)).toBe(true);
    expect(leaf.verify(ca.publicKey)).toBe(true);
    expect(leaf.subjectAltName).toBe(`DNS:${HOST}`);
    expect(
      Buffer.from(leaf.publicKey.export({ format: "der", type: "spki" })),
    ).toEqual(Buffer.from(asker));
    // To the whole second, as the certificate itself says it.
    expect(notAfter.getTime()).toBe(
      Math.floor((clock.getTime() + DAY_MS) / 1000) * 1000,
    );
    expect(new Date(leaf.validTo).getTime()).toBe(notAfter.getTime());
    expect(ca.ca).toBe(true);
    expect(new Date(ca.validTo).getTime()).toBeGreaterThan(
      clock.getTime() + 729 * DAY_MS,
    );
    expect(await receiptsOf()).toEqual([
      {
        operation: "create_egress_ca",
        actor: null,
        result: { current: { id: row.id, fingerprint: row.fingerprint } },
      },
    ]);
  });

  test("reading makes nothing", async () => {
    const store = storeWith();
    expect(await store.read()).toEqual({ records: [], waiting: false });
    expect(await stored()).toEqual([]);
  });

  test("[보안] two API processes starting at once make one row with one fingerprint", async () => {
    const [a, b] = await Promise.all([
      storeWith().trusted(),
      storeWith().trusted(),
    ]);
    const rows = await stored();
    expect(rows.length).toBe(1);
    const made = rows.map((row) => row.fingerprint);
    expect(a.map((record) => record.fingerprint)).toEqual(made);
    expect(b.map((record) => record.fingerprint)).toEqual(made);
    expect((await receiptsOf()).length).toBe(1);
  });

  test("[보안] the table itself takes no second current row", async () => {
    await storeWith().trusted();
    const refused = await pool
      .query(
        "INSERT INTO egress_cas (id, state, certificate, fingerprint, not_after, key_version, key_nonce, key_ciphertext) SELECT gen_random_uuid(), state, certificate, fingerprint, not_after, key_version, key_nonce, key_ciphertext FROM egress_cas",
      )
      .then(
        () => "inserted",
        (error: Error) => error.message,
      );
    expect(refused).toContain("egress_cas_state_key");
    expect((await stored()).length).toBe(1);
  });
});

describe("the sealed private key", () => {
  test("[보안] no column of the row and no receipt holds the key in the clear", async () => {
    await storeWith().trusted();
    const [row] = await stored();
    if (!row?.key_nonce || !row.key_ciphertext) throw new Error("no key");
    // What the columns open to, with the master key: the key the test looks for.
    const pkcs8 = openWithKey(
      derivedSecretKey(key, EGRESS_CA_KEY_USE),
      Buffer.from(`${row.id}|${row.fingerprint}`),
      {
        nonce: Buffer.from(row.key_nonce),
        ciphertext: Buffer.from(row.key_ciphertext),
      },
    );
    const der = Buffer.from(pkcs8, "base64");
    const opened = createPrivateKey({ key: der, format: "der", type: "pkcs8" });
    expect(
      Buffer.from(
        createPublicKey(opened).export({ format: "der", type: "spki" }),
      ),
    ).toEqual(
      Buffer.from(
        new X509Certificate(Buffer.from(row.certificate)).publicKey.export({
          format: "der",
          type: "spki",
        }),
      ),
    );
    // The scalar alone is the key: 32 bytes, inside the PKCS#8.
    const scalar = Buffer.from(
      opened.export({ format: "jwk" }).d ?? "",
      "base64url",
    );
    expect(scalar.length).toBe(32);
    const everything = Buffer.concat([
      ...Object.values(row).map((value) =>
        value instanceof Uint8Array
          ? Buffer.from(value)
          : Buffer.from(String(value)),
      ),
      Buffer.from(JSON.stringify(await receiptsOf())),
    ]);
    for (const secret of [der, scalar]) {
      expect(everything.includes(secret)).toBe(false);
      expect(everything.includes(secret.toString("base64"))).toBe(false);
      expect(everything.includes(secret.toString("hex"))).toBe(false);
    }
    expect(everything.includes(pkcs8)).toBe(false);
    expect(row.key_version).toBe(key.version);
  });

  test("[보안] a sealed key moved onto another row does not open there", async () => {
    const store = storeWith();
    await store.trusted();
    // Held by an older run, so the current row is the one asked to sign.
    await olderRun();
    await store.rotate(change("staged"));
    await pool.query(
      "UPDATE egress_cas AS c SET key_nonce = n.key_nonce, key_ciphertext = n.key_ciphertext FROM egress_cas AS n WHERE c.state = 'current' AND n.state = 'next'",
    );
    const refused = await storeWith()
      .signLeaf({ host: HOST, subjectSpki: askerSpki() })
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(SecretDecryptError);
  });

  test("[보안] another master key signs nothing and makes no second authority", async () => {
    await storeWith().trusted();
    const before = await stored();
    const other = masterKey();
    const refused = await storeWith(() => other)
      .signLeaf({ host: HOST, subjectSpki: askerSpki() })
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(SecretDecryptError);
    expect(await stored()).toEqual(before);
  });

  test("[보안] with no master key nothing is made, signed or rotated", async () => {
    const missing = storeWith(() => {
      throw new Error("master_key_missing");
    });
    const outcomes = await Promise.all(
      [
        () => missing.trusted(),
        () => missing.signLeaf({ host: HOST, subjectSpki: askerSpki() }),
        () => missing.rotate(change("now")),
      ].map((act) => act().catch((error: Error) => error.message)),
    );
    expect(outcomes).toEqual([
      "master_key_missing",
      "master_key_missing",
      "master_key_missing",
    ]);
    expect(await stored()).toEqual([]);
    expect(await receiptsOf()).toEqual([]);

    // An authority that exists keeps its key when a rotation cannot seal a new one.
    await storeWith().trusted();
    const before = await stored();
    expect(
      await missing
        .rotate(change("now"))
        .catch((error: Error) => error.message),
    ).toBe("master_key_missing");
    expect(await stored()).toEqual(before);
  });
});

describe("a staged rotation", () => {
  test("[보안] new sessions trust both at once; the old one signs until no older run is open, then the new one, and the old key is gone", async () => {
    const store = storeWith();
    const [first] = await store.trusted();
    if (!first) throw new Error("no authority");
    const run = await olderRun();

    const rotated = await store.rotate(change("staged"));
    if (rotated.outcome !== "rotated") throw new Error(rotated.outcome);
    expect(rotated.view.records.map((record) => record.state)).toEqual([
      "current",
      "next",
    ]);
    expect(rotated.view.waiting).toBe(true);
    const both = await store.trusted();
    expect(both.map((record) => record.state)).toEqual(["current", "next"]);
    const next = both[1] as EgressCaRecord;
    expect(next.fingerprint).not.toBe(first.fingerprint);
    expect(await signerOfNewLeaf(store, both)).toBe(first.fingerprint);
    expect((await stored()).map((row) => row.state).sort()).toEqual([
      "current",
      "next",
    ]);

    await run.end();
    expect((await store.read()).waiting).toBe(false);
    expect(await signerOfNewLeaf(store, both)).toBe(next.fingerprint);
    const rows = await stored();
    const old = rows.find((row) => row.id === first.id);
    expect(old).toMatchObject({
      state: "retired",
      key_version: null,
      key_nonce: null,
      key_ciphertext: null,
    });
    expect(rows.find((row) => row.id === next.id)?.state).toBe("current");
    expect(
      (await store.trusted()).map((record) => [
        record.state,
        record.fingerprint,
        record.trustedUntil?.getTime() ?? null,
      ]),
    ).toEqual([
      ["current", next.fingerprint, null],
      ["retired", first.fingerprint, clock.getTime() + DAY_MS],
    ]);

    // One millisecond short of a day it is still trusted; at a day it is gone.
    clock = new Date(clock.getTime() + DAY_MS - 1);
    expect((await store.trusted()).length).toBe(2);
    clock = new Date(clock.getTime() + 1);
    expect((await store.trusted()).map((record) => record.fingerprint)).toEqual(
      [next.fingerprint],
    );
    expect((await stored()).map((row) => row.id)).toEqual([next.id]);

    expect(
      (await receiptsOf()).map((receipt) => [
        receipt.operation,
        receipt.actor === null ? "system" : "person",
        receipt.result,
      ]),
    ).toEqual([
      [
        "create_egress_ca",
        "system",
        { current: { id: first.id, fingerprint: first.fingerprint } },
      ],
      [
        "rotate_egress_ca",
        "person",
        {
          current: { id: first.id, fingerprint: first.fingerprint },
          next: { id: next.id, fingerprint: next.fingerprint },
        },
      ],
      [
        "rotate_egress_ca",
        "system",
        {
          current: { id: next.id, fingerprint: next.fingerprint },
          retired: { id: first.id, fingerprint: first.fingerprint },
        },
      ],
    ]);
  });

  test("a run whose claim handed next does not hold it", async () => {
    const store = storeWith();
    await store.trusted();
    await store.rotate(change("staged"));
    await olderRun(async () => (await stored()).map(recordOfRow));
    expect((await store.read()).waiting).toBe(false);
    expect((await store.trusted()).map((record) => record.state)).toEqual([
      "current",
      "retired",
    ]);
  });

  test("[보안] a run claimed after next was made, from a trusted list read before it committed, holds next", async () => {
    const store = storeWith();
    const before = await store.trusted();
    const [first] = before;
    await store.rotate(change("staged"));
    const [next] = (await stored()).filter((row) => row.state === "next");
    const run = await olderRun(async () => before);
    const [attempt] = await db
      .select({
        startedAt: attempts.startedAt,
        fingerprints: attempts.egressCaFingerprints,
      })
      .from(attempts)
      .where(eq(attempts.id, run.id));
    // Started after next was made: only what it was handed tells.
    expect(
      (attempt?.startedAt.getTime() ?? 0) >
        (next?.created_at.getTime() ?? Number.POSITIVE_INFINITY),
    ).toBe(true);
    expect(attempt?.fingerprints).toEqual([first?.fingerprint ?? ""]);
    expect((await store.read()).waiting).toBe(true);
    expect(await signerOfNewLeaf(store, await store.trusted())).toBe(
      first?.fingerprint,
    );
    await run.end();
    expect((await store.read()).waiting).toBe(false);
  });

  test("a run handed no authority, of a worker without egress_trust, does not hold next", async () => {
    const store = storeWith();
    await store.trusted();
    const run = await olderRun(undefined, {});
    await db
      .update(attempts)
      .set({ startedAt: new Date(Date.now() - 60_000) })
      .where(eq(attempts.id, run.id));
    const [attempt] = await db
      .select({ fingerprints: attempts.egressCaFingerprints })
      .from(attempts)
      .where(eq(attempts.id, run.id));
    expect(attempt?.fingerprints).toBeNull();
    await store.rotate(change("staged"));
    expect((await store.read()).waiting).toBe(false);
  });

  test("[보안] two leaves asked at once move it on once", async () => {
    const store = storeWith();
    await store.trusted();
    const rotated = await store.rotate(change("staged"));
    if (rotated.outcome !== "rotated") throw new Error(rotated.outcome);
    const all = rotated.view.records;
    expect((await stored()).map((row) => row.state).sort()).toEqual([
      "current",
      "next",
    ]);
    const signers = await Promise.all([
      signerOfNewLeaf(storeWith(), all),
      signerOfNewLeaf(storeWith(), all),
    ]);
    const next = all.find((record) => record.state === "next");
    expect(signers).toEqual([next?.fingerprint, next?.fingerprint]);
    expect((await stored()).map((row) => row.state).sort()).toEqual([
      "current",
      "retired",
    ]);
    expect(
      (await receiptsOf()).filter(
        (receipt) =>
          receipt.operation === "rotate_egress_ca" && receipt.actor === null,
      ).length,
    ).toBe(1);
  });

  test("reading the status moves a due rotation on, as a leaf does, and still makes no first authority", async () => {
    const store = storeWith();
    const [first] = await store.trusted();
    const run = await olderRun();
    await store.rotate(change("staged"));
    expect((await store.read()).waiting).toBe(true);
    expect((await stored()).map((row) => row.state).sort()).toEqual([
      "current",
      "next",
    ]);
    await run.end();
    const view = await store.read();
    expect(view.waiting).toBe(false);
    expect(
      view.records.map((record) => [
        record.state,
        record.fingerprint === first?.fingerprint,
      ]),
    ).toEqual([
      ["current", false],
      ["retired", true],
    ]);
    expect(
      (await stored()).find((row) => row.id === first?.id)?.key_ciphertext,
    ).toBeNull();
  });

  test("a second staged rotation while one waits is refused and writes nothing", async () => {
    const store = storeWith();
    await store.trusted();
    await olderRun();
    await store.rotate(change("staged"));
    const before = await stored();
    const receipts = (await receiptsOf()).length;
    expect(await store.rotate(change("staged"))).toEqual({
      outcome: "rotation_pending",
    });
    expect(await stored()).toEqual(before);
    expect((await receiptsOf()).length).toBe(receipts);
  });
});

describe("rotating now", () => {
  test("[보안] puts the waiting authority in place whatever runs are open, and ends the old key", async () => {
    const store = storeWith();
    const [first] = await store.trusted();
    await olderRun();
    await store.rotate(change("staged"));
    const next = (await store.read()).records[1];
    if (!first || !next) throw new Error("no authority");

    const rotated = await store.rotate(change("now"));
    if (rotated.outcome !== "rotated") throw new Error(rotated.outcome);
    expect(
      rotated.view.records.map((record) => [record.state, record.fingerprint]),
    ).toEqual([
      ["current", next.fingerprint],
      ["retired", first.fingerprint],
    ]);
    expect(rotated.view.waiting).toBe(false);
    expect(await signerOfNewLeaf(store, rotated.view.records)).toBe(
      next.fingerprint,
    );
    expect(
      (await stored()).find((row) => row.id === first.id)?.key_ciphertext,
    ).toBeNull();
    expect((await receiptsOf()).at(-1)).toMatchObject({
      operation: "rotate_egress_ca",
      result: {
        current: { id: next.id, fingerprint: next.fingerprint },
        retired: { id: first.id, fingerprint: first.fingerprint },
      },
    });
  });

  test("with none waiting makes a new authority in the same step", async () => {
    const store = storeWith();
    const [first] = await store.trusted();
    const rotated = await store.rotate(change("now"));
    if (rotated.outcome !== "rotated") throw new Error(rotated.outcome);
    const [current, retired] = rotated.view.records;
    expect([current?.state, retired?.state]).toEqual(["current", "retired"]);
    expect(retired?.fingerprint).toBe(first?.fingerprint);
    expect(current?.fingerprint).not.toBe(first?.fingerprint);
    expect(await signerOfNewLeaf(store, rotated.view.records)).toBe(
      current?.fingerprint,
    );
  });

  test("with no authority yet, either mode makes the first, by the person", async () => {
    for (const mode of ["staged", "now"] as const) {
      await pool.query("DELETE FROM egress_cas");
      const rotated = await storeWith().rotate(change(mode));
      if (rotated.outcome !== "rotated") throw new Error(rotated.outcome);
      expect(rotated.view.records.map((record) => record.state)).toEqual([
        "current",
      ]);
      const receipt = (await receiptsOf()).at(-1);
      expect(receipt?.operation).toBe("create_egress_ca");
      expect(receipt?.actor).not.toBeNull();
      expect(rotated.receiptId).toMatch(/^[0-9a-f-]{36}$/);
    }
  });

  test("[보안] a person who is no longer an owner or admin changes nothing", async () => {
    const store = storeWith();
    await store.trusted();
    // The workspace keeps an admin: another person takes the role first.
    const otherId = crypto.randomUUID();
    await db.insert(users).values({
      id: otherId,
      email: "other@example.com",
      displayName: "other",
    });
    await db
      .insert(memberships)
      .values({ workspaceId: ws, userId: otherId, role: "admin" });
    await db
      .update(memberships)
      .set({ role: "member" })
      .where(eq(memberships.userId, adminId));
    const before = await stored();
    for (const mode of ["staged", "now"] as const) {
      expect(await store.rotate(change(mode))).toEqual({
        outcome: "actor_inactive",
      });
    }
    expect(await stored()).toEqual(before);
    expect((await receiptsOf()).length).toBe(1);
  });
});

describe("a claim", () => {
  const fingerprintsOf = async (attemptId: string) =>
    (
      await db
        .select({ fingerprints: attempts.egressCaFingerprints })
        .from(attempts)
        .where(eq(attempts.id, attemptId))
    )[0]?.fingerprints;

  const claimWith = (
    egressTrust: NonNullable<
      Parameters<typeof testWorkerGateway>[2]
    >["egressTrust"],
    capabilities: WorkerCapabilities,
  ) =>
    sessionClaim(
      db,
      testWorkerGateway(db, CATALOG, egressTrust ? { egressTrust } : {}),
      testCaller(crypto.randomUUID()),
      { capabilities },
    );

  test("[보안] hands a worker that announced egress_trust each trusted authority as PEM, and keeps their fingerprints on the attempt", async () => {
    const store = storeWith();
    await store.trusted();
    await olderRun();
    await store.rotate(change("staged"));
    const trusted = await store.trusted();
    expect(trusted.length).toBe(2);

    const { claimed } = await claimWith(
      { trusted: () => store.trusted(), onUnread: () => {} },
      { egress_trust: true },
    );
    const handed = claimed.egress_trust?.certificates ?? [];
    expect(handed.map((certificate) => certificate.fingerprint)).toEqual(
      trusted.map((record) => record.fingerprint),
    );
    for (const [index, certificate] of handed.entries()) {
      expect(certificate.pem.startsWith("-----BEGIN CERTIFICATE-----")).toBe(
        true,
      );
      expect(new X509Certificate(certificate.pem).fingerprint256).toBe(
        new X509Certificate(trusted[index]?.certificate ?? new Uint8Array())
          .fingerprint256,
      );
      expect(certificate.pem.includes("PRIVATE")).toBe(false);
    }
    expect(await fingerprintsOf(claimed.attempt_id)).toEqual(
      trusted.map((record) => record.fingerprint),
    );
  });

  test("hands a worker that did not announce it nothing, and keeps nothing", async () => {
    const store = storeWith();
    let asked = 0;
    const { claimed } = await claimWith(
      {
        trusted: () => {
          asked += 1;
          return store.trusted();
        },
        onUnread: () => {},
      },
      {},
    );
    expect(claimed.egress_trust).toBeUndefined();
    expect(await fingerprintsOf(claimed.attempt_id)).toBeNull();
    expect(asked).toBe(0);
  });

  test("[보안] a trusted list that cannot be read hands nothing, keeps nothing, and is told by attempt and error name alone", async () => {
    const unread: Array<{ attemptId: string; reason: string }> = [];
    const { claimed } = await claimWith(
      {
        trusted: () => Promise.reject(new SecretDecryptError()),
        onUnread: (failure) => unread.push(failure),
      },
      { egress_trust: true },
    );
    expect(claimed.egress_trust).toBeUndefined();
    expect(await fingerprintsOf(claimed.attempt_id)).toBeNull();
    expect(unread).toEqual([
      { attemptId: claimed.attempt_id, reason: "SecretDecryptError" },
    ]);
  });
});
