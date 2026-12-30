import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { PackageInstall } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  attempts,
  packageVersions,
  sessionPackageVersions,
  sessions,
  workerCredentials,
} from "../schema.ts";
import { sessionPinColumns } from "../testing/spec-pins.ts";
import {
  claimPackageAdvisoryFetch,
  readPackageAdvisoryList,
  readPackageAdvisoryListAt,
  settlePackageAdvisoryFetch,
  storePackageAdvisoryList,
} from "./advisory-list.ts";
import { recordPackageInstalls } from "./package-installs.ts";

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

const hashOf = (token: string) =>
  new Uint8Array(createHash("sha256").update(token).digest());

const SESSIONS = [
  "4f1c2b3a-5d6e-4f70-8a91-b2c3d4e5f607",
  "5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d",
] as const;

/** A session with a packages token, whose hash is returned. */
async function session(
  id: string,
  credential: { purpose?: string; revokedAt?: Date } = {},
) {
  // Only the rows a report reads; their foreign keys are not under test.
  await client.exec("SET session_replication_role = replica");
  await db.insert(sessions).values({
    id,
    ownerId: "owner-installs",
    repoUrl: "https://github.com/acme/app.git",
    branch: "main",
    repositoryId: "app",
    checkpointRevision: 1,
    ...sessionPinColumns(),
  });
  await db.insert(attempts).values({
    id: `att-${id}`,
    sessionId: id,
    executionId: `exec-${id}`,
    leaseEpoch: 1,
    executionGeneration: 1,
    authRevision: 1,
    state: "running",
    leaseExpiresAt: new Date("2030-01-01T00:00:00Z"),
  });
  const tokenHash = hashOf(randomBytes(24).toString("hex"));
  await db.insert(workerCredentials).values({
    tokenHash,
    attemptId: `att-${id}`,
    purpose: credential.purpose ?? "packages",
    binding: "public",
    expiresAt: new Date("2030-01-01T00:00:00Z"),
    revokedAt: credential.revokedAt ?? null,
  });
  await client.exec("SET session_replication_role = origin");
  return tokenHash;
}

const taken = (
  name: string,
  version: string,
  early: PackageInstall["early"] = null,
): PackageInstall => ({ registry: "npm", package: name, version, early });

describe("recordPackageInstalls", () => {
  test("a version is kept once for good and once for each session, with what let it in early", async () => {
    const [one, two] = [await session(SESSIONS[0]), await session(SESSIONS[1])];
    const first = [
      taken("left-pad", "1.3.0"),
      taken("left-pad", "1.3.0"),
      taken("ms", "2.1.3", "fix"),
    ];
    for (const packages of [first, first, []]) {
      expect(
        await recordPackageInstalls(db, { tokenHash: one, packages }),
      ).toEqual({ outcome: "recorded", sessionId: SESSIONS[0] });
    }
    await recordPackageInstalls(db, {
      tokenHash: two,
      packages: [taken("ms", "2.1.3", "lockfile")],
    });
    const versions = await db
      .select({ name: packageVersions.name, version: packageVersions.version })
      .from(packageVersions)
      .orderBy(packageVersions.name);
    expect(versions).toEqual([
      { name: "left-pad", version: "1.3.0" },
      { name: "ms", version: "2.1.3" },
    ]);
    const { sessionId, name, early } = sessionPackageVersions;
    expect(
      await db
        .select({ sessionId, name, early })
        .from(sessionPackageVersions)
        .orderBy(sessionId, name),
    ).toEqual([
      { sessionId: SESSIONS[0], name: "left-pad", early: null },
      { sessionId: SESSIONS[0], name: "ms", early: "fix" },
      { sessionId: SESSIONS[1], name: "ms", early: "lockfile" },
    ]);
  });

  test("the last install of a version moves once an hour has gone by, and the first stays", async () => {
    const tokenHash = await session(SESSIONS[0]);
    const report = { tokenHash, packages: [taken("ms", "2.1.3")] };
    const lastWas = async (ago: string) => {
      await db.update(packageVersions).set({
        firstInstalledAt: sql`now() - interval '3 days'`,
        lastInstalledAt: sql`now() - ${ago}::interval`,
      });
      await recordPackageInstalls(db, report);
      const [row] = await db
        .select({
          moved: sql<boolean>`${packageVersions.lastInstalledAt} > now() - interval '1 minute'`,
          firstStays: sql<boolean>`${packageVersions.firstInstalledAt} < now() - interval '2 days'`,
        })
        .from(packageVersions);
      return row;
    };
    await recordPackageInstalls(db, report);
    expect(await lastWas("50 minutes")).toEqual({
      moved: false,
      firstStays: true,
    });
    expect(await lastWas("70 minutes")).toEqual({
      moved: true,
      firstStays: true,
    });
  });

  test("a token that has ended still counts, and one of another purpose or unknown does not", async () => {
    const packages = [taken("ms", "2.1.3")];
    const ended = await session(SESSIONS[0], { revokedAt: new Date(0) });
    const other = await session(SESSIONS[1], { purpose: "provider" });
    const outcomes = [];
    for (const tokenHash of [other, hashOf("unknown"), ended]) {
      outcomes.push(
        (await recordPackageInstalls(db, { tokenHash, packages })).outcome,
      );
    }
    expect(outcomes).toEqual(["invalid_token", "invalid_token", "recorded"]);
    expect(await db.$count(sessionPackageVersions)).toBe(1);
  });

  test("a deleted session takes its own rows with it and leaves the versions", async () => {
    const packages = [taken("ms", "2.1.3")];
    for (const id of SESSIONS) {
      await recordPackageInstalls(db, {
        tokenHash: await session(id),
        packages,
      });
    }
    await db.delete(workerCredentials);
    await db.delete(attempts);
    await db.delete(sessions).where(eq(sessions.id, SESSIONS[0]));
    expect(
      await db
        .select({ sessionId: sessionPackageVersions.sessionId })
        .from(sessionPackageVersions),
    ).toEqual([{ sessionId: SESSIONS[1] }]);
    expect(await db.$count(packageVersions)).toBe(1);
  });
});

describe("the advisory list in use", () => {
  const listOf = (text: string, at: string) => ({
    content: new TextEncoder().encode(text),
    sha256: createHash("sha256").update(text).digest("hex"),
    generatedAt: new Date(at),
  });

  test("a newer list takes the place of an older one, never the other way", async () => {
    expect(await readPackageAdvisoryList(db)).toBeNull();
    expect(await readPackageAdvisoryListAt(db)).toBeNull();
    const old = listOf("old", "2026-12-01T00:00:00Z");
    const next = listOf("next", "2026-12-02T00:00:00Z");
    // A try leaves a row with no list in it.
    await claimPackageAdvisoryFetch(db, { ms: 1, afterFailureMs: 1 });
    expect(await readPackageAdvisoryList(db)).toBeNull();
    const stored = [];
    for (const list of [old, next, next, old]) {
      stored.push(await storePackageAdvisoryList(db, list));
    }
    expect(stored).toEqual([true, true, false, false]);
    const { sha256, content, generatedAt } = next;
    expect(await readPackageAdvisoryList(db, old.sha256)).toEqual({
      sha256,
      content,
    });
    expect(await readPackageAdvisoryList(db, sha256)).toBe("unchanged");
    expect(await readPackageAdvisoryListAt(db)).toEqual(generatedAt);
  });

  test("one try is claimed at a time, the next after its wait, sooner after a failure", async () => {
    const every = { ms: 6 * 3_600_000, afterFailureMs: 1_800_000 };
    const claimAfter = async (ago: string) => {
      await db.execute(
        sql`UPDATE package_advisory_list SET tried_at = now() - ${ago}::interval`,
      );
      return claimPackageAdvisoryFetch(db, every);
    };
    expect(await claimPackageAdvisoryFetch(db, every)).toBe(true);
    expect(await claimPackageAdvisoryFetch(db, every)).toBe(false);
    expect(await claimAfter("5 hours")).toBe(false);
    expect(await claimAfter("7 hours")).toBe(true);
    expect(await settlePackageAdvisoryFetch(db, true)).toBe(true);
    expect(await settlePackageAdvisoryFetch(db, true)).toBe(false);
    expect(await claimAfter("20 minutes")).toBe(false);
    expect(await claimAfter("40 minutes")).toBe(true);
    expect(await settlePackageAdvisoryFetch(db, false)).toBe(true);
    expect(await claimAfter("40 minutes")).toBe(false);
  });
});
