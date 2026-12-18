import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type ImagePackagesDigest,
  imagePackagesDigestSchema,
} from "@werft-ai/contracts";
import type { WorkerGateway } from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import * as schema from "../schema.ts";
import {
  type TestWorker,
  testWorkerGateway,
  workerOf,
} from "../testing/gateway.ts";
import { launchSession } from "../testing/launches.ts";
import {
  fixtureRelease,
  TEST_MODEL,
  testSessionCatalog,
} from "../testing/spec-pins.ts";
import { createPostgresImagePackages } from "./image-packages.ts";
import { createPostgresSessionUnitOfWork } from "./postgres-unit-of-work.ts";

/**
 * A worker image announces its package list by digest at claim time; the
 * API asks for the list only when it keeps none under that digest, and keeps
 * only the list this attempt's claim announced, once.
 */

const OWNER = testCaller(crypto.randomUUID());
const LIMITS = { queuedInputLimitPerSession: 1_000, storageLimitBytes: 1e15 };

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let gateway: WorkerGateway;
let warnings: Array<{ message: string; fields: Record<string, unknown> }>;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  warnings = [];
  gateway = testWorkerGateway(
    db,
    testSessionCatalog({
      models: [TEST_MODEL],
      repositories: {
        "sample-app": {
          url: "https://example.invalid/app.git",
          branch: "main",
          auth: { kind: "github_app", registered: true },
        },
      },
    }),
    {
      imagePackages: {
        store: createPostgresImagePackages(db),
        logger: {
          warn: (message, fields) => warnings.push({ message, fields }),
        },
      },
    },
  );
});

afterEach(async () => {
  await client.close();
});

/** A list file as an image writes it, made unique per call, with its digest. */
function listFile(): { text: string; digest: ImagePackagesDigest } {
  const text = `${JSON.stringify({
    python: { pypdf: "6.1.3" },
    system: { git: "1:2.47.3-0+deb13u1" },
    commands: ["git", `tool-${crypto.randomUUID()}`],
  })}\n`;
  const digest = imagePackagesDigestSchema.parse(
    createHash("sha256").update(text).digest("hex"),
  );
  return { text, digest };
}

async function queuedSession(): Promise<string> {
  const accepted = await createPostgresSessionUnitOfWork(db).acceptInputAtomic({
    limits: LIMITS,
    principal: OWNER,
    idempotencyKey: crypto.randomUUID(),
    payloadHash: crypto.randomUUID(),
    agentReleaseId: await fixtureRelease(db),
    model: TEST_MODEL,
    repository: {
      id: "sample-app",
      url: "https://example.invalid/app.git",
      branch: "main",
    },
    message: "first input",
  });
  if (accepted.outcome !== "accepted") throw new Error(accepted.outcome);
  return accepted.response.session_id;
}

/** A new session claimed by a worker that announced `digest`, if any. */
async function claimed(digest?: ImagePackagesDigest) {
  const launch = await launchSession(db, { sessionId: await queuedSession() });
  const claim = await gateway.bootstrapClaim(
    { kind: "bootstrap" },
    {
      execution_id: launch.executionId,
      execution_generation: launch.generation,
      credential: { kind: "launch_nonce", nonce: launch.nonce },
      ...(digest === undefined ? {} : { image_packages: { digest } }),
    },
  );
  return { claim, worker: workerOf(claim, launch.executionId) };
}

const handIn = (
  worker: TestWorker,
  list: { text: string; digest: ImagePackagesDigest },
) => gateway.imagePackages(worker.principal, { ...worker.scope, ...list });

async function keptRows() {
  return db.select().from(schema.workerImagePackages);
}

/** The kept rows, times as text so they compare. */
async function keptRowsAsText() {
  return (await keptRows()).map((row) => ({
    ...row,
    reportedAt: row.reportedAt.toISOString(),
  }));
}

async function announcedBy(attemptId: string) {
  const [row] = await db
    .select({ digest: schema.attempts.imagePackagesDigest })
    .from(schema.attempts)
    .where(eq(schema.attempts.id, attemptId));
  return row?.digest;
}

describe("image package lists", () => {
  test("a digest the API keeps no list under is asked for, and its list is kept", async () => {
    const list = listFile();
    const { claim, worker } = await claimed(list.digest);
    expect(claim.image_packages_wanted).toBe(true);
    expect(await announcedBy(claim.attempt_id)).toBe(list.digest);

    expect(await handIn(worker, list)).toEqual({ stored: true });
    expect(
      (await keptRows()).map(({ digest, packages }) => ({ digest, packages })),
    ).toEqual([{ digest: list.digest, packages: JSON.parse(list.text) }]);
  });

  test("a digest already kept is not asked for again", async () => {
    const list = listFile();
    const first = await claimed(list.digest);
    await handIn(first.worker, list);

    const second = await claimed(list.digest);
    expect(second.claim.image_packages_wanted).toBeUndefined();
    expect(await announcedBy(second.claim.attempt_id)).toBe(list.digest);
  });

  test("a claim that announces no list still binds, asks for none and keeps none", async () => {
    // What a worker sends when its image holds no list file, or one it could
    // not read.
    const { claim } = await claimed();
    expect(claim.attempt_id).toStartWith("att_");
    expect(claim.image_packages_wanted).toBeUndefined();
    expect(await announcedBy(claim.attempt_id)).toBeNull();
    expect(await keptRows()).toEqual([]);
  });

  test("a list under another digest than the claim announced is refused and logged, and nothing is kept", async () => {
    const announced = listFile();
    const other = listFile();
    const { worker } = await claimed(announced.digest);

    await expect(handIn(worker, other)).rejects.toMatchObject({
      status: 403,
      code: "FORBIDDEN",
    });
    expect(await keptRows()).toEqual([]);
    expect(warnings).toEqual([
      {
        message: "Image package list refused",
        fields: {
          reason: "other_digest",
          digest: other.digest,
          session_id: worker.scope.session_id,
          attempt_id: worker.scope.attempt_id,
        },
      },
    ]);
  });

  test("an attempt whose claim announced no list cannot hand one in", async () => {
    const list = listFile();
    const { worker } = await claimed();

    await expect(handIn(worker, list)).rejects.toMatchObject({
      status: 403,
      code: "FORBIDDEN",
    });
    expect(await keptRows()).toEqual([]);
    expect(warnings.map(({ fields }) => fields.reason)).toEqual([
      "not_announced",
    ]);
  });

  test("a second list under a kept digest leaves the first as it was", async () => {
    const list = listFile();
    const first = await claimed(list.digest);
    await handIn(first.worker, list);
    // What the first hand-in kept, made recognisable so a rewrite would show.
    const marker = {
      python: {},
      system: {},
      commands: [`kept-${crypto.randomUUID()}`],
    };
    await db
      .update(schema.workerImagePackages)
      .set({ packages: marker })
      .where(eq(schema.workerImagePackages.digest, list.digest));
    const before = await keptRowsAsText();

    // A claim that raced the first one's hand-in announced the same digest.
    const second = await claimed(list.digest);
    expect(await handIn(second.worker, list)).toEqual({ stored: false });
    expect(await keptRowsAsText()).toEqual(before);
    expect(before[0]?.packages).toEqual(marker);
  });

  test("a list that does not hash to its digest is refused and not kept", async () => {
    const list = listFile();
    const { worker } = await claimed(list.digest);

    await expect(
      handIn(worker, { digest: list.digest, text: `${list.text} ` }),
    ).rejects.toMatchObject({ status: 400, code: "BAD_REQUEST" });
    expect(await keptRows()).toEqual([]);
    expect(warnings.map(({ fields }) => fields.reason)).toEqual([
      "digest_mismatch",
    ]);
  });

  test("a text that hashes to its digest but is not a package list is refused and not kept", async () => {
    const texts = [
      "not json\n",
      "[]\n",
      `${JSON.stringify({ python: {}, system: {} })}\n`,
      `${JSON.stringify({ python: {}, system: {}, commands: [], extra: 1 })}\n`,
      `${JSON.stringify({ python: { pypdf: 6 }, system: {}, commands: [] })}\n`,
    ];
    for (const text of texts) {
      const digest = imagePackagesDigestSchema.parse(
        createHash("sha256").update(text).digest("hex"),
      );
      const { worker } = await claimed(digest);
      await expect(handIn(worker, { text, digest })).rejects.toMatchObject({
        status: 400,
        code: "BAD_REQUEST",
      });
    }
    expect(await keptRows()).toEqual([]);
    expect(warnings.map(({ fields }) => fields.reason)).toEqual(
      texts.map(() => "unreadable"),
    );
  });

  // An image newer than this API writes a field it does not know, as
  // `python_modules` is to an API from before it: the claim binds and only
  // the list is not kept, so the next claim asks for it again.
  test("a list with a field this API does not know is not kept, while its claim binds and the next claim asks again", async () => {
    const text = `${JSON.stringify({
      python: {},
      system: {},
      commands: [],
      [`field_${crypto.randomUUID().slice(0, 8)}`]: ["docx"],
    })}\n`;
    const digest = imagePackagesDigestSchema.parse(
      createHash("sha256").update(text).digest("hex"),
    );
    const { claim, worker } = await claimed(digest);
    expect(claim.attempt_id).toStartWith("att_");
    expect(claim.image_packages_wanted).toBe(true);
    expect(await announcedBy(claim.attempt_id)).toBe(digest);

    await expect(handIn(worker, { text, digest })).rejects.toMatchObject({
      status: 400,
      code: "BAD_REQUEST",
    });
    expect(await keptRows()).toEqual([]);
    expect((await claimed(digest)).claim.image_packages_wanted).toBe(true);
  });

  test("the latest list is the one kept last; none before any", async () => {
    const store = createPostgresImagePackages(db);
    expect(await store.list()).toEqual([]);

    const older = listFile();
    const newer = listFile();
    for (const list of [older, newer]) {
      const { worker } = await claimed(list.digest);
      await handIn(worker, list);
    }
    await db
      .update(schema.workerImagePackages)
      .set({ reportedAt: new Date("2026-12-01T00:00:00.000Z") })
      .where(eq(schema.workerImagePackages.digest, older.digest));
    await db
      .update(schema.workerImagePackages)
      .set({ reportedAt: new Date("2026-12-02T00:00:00.000Z") })
      .where(eq(schema.workerImagePackages.digest, newer.digest));

    const [latest] = await store.list();
    expect({
      ...latest,
      reportedAt: latest?.reportedAt.toISOString(),
    }).toEqual({
      digest: newer.digest,
      packages: JSON.parse(newer.text),
      reportedAt: "2026-12-02T00:00:00.000Z",
    });
  });

  test("a list handed in under a lapsed lease or another epoch is refused and not kept", async () => {
    const list = listFile();
    const { worker } = await claimed(list.digest);

    await db
      .update(schema.attempts)
      .set({ leaseExpiresAt: new Date(Date.now() - 60_000) })
      .where(eq(schema.attempts.id, worker.scope.attempt_id));
    await expect(handIn(worker, list)).rejects.toMatchObject({
      status: 409,
      code: "LEASE_EXPIRED",
    });
    expect(await keptRows()).toEqual([]);

    await db
      .update(schema.sessions)
      .set({ leaseEpoch: worker.scope.lease_epoch + 1 })
      .where(eq(schema.sessions.id, worker.scope.session_id));
    await expect(handIn(worker, list)).rejects.toMatchObject({
      status: 409,
      code: "STALE_EPOCH",
    });
    expect(await keptRows()).toEqual([]);
    expect(warnings).toEqual([]);
  });

  test("the kept lists read newest first, and none before any is kept", async () => {
    const store = createPostgresImagePackages(db);
    expect(await store.list()).toEqual([]);
    const older = listFile();
    const newer = listFile();
    const packagesOf = (text: string) => JSON.parse(text);
    await db.insert(schema.workerImagePackages).values([
      {
        digest: older.digest,
        packages: packagesOf(older.text),
        reportedAt: new Date("2026-12-01T09:00:00.000Z"),
      },
      {
        digest: newer.digest,
        packages: packagesOf(newer.text),
        reportedAt: new Date("2026-12-15T09:00:00.000Z"),
      },
    ]);
    const listed = (await store.list()).map((one) => ({
      ...one,
      reportedAt: one.reportedAt.toISOString(),
    }));
    expect(listed).toEqual([
      {
        digest: newer.digest,
        packages: packagesOf(newer.text),
        reportedAt: "2026-12-15T09:00:00.000Z",
      },
      {
        digest: older.digest,
        packages: packagesOf(older.text),
        reportedAt: "2026-12-01T09:00:00.000Z",
      },
    ]);
  });

  test("lists kept at the same moment read in digest order, whatever order they were kept in", async () => {
    const [low, high] = [listFile(), listFile()].sort((a, b) =>
      a.digest < b.digest ? -1 : 1,
    );
    if (low === undefined || high === undefined) throw new Error("no lists");
    const reportedAt = new Date("2026-12-15T09:00:00.000Z");
    await db.insert(schema.workerImagePackages).values([
      { digest: high.digest, packages: JSON.parse(high.text), reportedAt },
      { digest: low.digest, packages: JSON.parse(low.text), reportedAt },
    ]);
    const listed = await createPostgresImagePackages(db).list();
    expect(listed.map((one) => one.digest)).toEqual([low.digest, high.digest]);
  });
});
