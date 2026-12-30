import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { receiptIdParamsSchema } from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentReleases,
  agents,
  attempts,
  receipts,
  sessions,
  workerCredentials,
} from "../schema.ts";
import { makeFixtureRelease, sessionPinColumns } from "../testing/spec-pins.ts";
import { recordPackageHold, sessionPackagesSwitch } from "./package-holds.ts";

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  // Only the rows the hold reads; their foreign keys are not under test.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

const SESSION = "4f1c2b3a-5d6e-4f70-8a91-b2c3d4e5f607";
const USER = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const hashOf = (token: string) =>
  new Uint8Array(createHash("sha256").update(token).digest());

async function seed(credential: {
  token: string;
  purpose?: string;
  revokedAt?: Date | null;
  expiresAt?: Date;
}): Promise<void> {
  await db.insert(sessions).values({
    id: SESSION,
    ownerId: "owner-holds",
    repoUrl: "https://github.com/acme/app.git",
    branch: "main",
    repositoryId: "app",
    checkpointRevision: 1,
    ...sessionPinColumns(),
    createdByUserId: USER,
  });
  await db.insert(attempts).values({
    id: "att-holds",
    sessionId: SESSION,
    executionId: "exec-holds",
    leaseEpoch: 1,
    executionGeneration: 1,
    authRevision: 1,
    state: "running",
    leaseExpiresAt: new Date("2030-01-01T00:00:00Z"),
  });
  await db.insert(workerCredentials).values({
    tokenHash: hashOf(credential.token),
    attemptId: "att-holds",
    purpose: credential.purpose ?? "packages",
    binding: "public",
    expiresAt: credential.expiresAt ?? new Date("2030-01-01T00:00:00Z"),
    revokedAt: credential.revokedAt ?? null,
  });
}

const report = (token: string, version = "2.0.0") => ({
  tokenHash: hashOf(token),
  registry: "npm",
  package: "left-pad",
  version,
  publishedAt: new Date("2026-12-01T09:00:00.000Z"),
  minReleaseAgeDays: 7,
});

describe("recordPackageHold", () => {
  test("a held release is one failed fetch_package receipt per attempt, naming the release and when it is taken", async () => {
    await seed({ token: "wek_live" });
    const first = await recordPackageHold(db, report("wek_live"));
    expect(first.outcome).toBe("recorded");
    // GET /v1/receipts/{id} answers 404 to an id that is not an RFC 9562 UUID.
    const id = first.outcome === "recorded" ? first.receiptId : "";
    expect(receiptIdParamsSchema.safeParse({ id }).success).toBe(true);
    expect(await recordPackageHold(db, report("wek_live"))).toEqual({
      outcome: "duplicate",
    });
    const rows = await db
      .select()
      .from(receipts)
      .where(eq(receipts.operation, "fetch_package"));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      ownerId: "owner-holds",
      status: "failed",
      targetRef: { session_id: SESSION, turn_id: null, request_id: null },
      result: {
        attempt_id: "att-holds",
        agent_id: null,
        registry: "npm",
        package: "left-pad",
        version: "2.0.0",
        published_at: "2026-12-01T09:00:00.000Z",
        available_at: "2026-12-08T09:00:00.000Z",
        min_release_age_days: 7,
        reason_code: "release_too_new",
      },
      error: { code: "FORBIDDEN" },
      actor: {
        principal: { kind: "user", id: USER },
        actor_user_id: USER,
        agent_id: null,
      },
    });
    expect(
      (await recordPackageHold(db, report("wek_live", "2.0.1"))).outcome,
    ).toBe("recorded");
  });

  test("a release the registry gives no time for is a receipt without one", async () => {
    const token = randomBytes(24).toString("hex");
    await seed({ token });
    await recordPackageHold(db, { ...report(token), publishedAt: null });
    const [row] = await db.select().from(receipts);
    expect(row).toMatchObject({
      result: {
        published_at: null,
        available_at: null,
        min_release_age_days: 7,
        reason_code: "release_too_new",
      },
      error: { message: expect.stringContaining("does not say when") },
    });
  });

  test("a release known to be malicious is a receipt of its own, naming the advisory and no date", async () => {
    const token = randomBytes(24).toString("hex");
    await seed({ token });
    const of = { tokenHash: hashOf(token), registry: "npm" };
    await recordPackageHold(db, report(token));
    const refused = { ...of, package: "left-pad", advisoryId: "MAL-2026-1" };
    for (const version of ["2.0.0", "*"]) {
      expect(
        (await recordPackageHold(db, { ...refused, version })).outcome,
      ).toBe("recorded");
    }
    expect(
      (await recordPackageHold(db, { ...refused, version: "2.0.0" })).outcome,
    ).toBe("duplicate");
    const rows = (await db.select().from(receipts)).filter(
      ({ result }) =>
        (result as { reason_code?: string }).reason_code === "known_malware",
    );
    expect(
      rows.map(({ error }) => (error as { message: string }).message).sort(),
    ).toEqual([
      "left-pad is known to be malicious (MAL-2026-1)",
      "left-pad@2.0.0 is known to be malicious (MAL-2026-1)",
    ]);
    expect(rows[0]?.result).toMatchObject({ advisory_id: "MAL-2026-1" });
    expect(rows[0]?.result).not.toHaveProperty("available_at");
  });

  test("a token of another purpose, a revoked one or an expired one records nothing", async () => {
    for (const credential of [
      { token: "wek_other", purpose: "provider" },
      { token: "wek_revoked", revokedAt: new Date("2026-01-01T00:00:00Z") },
      { token: "wek_expired", expiresAt: new Date("2020-01-01T00:00:00Z") },
    ]) {
      await client.exec(
        "DELETE FROM worker_credentials; DELETE FROM attempts; DELETE FROM sessions;",
      );
      await seed(credential);
      expect(await recordPackageHold(db, report(credential.token))).toEqual({
        outcome: "invalid_token",
      });
    }
    expect(await recordPackageHold(db, report("wek_unknown"))).toEqual({
      outcome: "invalid_token",
    });
    expect(await db.select().from(receipts)).toEqual([]);
  });
});

describe("sessionPackagesSwitch", () => {
  test("reads the switch of the session's agent as it stands; a session with no agent, or no session, is off and names no agent", async () => {
    await seed({ token: "switch-token" });
    expect(await sessionPackagesSwitch(db, SESSION)).toEqual({
      enabled: false,
      agentId: null,
      agentStatus: null,
    });
    const releaseId = await makeFixtureRelease(db);
    await db
      .update(sessions)
      .set({ agentReleaseId: releaseId })
      .where(eq(sessions.id, SESSION));
    const [release] = await db
      .select({ agentId: agentReleases.agentId })
      .from(agentReleases)
      .where(eq(agentReleases.id, releaseId));
    // A new agent starts with them off.
    expect(await sessionPackagesSwitch(db, SESSION)).toEqual({
      enabled: false,
      agentId: release?.agentId ?? "",
      agentStatus: "active",
    });
    await db
      .update(agents)
      .set({ packagesEnabled: true })
      .where(eq(agents.id, release?.agentId ?? ""));
    expect(await sessionPackagesSwitch(db, SESSION)).toEqual({
      enabled: true,
      agentId: release?.agentId ?? "",
      agentStatus: "active",
    });
    expect(
      await sessionPackagesSwitch(db, "5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d"),
    ).toEqual({ enabled: false, agentId: null, agentStatus: null });
  });

  test("an agent deleted or made inactive with the switch on has it off for its sessions; an active one keeps it", async () => {
    await seed({ token: "pkgs-agent-state" });
    const releaseId = await makeFixtureRelease(db);
    await db
      .update(sessions)
      .set({ agentReleaseId: releaseId })
      .where(eq(sessions.id, SESSION));
    const [release] = await db
      .select({ agentId: agentReleases.agentId })
      .from(agentReleases)
      .where(eq(agentReleases.id, releaseId));
    const deletedAt = new Date("2026-12-01T00:00:00Z");
    const seen: Record<string, { enabled: boolean; status: string | null }> =
      {};
    for (const [name, state] of [
      ["active", { status: "active", deletedAt: null, deletedBy: null }],
      ["paused", { status: "paused", deletedAt: null, deletedBy: null }],
      ["archived", { status: "archived", deletedAt: null, deletedBy: null }],
      ["deleted", { status: "archived", deletedAt, deletedBy: USER }],
    ] as const) {
      await db
        .update(agents)
        .set({ packagesEnabled: true, ...state })
        .where(eq(agents.id, release?.agentId ?? ""));
      const { enabled, agentStatus } = await sessionPackagesSwitch(db, SESSION);
      seen[name] = { enabled, status: agentStatus };
    }
    expect(seen).toEqual({
      active: { enabled: true, status: "active" },
      paused: { enabled: false, status: "paused" },
      archived: { enabled: false, status: "archived" },
      deleted: { enabled: false, status: "archived" },
    });
  });
});
