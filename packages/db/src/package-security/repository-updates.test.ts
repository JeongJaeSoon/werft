import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type {
  DependabotPackage,
  PackageFindingsStore,
  PackageSecurityStore,
  UpdateUnderWay,
  VulnerablePackage,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import type { PgUpdateSetSource } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresPackageFindingsStore,
  createPostgresPackageSecurityStore,
} from "../index.ts";
import type { Database } from "../queries.ts";
import { createPostgresRoutineStore } from "../routines/routine-store.ts";
import * as schema from "../schema.ts";
import {
  agentGitHubSettings,
  agents,
  catalogRepositories,
  packageAlerts,
  packageUpdateSessions,
  receipts,
  repositoryDependabotAlerts,
  repositoryLockfiles,
  repositoryVulnerablePackages,
  sessionOutcomes,
  sessionPackageNotices,
  sessionPackageVersions,
  sessionShares,
  sessionShareTargets,
  sessions,
  slackApps,
  slackInstallations,
  slackMemberNotices,
} from "../schema.ts";
import { deletedBy } from "../soft-delete.ts";
import {
  registerSlackInstallation,
  verifySlackInstallation,
} from "../surface/slack-installations.ts";
import {
  type PackagesWorld,
  packagesRepository,
  packagesSession,
  packagesWorld,
} from "../testing/package-sessions.ts";
import { idOf, person } from "../testing/people.ts";
import { routineInput } from "../testing/routines.ts";
import { seedSessionCleanup } from "../testing/session-cleanups.ts";
import { recordPackageInstalls } from "./package-installs.ts";

let client: PGlite;
let db: Database;
let store: PackageSecurityStore;
let findings: PackageFindingsStore;
let world: PackagesWorld;
let repositoryId: string;

const LIST = createHash("sha256").update("one").digest("hex");
const COMMIT = createHash("sha1").update("one").digest("hex");

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  store = createPostgresPackageSecurityStore(db);
  findings = createPostgresPackageFindingsStore(db);
});

afterAll(() => client.close());

beforeEach(async () => {
  world = await packagesWorld(db);
  repositoryId = await packagesRepository(db, `app-${randomUUID()}`);
  // Only this test's repositories are due anything.
  await db.delete(repositoryLockfiles);
  await db.delete(repositoryDependabotAlerts);
  await db.delete(agentGitHubSettings);
  await db.delete(packageUpdateSessions);
  await db.delete(sessionPackageVersions);
});

type Taker = Awaited<ReturnType<typeof packagesSession>>;

const session = (
  seen: boolean,
  repository: string | undefined = repositoryId,
) =>
  packagesSession(db, world, {
    seen,
    ...(repository !== undefined && { repositoryId: repository }),
  });

const take = ({ tokenHash }: Taker, ...names: string[]) =>
  recordPackageInstalls(db, {
    tokenHash,
    packages: names.map((name) => ({
      registry: "npm",
      package: name,
      version: "2.3.0",
      early: null,
    })),
  });

const vulnerable = (
  name: string,
  severity: "critical" | "high" = "high",
): VulnerablePackage => ({
  registry: "npm",
  name,
  version: "2.3.0",
  severity,
  fixed: "2.3.2",
  advisories: [{ id: "GHSA-xxxx-xxxx-xxxx", summary: "Example" }],
});

const key = (repository = repositoryId) => ({
  workspaceId: world.workspaceId,
  repositoryId: repository,
});

/** The lockfiles as read: `names` are held, and all of them vulnerable. */
async function lockfiles(
  names: string[],
  repository = repositoryId,
  whole = true,
) {
  await findings.trackRepositories();
  await findings.saveLockfiles(key(repository), {
    commitSha: COMMIT,
    versions: names.map((name) => ["npm", name, "2.3.0"]),
    whole,
  });
  await findings.saveVulnerable(
    { ...key(repository), commitSha: COMMIT },
    LIST,
    names.map((name) => vulnerable(name)),
  );
}

const reader = () => ({ workspaceId: world.workspaceId, viewer: world.viewer });
const updates = async () => (await store.updates(reader())).repositories;
const setStatus = ({ sessionId }: Taker, status: "running" | "idle") =>
  db.update(sessions).set({ status }).where(eq(sessions.id, sessionId));

async function pullRequest(
  { sessionId }: Taker,
  number: number,
  state: "open" | "merged" = "open",
  repository = repositoryId,
) {
  await db.insert(sessionOutcomes).values({
    id: randomUUID(),
    ownerId: world.workspaceId,
    sessionId,
    type: "github_pull_request",
    url: `https://github.com/acme/app/pull/${number}`,
    repositoryId: repository,
    externalId: String(number),
    state,
    stateChangedAt: new Date(),
    ...(state === "merged" && { mergedAt: new Date() }),
  });
}

/** Turns the repository on for the world's agent. */
async function agentUses(repository = repositoryId, of = world) {
  await db
    .update(agents)
    .set({ githubEnabled: true })
    .where(eq(agents.id, of.agentId));
  await db.insert(agentGitHubSettings).values({
    agentId: of.agentId,
    workspaceId: of.workspaceId,
    repositories: [repository],
    features: {} as never,
    actionsAllow: [],
  });
}

describe("the repositories with updates", () => {
  test("hold what a seen session took and the lockfiles still hold", async () => {
    const taker = await session(true);
    await take(taker, "still-held", "gone-since");
    await lockfiles(["still-held", "never-taken"]);
    expect(await updates()).toEqual([
      {
        repositoryId,
        name: `acme/${repositoryId}`,
        packages: [vulnerable("still-held")],
        alerts: null,
        alertsFrom: null,
        judged: true,
        lockfilesUnread: false,
        lastAgentId: world.agentId,
        underWay: false,
        session: null,
        automatic: null,
      },
    ]);
  });

  test("say whether the lockfiles were read whole and judged", async () => {
    await take(await session(true), "lib");
    const judged = async () => (await updates()).map((row) => row.judged);
    await findings.trackRepositories();
    await findings.saveLockfiles(key(), {
      commitSha: COMMIT,
      versions: [],
      whole: true,
    });
    expect(await judged()).toEqual([false]);
    // Read, and only not checked yet.
    expect(await updates()).toMatchObject([{ lockfilesUnread: false }]);
    await lockfiles([]);
    expect(await judged()).toEqual([true]);
    await lockfiles(["lib"], repositoryId, false);
    expect(await updates()).toMatchObject([
      { packages: [vulnerable("lib")], judged: false, lockfilesUnread: true },
    ]);
  });

  test("say so of one there for its Dependabot alerts alone, and of one whose lockfiles were tried and never read", async () => {
    await agentUses();
    await store.askDependabotReads(reader());
    await findings.claimDependabotReads(10);
    await findings.saveDependabotAlerts(key(), "read", []);
    const now = async () =>
      (await updates()).map((row) => [row.judged, row.lockfilesUnread]);
    // Its lockfiles are not Werft's to read: Dependabot alone says.
    expect(await now()).toEqual([[true, false]]);
    await take(await session(false), "their-lib");
    await findings.trackRepositories();
    // Due a read, and not tried yet.
    expect(await now()).toEqual([[false, false]]);
    await findings.claimLockfileReads(10);
    expect(await now()).toEqual([[false, true]]);
    await lockfiles([], repositoryId, false);
    expect(await now()).toEqual([[false, true]]);
    // Another workspace's reads of it say nothing of this one's.
    const mine = world;
    world = await packagesWorld(db);
    await take(await session(true), "lib");
    await lockfiles([], repositoryId, false);
    world = mine;
    await lockfiles([]);
    expect(await now()).toEqual([[true, false]]);
  });

  test("hold as many as there are, each workspace its own", async () => {
    const names = Array.from({ length: 9_500 }, (_, at) => `lib-${at}`);
    await take(await session(true), "lib-0", "lib-9499");
    const mine = world;
    world = await packagesWorld(db);
    await take(await session(true), "lib-0");
    await lockfiles(["lib-0"]);
    const theirs = world.workspaceId;
    world = mine;
    await lockfiles(names);
    expect(
      (await updates())[0]?.packages.map(({ name }) => name).sort(),
    ).toEqual(["lib-0", "lib-9499"]);
    const kept = await db
      .select({ workspaceId: repositoryVulnerablePackages.workspaceId })
      .from(repositoryVulnerablePackages)
      .where(eq(repositoryVulnerablePackages.repositoryId, repositoryId));
    expect(kept).toHaveLength(names.length + 1);
    await findings.forgetChecked({
      workspaceId: theirs,
      repositoryId,
      commitSha: COMMIT,
    });
    expect(await updates()).toMatchObject([{ judged: true }]);
    const { sessionId } = await session(true);
    await findings.addNotices(
      sessionId,
      names.map((name) => vulnerable(name)),
    );
    expect(
      await db.$count(
        sessionPackageNotices,
        eq(sessionPackageNotices.sessionId, sessionId),
      ),
    ).toBe(names.length);
  });

  test("say nothing of what only a session not seen took", async () => {
    const hidden = await session(false);
    await take(hidden, "their-lib");
    await lockfiles(["their-lib", "ours"]);
    for (const query of [reader(), { ...reader(), repositoryId }]) {
      expect(await store.updates(query)).toMatchObject({
        repositories: [],
        hiddenSessionCount: 1,
      });
    }

    // The row a seen session brings has none of it either, but that an update
    // is under way while the hidden one works at it.
    const seen = await session(true);
    await take(seen, "ours");
    await store.startedUpdate(hidden.sessionId, repositoryId);
    await pullRequest(hidden, 7);
    const rows = await updates();
    expect(rows).toMatchObject([
      { packages: [vulnerable("ours")], underWay: true, session: null },
    ]);
    await setStatus(hidden, "idle");
    expect(await updates()).toMatchObject([{ underWay: false, session: null }]);
    expect(JSON.stringify(rows)).not.toContain("their-lib");
    expect(JSON.stringify(rows)).not.toContain("/pull/7");
  });

  test("[보안] tell a routine's name only to those inside its agent", async () => {
    const taker = await session(true);
    await take(taker, "lib");
    await lockfiles(["lib"]);
    await store.startedUpdate(taker.sessionId, repositoryId);
    await db
      .update(sessions)
      .set({ requesterKind: "routine" })
      .where(eq(sessions.id, taker.sessionId));
    // Outside its agent, and shown the session by name.
    const outside = await person(db, world.workspaceId, "member");
    await db.insert(sessionShares).values({
      sessionId: taker.sessionId,
      ownerId: world.workspaceId,
      workspaceId: world.workspaceId,
      scope: "people",
    });
    await db.insert(sessionShareTargets).values(
      [idOf(outside), world.ownerUserId].map((userId) => ({
        id: randomUUID(),
        workspaceId: world.workspaceId,
        sessionId: taker.sessionId,
        userId,
      })),
    );
    const titleFor = async (userId: string) =>
      (
        await store.updates({
          ...reader(),
          viewer: { ...world.viewer, userId },
        })
      ).repositories.map((row) => row.session?.title);
    expect(await titleFor(world.ownerUserId)).toEqual(["session"]);
    expect(await titleFor(idOf(outside))).toEqual([null]);
  });

  test("hold and count nothing that only another repository's sessions took", async () => {
    const other = await packagesRepository(db, `other-${randomUUID()}`);
    await take(await session(true), "ours");
    await take(await session(true, other), "theirs");
    await take(await session(false, other), "theirs");
    await lockfiles(["ours", "theirs"]);
    expect(await store.updates(reader())).toMatchObject({
      repositories: [{ repositoryId, packages: [vulnerable("ours")] }],
      hiddenSessionCount: 0,
    });
  });

  test("are of the reader's workspace, and not there before the lockfiles were read", async () => {
    await take(await session(true), "lib");
    await findings.trackRepositories();
    expect(await updates()).toEqual([]);
    await lockfiles(["lib"]);
    expect(await updates()).toHaveLength(1);
    const other = await packagesWorld(db);
    expect(
      await store.updates({
        workspaceId: other.workspaceId,
        viewer: other.viewer,
      }),
    ).toMatchObject({ repositories: [], hiddenSessionCount: 0 });
  });

  test("count each session not seen once, of those that took a version still to be updated", async () => {
    const count = async () =>
      (await store.updates(reader())).hiddenSessionCount;
    await take(await session(true), "lib", "zlib");
    const [one, two, other] = [
      await session(false),
      await session(false),
      await session(false),
    ];
    await take(one, "lib", "zlib");
    await take(two, "zlib");
    await take(other, "harmless");
    const theirs = await packagesSession(db, await packagesWorld(db), {
      seen: true,
      repositoryId,
    });
    await take(theirs, "lib");
    await lockfiles(["lib", "zlib"]);
    expect(await count()).toBe(2);
    await seedSessionCleanup(db, {
      sessionId: two.sessionId,
      workspaceId: world.workspaceId,
      state: "deleted",
    });
    expect(await count()).toBe(1);
    await lockfiles([]);
    expect(await count()).toBe(0);
  });

  test("know a package by any spelling its registry takes for one", async () => {
    const { tokenHash } = await session(true);
    const pypi = (name: string) => ({
      registry: "pypi" as const,
      package: name,
      version: "1.0",
      early: null,
    });
    await recordPackageInstalls(db, {
      tokenHash,
      packages: [pypi("typing-extensions")],
    });
    await lockfiles([]);
    const held = {
      ...vulnerable("Typing_Extensions"),
      registry: "pypi",
      version: "1.0",
    } as const;
    await findings.saveVulnerable({ ...key(), commitSha: COMMIT }, LIST, [
      held,
    ]);
    expect((await updates())[0]?.packages).toEqual([held]);
  });

  test("show the session with the open pull request, or else the latest", async () => {
    const [taker, first, second] = [
      await session(true),
      await session(true),
      await session(true),
    ];
    await take(taker, "lib");
    await lockfiles(["lib"]);
    for (const { sessionId } of [first, second]) {
      await store.startedUpdate(sessionId, repositoryId);
    }
    await db
      .update(packageUpdateSessions)
      .set({ startedAt: sql`now() - interval '1 hour'` })
      .where(eq(packageUpdateSessions.sessionId, first.sessionId));
    const shown = async () => (await updates())[0]?.session;
    // The older one is at work and the latest is not.
    await setStatus(second, "idle");
    expect(await shown()).toMatchObject({ sessionId: first.sessionId });
    await setStatus(first, "idle");
    expect(await shown()).toMatchObject({
      sessionId: second.sessionId,
      pullRequest: null,
    });
    await pullRequest(second, 8, "merged");
    expect((await shown())?.pullRequest).toBeNull();
    await pullRequest(first, 7);
    expect(await shown()).toMatchObject({
      sessionId: first.sessionId,
      agentId: world.agentId,
      pullRequest: { number: 7, url: "https://github.com/acme/app/pull/7" },
    });
  });

  test("say nothing of an update session not seen, nor of its pull request", async () => {
    const taker = await session(true);
    await take(taker, "lib");
    await lockfiles(["lib"]);
    const hidden = await session(false);
    await store.startedUpdate(hidden.sessionId, repositoryId);
    await pullRequest(hidden, 9);
    expect((await updates())[0]?.session).toBeNull();
  });

  test("are under way while any session makes them, or its pull request is open", async () => {
    const underWay = (workspaceId = world.workspaceId) =>
      store.updateUnderWay(workspaceId, repositoryId);
    const hidden = await session(false);
    const { sessionId } = hidden;
    expect(await underWay()).toBeNull();
    await store.startedUpdate(sessionId, repositoryId);
    expect(await underWay()).toEqual({
      by: "session",
      sessionId,
      pullRequest: null,
    });
    expect(await underWay(randomUUID())).toBeNull();
    await setStatus(hidden, "idle");
    expect(await underWay()).toBeNull();
    await pullRequest(hidden, 12);
    expect(await underWay()).toEqual({
      by: "pull_request",
      sessionId,
      pullRequest: { number: 12, url: "https://github.com/acme/app/pull/12" },
    });
    expect(await underWay(randomUUID())).toBeNull();
  });

  test("kept a routine's run from opening: each reader is told so, and of the pull request where they see its session", async () => {
    const routines = createPostgresRoutineStore(db);
    const installationId = randomUUID();
    await db.insert(slackInstallations).values({
      id: installationId,
      workspaceId: world.workspaceId,
      appId: `A${installationId.slice(0, 8).toUpperCase()}`,
      teamId: "T0UPDATES",
    });
    const routine = await routines.create(
      routineInput(
        { ...world, installationId, sessionId: "" },
        { updatesRepositoryId: repositoryId },
      ),
    );
    const pullRequestAt = (number: number) => ({
      number,
      url: `https://github.com/acme/app/pull/${number}`,
    });
    const skippedFor = async (underWay?: UpdateUnderWay) => {
      await client.query(
        "UPDATE routines SET next_run_at = now() - interval '1 second' WHERE id = $1",
        [routine.id],
      );
      const claim = await routines.claim(
        ({ routine: { nextRunAt } }) => ({
          start: null,
          skipped: { at: nextRunAt ?? 0, reason: "unchanged", count: 1 },
          nextRunAt: Date.now() + 86_400_000,
          underWay,
        }),
        { routineId: routine.id },
      );
      return claim?.run?.id as string;
    };
    const seen = (await session(true)).sessionId;
    const hidden = (await session(false)).sessionId;
    const gone = (await session(true)).sessionId;
    await seedSessionCleanup(db, {
      sessionId: gone,
      workspaceId: world.workspaceId,
      state: "deleted",
    });
    const by = "pull_request" as const;
    const runs = {
      nothing: await skippedFor(),
      seen: await skippedFor({
        by,
        sessionId: seen,
        pullRequest: pullRequestAt(1),
      }),
      hidden: await skippedFor({
        by,
        sessionId: hidden,
        pullRequest: pullRequestAt(2),
      }),
      gone: await skippedFor({
        by,
        sessionId: gone,
        pullRequest: pullRequestAt(3),
      }),
      dependabot: await skippedFor({
        by,
        sessionId: null,
        pullRequest: pullRequestAt(4),
      }),
    };
    const page = await routines.runPage(routine.id, {
      viewer: world.viewer,
      size: 10,
    });
    const told = (id: string) =>
      page.runs.find((run) => run.id === id)?.underWay;
    expect({
      nothing: told(runs.nothing),
      seen: told(runs.seen),
      hidden: told(runs.hidden),
      gone: told(runs.gone),
      dependabot: told(runs.dependabot),
    }).toEqual({
      nothing: null,
      seen: { by, ofSession: true, pullRequest: pullRequestAt(1) },
      hidden: { by, ofSession: true, pullRequest: null },
      gone: { by, ofSession: true, pullRequest: null },
      // For the service to judge by the routine's channel.
      dependabot: { by, ofSession: false, pullRequest: pullRequestAt(4) },
    });
  });

  test("are held by one start at a time, until it lets go or two minutes are over", async () => {
    const another = await packagesRepository(db, `app-${randomUUID()}`);
    await take(await session(true), "lib");
    await take(await session(true, another), "lib");
    await findings.trackRepositories();
    const claim = (workspaceId = world.workspaceId) =>
      store.claimUpdate(workspaceId, repositoryId);
    expect(await claim(randomUUID())).toBe(false);
    const at = await Promise.all([claim(), claim(), claim()]);
    expect(at.filter(Boolean)).toHaveLength(1);
    expect(await store.claimUpdate(world.workspaceId, another)).toBe(true);
    await store.releaseUpdate(randomUUID(), repositoryId);
    await store.releaseUpdate(world.workspaceId, another);
    expect(await claim()).toBe(false);
    await store.releaseUpdate(world.workspaceId, repositoryId);
    expect(await claim()).toBe(true);
    await db
      .update(repositoryLockfiles)
      .set({ updateClaimedAt: sql`now() - interval '121 seconds'` });
    expect(await claim()).toBe(true);
    expect(await claim()).toBe(false);
  });
});

describe("what is due a look", () => {
  test("a repository a session took packages in, once and then hourly, or once its update merged", async () => {
    await take(await session(true), "lib");
    const claim = () => findings.claimLockfileReads(10);
    expect(await claim()).toEqual([]);
    await findings.trackRepositories();
    expect(await claim()).toEqual([{ ...key(), commitSha: null }]);
    expect(await claim()).toEqual([]);
    await findings.saveLockfiles(key(), {
      commitSha: COMMIT,
      versions: [],
      whole: true,
    });
    const triedBefore = (ago: string) =>
      db.update(repositoryLockfiles).set({
        triedAt: sql`now() - ${ago}::interval`,
        readAt: sql`now() - ${ago}::interval`,
      });
    await triedBefore("5 minutes");
    expect(await claim()).toEqual([]);
    const updating = await session(true);
    await store.startedUpdate(updating.sessionId, repositoryId);
    await pullRequest(updating, 9, "merged");
    expect(await claim()).toEqual([{ ...key(), commitSha: COMMIT }]);
    await db.delete(sessionOutcomes);
    await triedBefore("61 minutes");
    expect(await claim()).toHaveLength(1);
  });

  test("a repository the list in use has not judged", async () => {
    await take(await session(true), "lib");
    await lockfiles(["lib"]);
    const unchecked = (sha256: string) =>
      findings.uncheckedRepositories(sha256, 10, null);
    expect(await unchecked(LIST)).toEqual([]);
    const next = createHash("sha256").update("two").digest("hex");
    expect(await unchecked(next)).toEqual([
      { ...key(), commitSha: COMMIT, versions: [["npm", "lib", "2.3.0"]] },
    ]);
    // The same list judges anew what was read again, and what it failed at.
    await findings.saveLockfiles(key(), {
      commitSha: COMMIT,
      versions: [["npm", "lib", "2.3.0"]],
      whole: true,
    });
    expect(await unchecked(LIST)).toHaveLength(1);
    const judged = { ...key(), commitSha: COMMIT };
    await findings.saveVulnerable(judged, LIST, [vulnerable("lib")]);
    expect(await unchecked(LIST)).toEqual([]);
    await findings.forgetChecked(judged);
    expect(await unchecked(LIST)).toHaveLength(1);
    expect(await updates()).toMatchObject([{ judged: false }]);
    await findings.saveVulnerable(judged, LIST, [vulnerable("lib")]);
    // Judged from lockfiles that were read again meanwhile: not kept.
    await findings.saveVulnerable(
      {
        ...key(),
        commitSha: createHash("sha1").update("old").digest("hex"),
      },
      next,
      [],
    );
    expect(await unchecked(next)).toHaveLength(1);
    expect((await updates())[0]?.packages).toHaveLength(1);
  });

  test("the unjudged ones after another, each once", async () => {
    const more = [
      await packagesRepository(db, `b-${randomUUID()}`),
      await packagesRepository(db, `c-${randomUUID()}`),
    ];
    for (const one of [repositoryId, ...more]) {
      await take(await session(true, one), "lib");
      await findings.trackRepositories();
      await findings.saveLockfiles(key(one), {
        commitSha: COMMIT,
        versions: [],
        whole: true,
      });
    }
    const seen: string[] = [];
    let after: Parameters<PackageFindingsStore["uncheckedRepositories"]>[2] =
      null;
    for (;;) {
      const [one] = await findings.uncheckedRepositories(LIST, 1, after);
      if (one === undefined) break;
      seen.push(one.repositoryId);
      after = one;
    }
    expect(seen).toEqual([repositoryId, ...more]);
  });

  test("the checks of an open pull request, every other minute", async () => {
    const updating = await session(true);
    await store.startedUpdate(updating.sessionId, repositoryId);
    expect(await findings.claimChecksReads(10)).toEqual([]);
    await pullRequest(updating, 11);
    expect(await findings.claimChecksReads(10)).toEqual([
      { ...key(), sessionId: updating.sessionId, pullRequest: 11 },
    ]);
    expect(await findings.claimChecksReads(10)).toEqual([]);
    await findings.saveChecks(updating.sessionId, "failing");
    await take(updating, "lib");
    await lockfiles(["lib"]);
    expect((await updates())[0]?.session?.checks).toBe("failing");
  });
});

describe("the Dependabot alerts of repositories", () => {
  const found = (name: string): DependabotPackage => ({
    ...vulnerable(name),
    exact: true,
    pullRequest: null,
  });
  const claim = () => findings.claimDependabotReads(10);
  const triedBefore = (ago: string) =>
    db.update(repositoryDependabotAlerts).set({
      triedAt: sql`now() - ${ago}::interval`,
      answeredAt: sql`now() - ${ago}::interval`,
    });

  const kept = async () =>
    (await db.select().from(repositoryDependabotAlerts)).map(
      (row) => row.repositoryId,
    );

  test("are read of what agents use, and of nothing else unless someone it is shown to asks", async () => {
    const [seen, unseen, untaken, unused] = await Promise.all(
      ["seen", "unseen", "untaken", "unused"].map((name) =>
        packagesRepository(db, `${name}-${randomUUID()}`),
      ),
    );
    await agentUses();
    await take(await session(true, seen), "lib");
    await take(await session(false, unseen), "lib");
    await session(true, untaken);
    const elsewhere = await packagesRepository(db, `else-${randomUUID()}`);
    const other = await packagesWorld(db);
    await take(
      await packagesSession(db, other, { seen: true, repositoryId: elsewhere }),
      "lib",
    );
    await findings.trackRepositories();
    expect(await claim()).toEqual([key()]);
    expect(await claim()).toEqual([]);

    // One who started a session in another workspace has it read there alone.
    await store.askDependabotReads({
      ...reader(),
      viewer: { ...world.viewer, userId: idOf(other.starter) },
    });
    expect(await claim()).toEqual([]);
    await store.askDependabotReads(reader());
    expect(await claim()).toEqual([key(seen)]);
    await findings.saveDependabotAlerts(key(seen), "failed");
    // Nor is it read again on its own, whatever became of the read.
    const updating = await session(true, seen);
    await store.startedUpdate(updating.sessionId, key(seen).repositoryId);
    await pullRequest(updating, 9, "merged", seen);
    await triedBefore("59 minutes");
    expect(await claim()).toEqual([]);
    const now = await kept();
    expect(now).toHaveLength(2);
    expect(now).toContain(repositoryId);
    expect(now).toContain(key(seen).repositoryId);
    expect(now).not.toContain(key(unused).repositoryId);
  });

  test("are let go of an hour after the last read of a repository no agent uses, and at once of one gone from the catalog", async () => {
    await agentUses();
    await claim();
    const using = (set: PgUpdateSetSource<typeof agents>) =>
      db.update(agents).set(set).where(eq(agents.id, world.agentId));
    for (const gone of [
      { githubEnabled: false },
      { status: "archived" as const, ...deletedBy(world.ownerUserId) },
    ]) {
      await using({ githubEnabled: true });
      await claim();
      await triedBefore("2 hours");
      expect(await claim()).toEqual([key()]);
      expect(await kept()).toEqual([repositoryId]);
      await using(gone);
      await triedBefore("59 minutes");
      expect([await claim(), await kept()]).toEqual([[], [repositoryId]]);
      await triedBefore("61 minutes");
      expect(await claim()).toEqual([]);
      expect(await kept()).toEqual([]);
    }
    await using({
      githubEnabled: true,
      status: "active",
      deletedAt: null,
      deletedBy: null,
    });
    await claim();
    expect(await kept()).toEqual([repositoryId]);
    await db
      .update(catalogRepositories)
      .set({ removedAt: new Date() })
      .where(eq(catalogRepositories.id, repositoryId));
    await store.askDependabotReads(reader());
    expect([await claim(), await kept()]).toEqual([[], []]);
    // Its agent still names it.
    expect([await claim(), await kept()]).toEqual([[], []]);
  });

  test("of a repository turned off for the agent are not read anew when the screen asks", async () => {
    await agentUses();
    await claim();
    await db.delete(agentGitHubSettings);
    await triedBefore("30 minutes");
    await store.askDependabotReads(reader());
    expect(await claim()).toEqual([]);
  });

  test("whose read was cut short are due at once, those of that repository and workspace alone", async () => {
    const other = await packagesWorld(db);
    await agentUses();
    await agentUses(repositoryId, other);
    const beside = await packagesRepository(db, `beside-${randomUUID()}`);
    await db
      .update(agentGitHubSettings)
      .set({ repositories: [repositoryId, beside] })
      .where(eq(agentGitHubSettings.agentId, world.agentId));
    expect(await claim()).toHaveLength(3);
    await findings.releaseDependabotRead(key());
    expect(await claim()).toEqual([key()]);
  });

  test("bring the row of a repository no session took packages in, in its own workspace alone", async () => {
    await agentUses();
    const other = await packagesWorld(db);
    await agentUses(repositoryId, other);
    await claim();
    await findings.saveDependabotAlerts(key(), "read", [found("lib")]);
    expect(await updates()).toMatchObject([
      {
        repositoryId,
        packages: [],
        alerts: [found("lib")],
        judged: true,
        lastAgentId: null,
      },
    ]);
    expect(
      await store.updates({
        workspaceId: other.workspaceId,
        viewer: other.viewer,
      }),
    ).toMatchObject({ repositories: [], dependabot: { reading: true } });
    const start = (workspaceId = world.workspaceId, of = repositoryId) =>
      store.claimUpdate(workspaceId, of);
    expect([
      await start(world.workspaceId, "not-listed"),
      await start(),
      await start(),
      await start(other.workspaceId),
    ]).toEqual([false, true, false, true]);
  });

  test("say nothing of a repository that only a session not seen used", async () => {
    // What another workspace's agents use says nothing of this one's.
    await agentUses(repositoryId, await packagesWorld(db));
    await take(await session(false), "their-lib");
    await lockfiles(["their-lib"]);
    await db
      .insert(repositoryDependabotAlerts)
      .values({ ...key(), triedAt: new Date() });
    await findings.saveDependabotAlerts(key(), "read", [found("lib")]);
    expect(await store.updates(reader())).toEqual({
      repositories: [],
      hiddenSessionCount: 1,
      dependabot: { notPermitted: 0, failed: 0, unread: 0, reading: false },
    });
    // Once an agent uses it, its alerts are there, and still nothing of theirs.
    await agentUses();
    expect(await updates()).toMatchObject([
      { packages: [], alerts: [found("lib")], lastAgentId: null },
    ]);
    // Nor does one the reader sees that took nothing vulnerable say so.
    await take(await session(true), "ours");
    expect(await updates()).toMatchObject([
      { packages: [], alerts: [found("lib")] },
    ]);
  });

  test("that could not be read keep what was known, and one without permission stays so; not read yet is said too", async () => {
    await agentUses();
    const now = async () => {
      const { repositories, dependabot } = await store.updates(reader());
      const [row] = repositories;
      return [row && [row.alerts?.length, row.judged], dependabot];
    };
    const reads = { notPermitted: 0, failed: 0, unread: 0, reading: false };
    await store.askDependabotReads(reader());
    const unread = [undefined, { ...reads, unread: 1, reading: true }];
    expect(await now()).toEqual(unread);
    await claim();
    expect(await now()).toEqual(unread);
    // The server that read them is gone.
    await db
      .update(repositoryDependabotAlerts)
      .set({ triedAt: sql`now() - interval '3 minutes'` });
    expect(await now()).toEqual([undefined, { ...reads, unread: 1 }]);
    await claim();
    await findings.saveDependabotAlerts(key(), "failed");
    expect(await now()).toEqual([[0, false], { ...reads, failed: 1 }]);
    await findings.saveDependabotAlerts(key(), "read", [found("lib")]);
    expect(await now()).toEqual([[1, true], reads]);
    await findings.saveDependabotAlerts(key(), "failed");
    expect(await now()).toEqual([[1, false], { ...reads, failed: 1 }]);
    await findings.saveDependabotAlerts(key(), "off");
    expect(await now()).toEqual([undefined, reads]);
    // Whether they are off still is not known.
    await findings.saveDependabotAlerts(key(), "failed");
    expect(await now()).toEqual([[0, false], { ...reads, failed: 1 }]);
    await findings.saveDependabotAlerts(key(), "not_permitted");
    const refused = [undefined, { ...reads, notPermitted: 1 }];
    expect(await now()).toEqual(refused);
    await findings.saveDependabotAlerts(key(), "failed");
    expect(await now()).toEqual(refused);
  });

  test("say when they were last read where the latest read failed, and nothing once GitHub refuses them or has none", async () => {
    await agentUses();
    await claim();
    const from = async () => {
      const [row] = await updates();
      return row && [row.alerts?.length, row.alertsFrom];
    };
    const save = async (
      ...[state, packages]: Parameters<
        typeof findings.saveDependabotAlerts
      > extends [unknown, ...infer Rest]
        ? Rest
        : never
    ) => {
      await findings.saveDependabotAlerts(key(), state, packages);
      return from();
    };
    expect(await save("failed")).toEqual([0, null]);
    expect(await save("read", [found("lib")])).toEqual([1, null]);
    expect(await save("failed")).toEqual([1, expect.any(Date)]);
    const readAt = new Date("2026-12-28T01:00:00.000Z");
    await db.update(repositoryDependabotAlerts).set({ readAt });
    // However often it fails, what was read stays, and when.
    expect(await save("failed")).toEqual([1, readAt]);
    expect(await save("failed")).toEqual([1, readAt]);
    expect(await save("read", [])).toEqual([0, null]);
    for (const gone of ["not_permitted", "off"] as const) {
      await save("read", [found("lib")]);
      expect(await save(gone)).toBeUndefined();
      const after = await save("failed");
      expect(after).toEqual(gone === "off" ? [0, null] : undefined);
    }
  });

  test("are due daily, hourly without an answer, and soon once an update was merged", async () => {
    await agentUses();
    const due = async (ago: string) => {
      await triedBefore(ago);
      return (await claim()).length;
    };
    expect(await claim()).toHaveLength(1);
    await findings.saveDependabotAlerts(key(), "read");
    expect([await due("23 hours"), await due("25 hours")]).toEqual([0, 1]);
    await findings.saveDependabotAlerts(key(), "failed");
    expect([await due("59 minutes"), await due("61 minutes")]).toEqual([0, 1]);
    await findings.saveDependabotAlerts(key(), "read");
    const updating = await session(true);
    await store.startedUpdate(updating.sessionId, repositoryId);
    await pullRequest(updating, 9, "merged");
    expect(await due("2 minutes")).toBe(1);
    await findings.saveDependabotAlerts(key(), "read");
    expect(await claim()).toEqual([]);
  });

  test("are read anew when asked for, but not again within minutes", async () => {
    await agentUses();
    const other = await packagesWorld(db);
    await agentUses(repositoryId, other);
    const asked = async (ago: string) => {
      await triedBefore(ago);
      await store.askDependabotReads(reader());
      return claim();
    };
    await claim();
    await findings.saveDependabotAlerts(key(), "read");
    expect(await asked("9 minutes")).toEqual([]);
    // Of the workspace that asked alone.
    expect(await asked("11 minutes")).toEqual([key()]);
    await findings.saveDependabotAlerts(key(), "not_permitted");
    expect(await asked("30 seconds")).toEqual([]);
    expect(await asked("2 minutes")).toEqual([key()]);
    await db.update(repositoryDependabotAlerts).set({ state: null });
    expect(await asked("1 minute")).toEqual([]);
    expect(await asked("3 minutes")).toEqual([key()]);
  });
});

describe("what a session's repositories held", () => {
  test("is not known while one of them is unread", async () => {
    const taker = await session(true);
    await take(taker, "lib");
    await findings.trackRepositories(taker.sessionId);
    expect(await findings.lockedOfSession(taker.sessionId)).toBeNull();
    expect(await findings.claimLockfileReads(10, taker.sessionId)).toEqual([
      { ...key(), commitSha: null },
    ]);
    await findings.saveLockfiles(key(), {
      commitSha: COMMIT,
      versions: [["npm", "lib", "2.3.0"]],
      whole: true,
    });
    expect(await findings.lockedOfSession(taker.sessionId)).toEqual([
      ["npm", "lib", "2.3.0"],
    ]);
  });

  test("the agent is told of a package once", async () => {
    const { sessionId } = await session(true);
    await findings.addNotices(sessionId, [vulnerable("lib", "critical")]);
    await findings.addNotices(sessionId, [
      { ...vulnerable("lib"), version: "2.3.1" },
      vulnerable("other"),
    ]);
    const told = await db
      .select()
      .from(sessionPackageNotices)
      .where(eq(sessionPackageNotices.sessionId, sessionId))
      .orderBy(sessionPackageNotices.name);
    expect(told).toMatchObject([
      { name: "lib", version: "2.3.0", severity: "critical", toldAt: null },
      { name: "other", version: "2.3.0" },
    ]);
  });
});

describe("a version found to be malicious after it was taken", () => {
  const BAD = {
    registry: "npm",
    name: "foo-utils",
    version: "2.3.0",
    advisoryId: "MAL-2026-000000",
  };

  async function ownApp() {
    const [appId, teamId] = [`A${randomUUID()}`, `T${randomUUID()}`];
    await db.insert(slackApps).values({
      id: randomUUID(),
      workspaceId: world.workspaceId,
      kind: "link",
      state: "created",
      appId,
      clientId: "1.own",
      redirectUrl: "https://console.example.invalid/callback",
    });
    const app = { appId, teamId };
    await registerSlackInstallation(db, {
      ...app,
      workspaceId: world.workspaceId,
    });
    await verifySlackInstallation(db, { ...app, botUserId: "B0OWN" });
  }

  const told = async () =>
    new Map(
      (
        await db
          .select()
          .from(slackMemberNotices)
          .where(eq(slackMemberNotices.workspaceId, world.workspaceId))
      ).map(({ userId, kind }) => [userId, kind]),
    );

  test("raises one alert, and tells the owners and who started the sessions once", async () => {
    await ownApp();
    const member = await person(db, world.workspaceId, "member");
    const bystander = await person(db, world.workspaceId, "member");
    const seen = await session(true);
    const theirs = await session(false);
    await db
      .update(sessions)
      .set({ createdByUserId: idOf(member) })
      .where(eq(sessions.id, theirs.sessionId));
    await take(seen, "foo-utils");
    await take(theirs, "foo-utils");
    await findings.raiseAlerts([BAD]);
    await findings.raiseAlerts([BAD]);

    const alerts = await store.alerts(reader());
    expect(alerts).toEqual([
      {
        id: expect.any(String),
        ...BAD,
        installedAt: expect.any(Date),
        foundAt: expect.any(Date),
        sessions: [expect.objectContaining({ sessionId: seen.sessionId })],
        sessionCount: 1,
        hiddenSessionCount: 1,
      },
    ]);
    expect(JSON.stringify(alerts)).not.toContain(theirs.sessionId);
    const notices = await told();
    expect(notices.get(world.ownerUserId)).toBe("malicious_package_found");
    expect(notices.get(idOf(world.starter))).toBe("malicious_package_found");
    expect(notices.get(idOf(member))).toBe("malicious_package_taken");
    expect(notices.has(idOf(bystander))).toBe(false);
  });

  test("is not raised for one an owner had let in, or in a workspace that never took it", async () => {
    await store.allow({
      workspaceId: world.workspaceId,
      version: BAD,
      reason: "known_malware",
      until: new Date(Date.now() + 86_400_000),
      userId: world.ownerUserId,
      principal: world.owner,
      receiptId: randomUUID(),
    });
    await take(await session(true), "foo-utils");
    await findings.raiseAlerts([BAD]);
    expect(await store.alerts(reader())).toEqual([]);
  });

  test("each has the sessions that took it, asked for at once however many there are", async () => {
    let sent = 0;
    const counted = createPostgresPackageSecurityStore(
      drizzle(client, {
        schema,
        logger: { logQuery: () => void sent++ },
      }) as unknown as Database,
    );
    const read = async () => {
      sent = 0;
      const alerts = await counted.alerts(reader());
      return {
        sent,
        alerts: Object.fromEntries(
          alerts.map((alert) => [
            alert.name,
            [
              alert.sessions.map(({ sessionId }) => sessionId),
              alert.sessionCount,
              alert.hiddenSessionCount,
            ],
          ]),
        ),
      };
    };
    const [first, second] = [await session(true), await session(true)];
    const hidden = await session(false);
    await take(first, "a", "b", "c");
    await findings.raiseAlerts([{ ...BAD, name: "a" }]);
    const one = await read();
    expect(one.alerts).toEqual({ a: [[first.sessionId], 1, 0] });

    await take(second, "b", "c");
    await take(hidden, "c", "d");
    await findings.raiseAlerts(
      ["b", "c", "d"].map((name) => ({ ...BAD, name })),
    );
    expect(await read()).toEqual({
      sent: one.sent,
      alerts: {
        a: [[first.sessionId], 1, 0],
        b: [[second.sessionId, first.sessionId], 2, 0],
        c: [[second.sessionId, first.sessionId], 2, 1],
        d: [[], 0, 1],
      },
    });
  });

  test("leaves once an owner of its workspace resolves it, and stays away", async () => {
    await take(await session(true), "foo-utils");
    await findings.raiseAlerts([BAD]);
    const [alert] = await store.alerts(reader());
    const resolve = (workspaceId: string) =>
      store.resolveAlert({
        workspaceId,
        alertId: alert?.id ?? "",
        userId: world.ownerUserId,
        principal: world.owner,
        receiptId: randomUUID(),
      });
    expect(await resolve(randomUUID())).toBe(false);
    expect(await resolve(world.workspaceId)).toBe(true);
    expect(await resolve(world.workspaceId)).toBe(false);
    await findings.raiseAlerts([BAD]);
    expect(await store.alerts(reader())).toEqual([]);
    // Among the versions taken it stays marked.
    expect((await store.installs({ ...reader(), limit: 50 })).items).toEqual([
      expect.objectContaining({
        name: "foo-utils",
        advisoryId: BAD.advisoryId,
      }),
    ]);
    expect(
      await db
        .select({ result: receipts.result, actor: receipts.actor })
        .from(receipts)
        .where(
          and(
            eq(receipts.ownerId, world.workspaceId),
            eq(receipts.operation, "resolve_package_alert"),
          ),
        ),
    ).toMatchObject([
      {
        result: { package: "foo-utils", version: "2.3.0" },
        actor: { actor_user_id: world.ownerUserId },
      },
    ]);
    expect(
      await db
        .select({ by: packageAlerts.resolvedByUserId })
        .from(packageAlerts)
        .where(eq(packageAlerts.workspaceId, world.workspaceId)),
    ).toEqual([{ by: world.ownerUserId }]);
  });
});
