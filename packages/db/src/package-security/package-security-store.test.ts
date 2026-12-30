import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type Caller,
  createAuditLogService,
  createAuthorizationPolicy,
  InvalidCursorError,
  type PackageHoldReason,
  type PackageSecurityStore,
  type PackageVersion,
  type SessionViewer,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, inArray, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresAuditLogReader } from "../access-control/audit-events.ts";
import { auditTargetNames } from "../conversations/audit-target-names.ts";
import { createPostgresPackageSecurityStore } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  packageAllowances,
  receipts,
  sessionPackageVersions,
} from "../schema.ts";
import {
  type PackagesWorld,
  packagesSession,
  packagesWorld,
} from "../testing/package-sessions.ts";
import { idOf } from "../testing/people.ts";
import { seedSessionCleanup } from "../testing/session-cleanups.ts";
import { allowancesOfPackagesToken } from "./allowances.ts";
import { recordPackageHold } from "./package-holds.ts";
import { recordPackageInstalls } from "./package-installs.ts";

let client: PGlite;
let db: Database;
let store: PackageSecurityStore;
let world: PackagesWorld;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  store = createPostgresPackageSecurityStore(db);
});

afterAll(() => client.close());

beforeEach(async () => {
  world = await packagesWorld(db);
});

type Taker = Awaited<ReturnType<typeof packagesSession>>;

const DAY_MS = 86_400_000;
const npm = (name: string, version: string): PackageVersion => ({
  registry: "npm",
  name,
  version,
});

const reader = () => ({ workspaceId: world.workspaceId, viewer: world.viewer });
const all = () => ({ ...reader(), limit: 50 });

const malware = ({ tokenHash }: Taker, name: string, version = "1.0.7") =>
  recordPackageHold(db, {
    tokenHash,
    registry: "npm",
    package: name,
    version,
    advisoryId: "MAL-2026-000000",
  });

const young = (
  { tokenHash }: Taker,
  name: string,
  publishedAt: Date | null = new Date(Date.now() - DAY_MS),
) =>
  recordPackageHold(db, {
    tokenHash,
    registry: "npm",
    package: name,
    version: "4.0.0",
    publishedAt,
    minReleaseAgeDays: 7,
  });

const take = ({ tokenHash }: Taker, ...names: string[]) =>
  recordPackageInstalls(db, {
    tokenHash,
    packages: names.map((name) => ({
      registry: "npm",
      package: name,
      version: "1.0.0",
      early: null,
    })),
  });

/** What was recorded of the session moves to `ago` before now. */
async function recordedBefore({ sessionId }: Taker, ago: string) {
  const at = sql`now() - ${ago}::interval`;
  await db
    .update(sessionPackageVersions)
    .set({ installedAt: at })
    .where(eq(sessionPackageVersions.sessionId, sessionId));
  await db
    .update(receipts)
    .set({ createdAt: at })
    .where(
      and(
        eq(receipts.operation, "fetch_package"),
        sql`${receipts.targetRef}->>'session_id' = ${sessionId}`,
      ),
    );
}

const names = (page: { items: { name: string }[] }) =>
  page.items.map(({ name }) => name);

const allow = (
  name: string,
  version = "1.0.7",
  until = new Date(Date.now() + 7 * DAY_MS),
  reason: PackageHoldReason = "known_malware",
) =>
  store.allow({
    workspaceId: world.workspaceId,
    version: npm(name, version),
    reason,
    until,
    userId: world.ownerUserId,
    principal: world.owner,
    receiptId: randomUUID(),
  });

const end = (allowanceId: string, workspaceId = world.workspaceId) =>
  store.endAllowance({
    workspaceId,
    allowanceId,
    principal: world.owner,
    receiptId: randomUUID(),
  });

const changes = async () =>
  (
    await db
      .select({
        operation: receipts.operation,
        result: receipts.result,
        actor: receipts.actor,
      })
      .from(receipts)
      .where(
        and(
          eq(receipts.ownerId, world.workspaceId),
          inArray(receipts.operation, [
            "allow_package",
            "end_package_allowance",
          ]),
        ),
      )
      .orderBy(receipts.createdAt)
  ).map(({ operation, result, actor }) => ({
    operation,
    package: (result as { package: string }).package,
    by: (actor as { actor_user_id?: string } | null)?.actor_user_id,
  }));

describe("the versions refused", () => {
  test("a malicious one is there whoever's session asked, with its name, version and time and no more", async () => {
    const hidden = await packagesSession(db, world, { seen: false });
    await malware(hidden, "foo-utils");
    const { items } = await store.blocks(all());
    expect(items).toEqual([
      {
        ...npm("foo-utils", "1.0.7"),
        reason: "known_malware",
        advisoryId: "MAL-2026-000000",
        availableAt: null,
        blockedAt: expect.any(Date),
        allowance: null,
      },
    ]);
    const detail = await store.block({
      ...reader(),
      ...npm("foo-utils", "1.0.7"),
      reason: "known_malware",
    });
    expect(detail).toEqual({
      ...(items[0] as (typeof items)[number]),
      sessions: [],
      sessionCount: 0,
      hiddenSessionCount: 1,
    });
    expect(JSON.stringify([items, detail])).not.toContain(hidden.sessionId);
  });

  test("one that is too new is there by the sessions the reader sees, at their time", async () => {
    const seen = await packagesSession(db, world, { seen: true });
    const hidden = await packagesSession(db, world, { seen: false });
    await young(seen, "new-lib");
    await young(hidden, "new-lib");
    await young(hidden, "their-lib");
    await recordedBefore(seen, "2 hours");
    const { items } = await store.blocks(all());
    expect(names({ items })).toEqual(["new-lib"]);
    expect(Date.now() - (items[0]?.blockedAt.getTime() ?? 0)).toBeGreaterThan(
      DAY_MS / 24,
    );
    const one = (name: string) =>
      store.block({
        ...reader(),
        ...npm(name, "4.0.0"),
        reason: "release_too_new",
      });
    expect(await one("new-lib")).toMatchObject({
      sessions: [{ sessionId: seen.sessionId, agentId: world.agentId }],
      sessionCount: 1,
      hiddenSessionCount: 1,
    });
    expect(await one("their-lib")).toBeNull();
  });

  test("one that is old enough by now is gone, and the filters tell the rest apart", async () => {
    const seen = await packagesSession(db, world, { seen: true });
    await young(seen, "old-by-now", new Date(Date.now() - 8 * DAY_MS));
    await young(seen, "new-lib");
    await malware(seen, "foo-utils");
    await malware(seen, "bar-helper");
    await allow("bar-helper");
    const by = async (filter?: PackageHoldReason | "allowed") =>
      names(await store.blocks({ ...all(), filter })).sort();
    expect(await by()).toEqual(["bar-helper", "foo-utils", "new-lib"]);
    expect(await by("known_malware")).toEqual(["bar-helper", "foo-utils"]);
    expect(await by("release_too_new")).toEqual(["new-lib"]);
    expect(await by("allowed")).toEqual(["bar-helper"]);
  });

  test("one of unknown age is there by the seen sessions until it has surely waited, and while it is let in", async () => {
    const seen = await packagesSession(db, world, { seen: true });
    const hidden = await packagesSession(db, world, { seen: false });
    await young(seen, "undated", null);
    await young(hidden, "their-undated", null);
    const list = async () => (await store.blocks(all())).items;
    expect(await list()).toMatchObject([
      { name: "undated", reason: "release_too_new", availableAt: null },
    ]);
    await recordedBefore(seen, "6 days 23 hours");
    expect(await list()).toHaveLength(1);
    // Let in on its last day, it stays to be taken back.
    const week = new Date(Date.now() + 7 * DAY_MS);
    const allowance = await allow("undated", "4.0.0", week, "release_too_new");
    await recordedBefore(seen, "13 days 22 hours");
    expect(await list()).toMatchObject([{ allowance: { id: allowance.id } }]);
    await end(allowance.id);
    expect(await list()).toEqual([]);
  });

  test("another workspace's are not told", async () => {
    await malware(await packagesSession(db, world, { seen: true }), "foo");
    const other = await packagesWorld(db);
    expect(
      (
        await store.blocks({
          workspaceId: other.workspaceId,
          viewer: other.viewer,
          limit: 50,
        })
      ).items,
    ).toEqual([]);
  });

  test("the pages hold each version once, and a cursor is good for its own list", async () => {
    const seen = await packagesSession(db, world, { seen: true });
    const hidden = await packagesSession(db, world, { seen: false });
    for (const name of ["a", "b", "c"]) await malware(seen, name);
    await young(hidden, "not-told");
    // One moment for all, so the names alone put them in order.
    await recordedBefore(seen, "1 hour");
    const first = await store.blocks({ ...all(), limit: 2 });
    const second = await store.blocks({
      ...all(),
      limit: 2,
      cursor: first.nextCursor ?? undefined,
    });
    expect([...names(first), ...names(second)]).toEqual(["c", "b", "a"]);
    expect(second.nextCursor).toBeNull();
    for (const query of [
      () => store.installs({ ...all(), cursor: first.nextCursor ?? "" }),
      () =>
        store.blocks({
          ...all(),
          filter: "allowed",
          cursor: first.nextCursor ?? "",
        }),
    ]) {
      expect(query()).rejects.toBeInstanceOf(InvalidCursorError);
    }
  });
});

describe("the versions taken", () => {
  test("in one workspace are not there for the other of a reader of both", async () => {
    await take(await packagesSession(db, world, { seen: true }), "foo");
    const other = await packagesWorld(db);
    const read = { workspaceId: other.workspaceId, viewer: world.viewer };
    expect((await store.installs(all())).items).toHaveLength(1);
    expect((await store.installs({ ...read, limit: 50 })).items).toEqual([]);
    expect(await store.install({ ...read, ...npm("foo", "1.0.0") })).toBeNull();
  });

  test("only what a seen session took is there, by its time and its count; the detail counts the rest", async () => {
    const early = await packagesSession(db, world, { seen: true, title: "a" });
    const late = await packagesSession(db, world, { seen: true, title: "b" });
    const hidden = await packagesSession(db, world, { seen: false });
    await take(early, "left-pad", "ms");
    await take(late, "ms");
    await take(hidden, "left-pad", "ms", "their-own");
    await recordedBefore(early, "3 hours");
    await recordedBefore(late, "2 hours");
    const page = await store.installs(all());
    expect(
      page.items.map(({ name, sessionCount }) => [name, sessionCount]),
    ).toEqual([
      ["ms", 2],
      ["left-pad", 1],
    ]);
    // The hidden session took it last, which the time must not tell.
    expect(
      Date.now() - (page.items[1]?.installedAt.getTime() ?? 0),
    ).toBeGreaterThan(2.9 * 3_600_000);
    const detail = await store.install({ ...reader(), ...npm("ms", "1.0.0") });
    expect(detail).toMatchObject({
      sessions: [
        { sessionId: late.sessionId, title: "b", agentId: world.agentId },
        { sessionId: early.sessionId, title: "a", agentId: world.agentId },
      ],
      sessionCount: 2,
      hiddenSessionCount: 1,
    });
    expect(
      await store.install({ ...reader(), ...npm("their-own", "1.0.0") }),
    ).toBeNull();
    expect(names(await store.installs({ ...all(), name: "their" }))).toEqual(
      [],
    );
    expect(names(await store.installs({ ...all(), name: "PAD" }))).toEqual([
      "left-pad",
    ]);
  });

  test("a deleted session's are gone, and it is not counted among those not seen", async () => {
    const seen = await packagesSession(db, world, { seen: true });
    const deleted = await packagesSession(db, world, { seen: true });
    await take(seen, "ms");
    await take(deleted, "ms", "gone");
    await seedSessionCleanup(db, {
      sessionId: deleted.sessionId,
      workspaceId: world.workspaceId,
      state: "deleted",
    });
    expect(names(await store.installs(all()))).toEqual(["ms"]);
    expect(
      await store.install({ ...reader(), ...npm("ms", "1.0.0") }),
    ).toMatchObject({ sessionCount: 1, hiddenSessionCount: 0 });
  });

  test("a next page is told of only when a seen version is on it", async () => {
    const seen = await packagesSession(db, world, { seen: true });
    await take(seen, "a", "b");
    await take(
      await packagesSession(db, world, { seen: false }),
      "c",
      "d",
      "e",
    );
    const page = await store.installs({ ...all(), limit: 2 });
    expect(names(page).sort()).toEqual(["a", "b"]);
    expect(page.nextCursor).toBeNull();
  });
});

describe("a refused version let in", () => {
  const asked = ({ tokenHash }: Taker) =>
    allowancesOfPackagesToken(db, tokenHash);

  test("it is let in for its workspace alone until it runs out or is taken back", async () => {
    const taker = await packagesSession(db, world, { seen: false });
    await malware(taker, "bar-helper");
    expect(await asked(taker)).toEqual([]);
    const made = await allow("bar-helper");
    const letIn = [
      {
        registry: "npm",
        package: "bar-helper",
        version: "1.0.7",
        reason: "known_malware" as const,
      },
    ];
    expect(await asked(taker)).toEqual(letIn);
    const elsewhere = await packagesSession(db, await packagesWorld(db), {
      seen: true,
    });
    expect(await asked(elsewhere)).toEqual([]);

    expect((await store.blocks(all())).items[0]?.allowance).toEqual({
      id: made.id,
      allowedByUserId: world.ownerUserId,
      allowedAt: expect.any(Date),
      until: expect.any(Date),
    });
    await db
      .update(packageAllowances)
      .set({ until: sql`now() - interval '1 second'` })
      .where(eq(packageAllowances.id, made.id));
    expect(await asked(taker)).toEqual([]);
    expect((await store.blocks(all())).items[0]?.allowance).toBeNull();

    const again = await allow("bar-helper");
    expect(await asked(taker)).toEqual(letIn);
    expect(await end(again.id)).toBe(true);
    expect(await asked(taker)).toEqual([]);
    expect(await end(again.id)).toBe(false);
    expect(await changes()).toEqual([
      {
        operation: "allow_package",
        package: "bar-helper",
        by: world.ownerUserId,
      },
      {
        operation: "allow_package",
        package: "bar-helper",
        by: world.ownerUserId,
      },
      {
        operation: "end_package_allowance",
        package: "bar-helper",
        by: world.ownerUserId,
      },
    ]);
  });

  test("allowing it twice is one allowance, and taking back either of two ends both", async () => {
    const taker = await packagesSession(db, world, { seen: true });
    const first = await allow("bar-helper");
    expect(await allow("bar-helper")).toEqual(first);
    expect(await changes()).toHaveLength(1);
    // As two owners who allowed it in the same moment leave it.
    await db.insert(packageAllowances).values({
      ...first,
      id: randomUUID(),
      workspaceId: world.workspaceId,
      ...npm("bar-helper", "1.0.7"),
      reason: "known_malware",
    });
    expect(await end(first.id)).toBe(true);
    expect(await asked(taker)).toEqual([]);
  });

  test("another workspace's owner takes nothing back", async () => {
    const taker = await packagesSession(db, world, { seen: true });
    const made = await allow("bar-helper");
    expect(await end(made.id, randomUUID())).toBe(false);
    expect(await asked(taker)).toHaveLength(1);
  });

  test("a token that ended is told nothing", async () => {
    const taker = await packagesSession(db, world, { seen: true });
    await allow("bar-helper");
    await db
      .update(schema.workerCredentials)
      .set({ revokedAt: new Date() })
      .where(eq(schema.workerCredentials.attemptId, taker.attemptId));
    expect(await asked(taker)).toEqual([]);
  });
});

test("the audit log says which package was refused to who sees its session, in an export too", async () => {
  const refused = (name: string) => ({
    registry: "npm",
    name,
    version: "1.0.7",
    reason: "known_malware",
  });
  const shared = await packagesSession(db, world, { seen: true });
  const own = await packagesSession(db, world, { seen: false });
  await malware(shared, "foo-utils");
  await malware(own, "bar-helper");
  const viewers = new Map([
    [world.owner, world.viewer],
    [world.starter, { ...world.viewer, userId: idOf(world.starter) }],
  ]);
  const log = createAuditLogService({
    authorization: createAuthorizationPolicy({
      identity: {
        reread: async (s) => ({ status: "ok", principal: s.principal }),
      },
    }),
    reader: createPostgresAuditLogReader(db),
    targetNames: (caller, targets) =>
      auditTargetNames(
        db,
        world.workspaceId,
        viewers.get(caller) as SessionViewer,
        targets,
      ),
  });
  const packages = async (caller: Caller) => {
    const filter = { action: "fetch_package" } as const;
    const listed = await log.list(caller, { ...filter, limit: 50 });
    const exported = await (await log.startExport(caller, filter)).page(
      undefined,
      50,
    );
    expect(exported.items).toEqual(listed.items);
    expect(listed.items).toHaveLength(2);
    return new Map(
      listed.items.map((item) => [item.target.id, item.package ?? null]),
    );
  };
  expect(await packages(world.owner)).toEqual(
    new Map([
      [shared.sessionId, refused("foo-utils")],
      [own.sessionId, null],
    ]),
  );
  expect((await packages(world.starter)).get(own.sessionId)).toEqual(
    refused("bar-helper"),
  );
});
