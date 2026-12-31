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
  PackageSecurityStore,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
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
  agentReleases,
  agents,
  agentUsage,
  channelContexts,
  codeChannels,
  conversations,
  repositoryDependabotAlerts,
  routines,
  sessions,
  slackInstallations,
  surfaceBindings,
} from "../schema.ts";
import {
  type PackagesWorld,
  packagesRepository,
  packagesSession,
  packagesWorld,
} from "../testing/package-sessions.ts";
import { routineInput } from "../testing/routines.ts";
import { seedSessionCleanup } from "../testing/session-cleanups.ts";
import { makeFixtureRelease } from "../testing/spec-pins.ts";
import { recordPackageInstalls } from "./package-installs.ts";

// What a routine that updates a repository is told is posted where everyone in
// its channel reads it, so each session is judged by that channel alone.

const TEAM = "T0UPDATES";
const PUBLIC = "C0PUBLIC";
const PRIVATE = "G0PRIVATE";

let client: PGlite;
let db: Database;
let store: PackageSecurityStore;
let world: PackagesWorld;
let repositoryId: string;
let installationId: string;
let places: Record<string, string>;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  store = createPostgresPackageSecurityStore(db);
});

afterAll(() => client.close());

beforeEach(async () => {
  world = await packagesWorld(db);
  repositoryId = await packagesRepository(db, `app-${randomUUID()}`);
  installationId = await installation(TEAM);
  places = {};
  for (const [channelId, kind] of [
    [PUBLIC, "public_channel"],
    ["C0OTHER", "public_channel"],
    [PRIVATE, "private_channel"],
    ["G0OTHER", "private_channel"],
    // No binding says what this one is.
    ["C0UNKNOWN", null],
  ] as const) {
    places[channelId] = await channel(channelId, kind);
  }
  await setAgent({ githubEnabled: true });
  await db.insert(agentGitHubSettings).values({
    agentId: world.agentId,
    workspaceId: world.workspaceId,
    repositories: [repositoryId],
    features: {} as never,
    actionsAllow: [],
  });
});

const setAgent = (values: Partial<typeof agents.$inferInsert>) =>
  db.update(agents).set(values).where(eq(agents.id, world.agentId));
/** The repositories on for the routine's agent. */
const turnOn = (...repositories: string[]) =>
  db
    .update(agentGitHubSettings)
    .set({ repositories })
    .where(eq(agentGitHubSettings.agentId, world.agentId));

async function installation(teamId: string): Promise<string> {
  const id = randomUUID();
  await db.insert(slackInstallations).values({
    id,
    workspaceId: world.workspaceId,
    appId: `A${id.slice(0, 8).toUpperCase()}`,
    teamId,
    botUserId: "U0BOT",
    status: "verified",
    verifiedAt: new Date(),
  });
  return id;
}

async function channel(
  channelId: string,
  surfaceKind: "public_channel" | "private_channel" | null,
  at = { teamId: TEAM, installationId },
): Promise<string> {
  const { workspaceId, agentId } = world;
  await db
    .insert(channelContexts)
    .values({ id: randomUUID(), workspaceId, teamId: at.teamId, channelId })
    .onConflictDoNothing();
  if (surfaceKind !== null) {
    await db.insert(surfaceBindings).values({
      id: randomUUID(),
      workspaceId,
      agentId,
      installationId: at.installationId,
      externalSurfaceId: channelId,
      surfaceKind,
      membership: "joined",
      mode: "on",
      ceilingActions: [],
      ceilingDisclosure: "summary",
    });
  }
  const id = randomUUID();
  await db.insert(conversations).values({
    id,
    workspaceId,
    agentId,
    kind: "channel",
    teamId: at.teamId,
    channelId,
  });
  return id;
}

const setSession = (
  sessionId: string,
  values: Partial<typeof sessions.$inferInsert>,
) => db.update(sessions).set(values).where(eq(sessions.id, sessionId));

/** A session asked for in the channel, or on the web, that took one package. */
async function took(
  name: string,
  channelId: string | null,
  share?: "private" | "private_channel",
): Promise<string> {
  const { sessionId, tokenHash } = await packagesSession(db, world, {
    seen: share === undefined,
    repositoryId,
  });
  if (share === "private_channel") {
    await db.execute(sql`UPDATE session_shares SET scope = 'private_channel'
      WHERE session_id = ${sessionId}::uuid`);
  }
  await setSession(sessionId, {
    parentConversationId: channelId === null ? null : places[channelId],
  });
  await recordPackageInstalls(db, {
    tokenHash,
    packages: [
      { registry: "npm", package: name, version: "2.3.0", early: null },
    ],
  });
  return sessionId;
}

async function routineIn(
  channelId: string,
  includesDependabotAlerts = false,
): Promise<void> {
  await createPostgresRoutineStore(db).create(
    routineInput(
      {
        workspaceId: world.workspaceId,
        agentId: world.agentId,
        installationId,
        sessionId: "",
      },
      {
        channelId,
        updatesRepositoryId: repositoryId,
        includesDependabotAlerts,
      },
    ),
  );
}

/** Every package in `names` is vulnerable and in the lockfiles; those told of. */
async function told(...names: string[]): Promise<string[]> {
  const findings = createPostgresPackageFindingsStore(db);
  const key = { workspaceId: world.workspaceId, repositoryId };
  const commitSha = createHash("sha1").update(repositoryId).digest("hex");
  await findings.trackRepositories();
  await findings.saveLockfiles(key, {
    commitSha,
    versions: names.map((name) => ["npm", name, "2.3.0"]),
    whole: true,
  });
  await findings.saveVulnerable(
    { ...key, commitSha },
    createHash("sha256").update("list").digest("hex"),
    names.map((name) => ({
      registry: "npm",
      name,
      version: "2.3.0",
      severity: "high",
      fixed: "2.3.2",
      advisories: [{ id: "GHSA-xxxx-xxxx-xxxx", summary: "Example" }],
    })),
  );
  const found = await store.automaticUpdates(world.workspaceId, repositoryId);
  return (found?.packages ?? []).map(({ name }) => name).sort();
}

/** Lets the people of its team alone use the agent. */
const keepToTeam = (agentId: string) =>
  db
    .insert(agentUsage)
    .values({ agentId, workspaceId: world.workspaceId, scope: "private" })
    .onConflictDoUpdate({
      target: agentUsage.agentId,
      set: { scope: "private" },
    });

const shown = async () => {
  const { repositories } = await store.updates({
    workspaceId: world.workspaceId,
    viewer: world.viewer,
    repositoryId,
  });
  return repositories[0];
};

describe("a routine that updates a repository is told", () => {
  test("what its own channel's sessions and those of known public ones took, and no more", async () => {
    await routineIn(PUBLIC);
    await took("own", PUBLIC);
    await took("public", "C0OTHER");
    await took("own-private", PUBLIC, "private");
    await took("private-channel", "G0OTHER");
    await took("private-share", "G0OTHER", "private_channel");
    await took("unknown", "C0UNKNOWN");
    // Seen by those inside the team that manages the agent alone.
    await took("web", null);
    expect(
      await told(
        "own",
        "public",
        "own-private",
        "private-channel",
        "private-share",
        "unknown",
        "web",
        "never-taken",
      ),
    ).toEqual(["own", "public"]);
  });

  test("in a private channel, what that one's sessions took too, and no other's", async () => {
    await routineIn(PRIVATE);
    await took("own", PRIVATE);
    await took("own-share", PRIVATE, "private_channel");
    await took("public", PUBLIC);
    await took("other-share", "G0OTHER", "private_channel");
    expect(await told("own", "own-share", "public", "other-share")).toEqual([
      "own",
      "own-share",
      "public",
    ]);
  });

  test("nothing of a channel of another Slack team that has the same id", async () => {
    await routineIn(PRIVATE);
    const teamId = "T0ANOTHER";
    places.another = await channel(PRIVATE, "private_channel", {
      teamId,
      installationId: await installation(teamId),
    });
    await took("own", PRIVATE);
    await took("another-team", "another", "private_channel");
    expect(await told("own", "another-team")).toEqual(["own"]);
  });

  test("nothing of another repository's sessions, or another workspace's", async () => {
    await routineIn(PUBLIC);
    await took("own", PUBLIC);
    await setSession(await took("elsewhere", PUBLIC), {
      repositoryId: await packagesRepository(db, `app-${randomUUID()}`),
    });
    const mine = world;
    world = await packagesWorld(db);
    // Open to all of its own workspace.
    await setSession(await took("theirs", null), { agentReleaseId: null });
    world = mine;
    expect(await told("own", "elsewhere", "theirs")).toEqual(["own"]);
  });

  test("nothing of its own channel while its kind is not known", async () => {
    await routineIn("C0UNKNOWN");
    await took("own", "C0UNKNOWN");
    expect(await told("own")).toEqual([]);
  });

  test("what a web session open to the whole workspace took", async () => {
    await routineIn(PUBLIC);
    const sessionId = await took("web", null);
    await setSession(sessionId, { agentReleaseId: null });
    expect(await told("web")).toEqual(["web"]);
  });

  test("what another agent's sessions took only while anyone may use it", async () => {
    await routineIn(PUBLIC);
    const release = await makeFixtureRelease(db, {
      workspaceId: world.workspaceId,
    });
    const [{ agentId } = { agentId: "" }] = await db
      .select({ agentId: agentReleases.agentId })
      .from(agentReleases)
      .where(eq(agentReleases.id, release));
    await setSession(await took("other-agent", PUBLIC), {
      agentReleaseId: release,
    });
    expect(await told("other-agent")).toEqual(["other-agent"]);
    await keepToTeam(agentId);
    expect(await told("other-agent")).toEqual([]);
  });

  // The viewer is in no private channel, so its session's are not listed.
  test.each([
    [PUBLIC, ["own", "public"]],
    [PRIVATE, ["public"]],
  ])(
    "what its own agent's sessions took only while anyone may use it, in %s",
    async (channelId, listed) => {
      await routineIn(channelId);
      await took("own", channelId);
      await took("public", "C0OTHER");
      expect(await told("own", "public")).toEqual(["own", "public"]);
      await keepToTeam(world.agentId);
      expect(await told("own", "public")).toEqual([]);
      // The screen says so to who may see the sessions themselves.
      expect(await shown()).toMatchObject({
        packages: listed.map((name) => expect.objectContaining({ name })),
        automatic: {
          untold: expect.arrayContaining(
            listed.map((name) => ["npm", name, "2.3.0"]),
          ),
        },
      });
    },
  );

  test("that it is not known where the lockfiles were not read whole or not judged, and not that there is nothing", async () => {
    await routineIn(PUBLIC);
    await took("own", PUBLIC);
    const findings = createPostgresPackageFindingsStore(db);
    const key = { workspaceId: world.workspaceId, repositoryId };
    const unread = async () =>
      (await store.automaticUpdates(world.workspaceId, repositoryId))?.unread;
    await findings.trackRepositories();
    expect(await unread()).toBe(true);
    const commitSha = createHash("sha1").update(repositoryId).digest("hex");
    const list = createHash("sha256").update("list").digest("hex");
    await findings.saveLockfiles(key, { commitSha, versions: [], whole: true });
    expect(await unread()).toBe(true);
    await findings.saveVulnerable({ ...key, commitSha }, list, []);
    expect(await unread()).toBe(false);
    // Another workspace, whose lockfiles of the same repository are not read.
    const mine = world;
    world = await packagesWorld(db);
    await took("own", null);
    await findings.trackRepositories();
    world = mine;
    expect(await unread()).toBe(false);
    await findings.saveLockfiles(key, {
      commitSha,
      versions: [],
      whole: false,
    });
    await findings.saveVulnerable({ ...key, commitSha }, list, []);
    expect(await unread()).toBe(true);
  });

  test("what Dependabot found and whether to tell it, of its own workspace's repository", async () => {
    await routineIn(PUBLIC, true);
    const findings = createPostgresPackageFindingsStore(db);
    const key = { workspaceId: world.workspaceId, repositoryId };
    const found: DependabotPackage = {
      registry: "npm",
      name: "lib",
      version: "2.3.0",
      exact: true,
      severity: "high",
      fixed: "2.3.2",
      advisories: [],
      pullRequest: null,
    };
    const now = () => store.automaticUpdates(world.workspaceId, repositoryId);
    await took("own", PUBLIC);
    await told();
    const other = await packagesWorld(db);
    const triedAt = new Date();
    await db.insert(repositoryDependabotAlerts).values({
      workspaceId: other.workspaceId,
      repositoryId,
      triedAt,
      state: "read",
      packages: [{ ...found, name: "theirs" }],
    });
    // Only an answer says whether there is anything.
    expect(await now()).toMatchObject({ alerts: [], unread: true });
    await db.insert(repositoryDependabotAlerts).values({ ...key, triedAt });
    expect(await now()).toMatchObject({ alerts: [], unread: true });
    for (const [state, unread] of [
      ["not_permitted", true],
      ["off", false],
      ["failed", true],
    ] as const) {
      await findings.saveDependabotAlerts(key, state);
      expect([state, await now()]).toMatchObject([
        state,
        { alerts: [], unread },
      ]);
    }
    await findings.saveDependabotAlerts(key, "read", [found]);
    expect(await now()).toMatchObject({
      alerts: [found],
      includesAlerts: true,
      stale: false,
      unread: false,
    });
    await findings.saveDependabotAlerts(key, "failed");
    expect(await now()).toMatchObject({
      alerts: [found],
      stale: true,
      unread: true,
    });
    // A routine that is not told of them misses nothing.
    await db
      .update(routines)
      .set({ includesDependabotAlerts: false })
      .where(eq(routines.updatesRepositoryId, repositoryId));
    expect(await now()).toMatchObject({ includesAlerts: false, unread: false });
  });

  test("anything only while its agent has GitHub and the repository on, and that it is not known else", async () => {
    await routineIn(PUBLIC, true);
    await took("own", PUBLIC);
    await told("own");
    const alert: DependabotPackage = {
      registry: "npm",
      name: "lib",
      version: "2.3.0",
      exact: true,
      severity: "high",
      fixed: "2.3.2",
      advisories: [],
      pullRequest: null,
    };
    await db.insert(repositoryDependabotAlerts).values({
      workspaceId: world.workspaceId,
      repositoryId,
      triedAt: new Date(),
      state: "read",
      packages: [alert],
    });
    // Another agent, and another workspace's, have it on throughout.
    const others = await packagesWorld(db);
    const release = await makeFixtureRelease(db, {
      workspaceId: world.workspaceId,
    });
    for (const [workspaceId, releaseId] of [
      [others.workspaceId, others.releaseId],
      [world.workspaceId, release],
    ] as const) {
      const [{ agentId } = { agentId: "" }] = await db
        .select({ agentId: agentReleases.agentId })
        .from(agentReleases)
        .where(eq(agentReleases.id, releaseId));
      await db
        .update(agents)
        .set({ githubEnabled: true, activeReleaseId: releaseId })
        .where(eq(agents.id, agentId));
      await db.insert(agentGitHubSettings).values({
        agentId,
        workspaceId,
        repositories: [repositoryId],
        features: {} as never,
        actionsAllow: [],
      });
    }
    const now = async () => {
      const read = await store.automaticUpdates(
        world.workspaceId,
        repositoryId,
      );
      return [
        read?.packages.map(({ name }) => name),
        read?.alerts.map(({ name }) => name),
        read?.unread,
      ];
    };
    const [all, none] = [
      [["own"], ["lib"], false],
      [[], [], true],
    ];
    expect(await now()).toEqual(all);
    await turnOn(await packagesRepository(db, `app-${randomUUID()}`));
    expect(await now()).toEqual(none);
    await turnOn(repositoryId);
    expect(await now()).toEqual(all);
    await setAgent({ githubEnabled: false });
    expect(await now()).toEqual(none);
    // A routine without what Dependabot found is held to the same.
    await db
      .update(routines)
      .set({ includesDependabotAlerts: false })
      .where(eq(routines.updatesRepositoryId, repositoryId));
    expect(await now()).toEqual(none);
    await setAgent({ githubEnabled: true });
    expect((await now())[0]).toEqual(["own"]);
  });

  test("nothing of a deleted session, or one that moved to a private code channel", async () => {
    await routineIn(PUBLIC);
    await seedSessionCleanup(db, {
      sessionId: await took("deleted", PUBLIC),
      workspaceId: world.workspaceId,
      state: "deleted",
    });
    const moved = await took("moved", PUBLIC);
    expect(await told("deleted", "moved")).toEqual(["moved"]);
    await db.insert(codeChannels).values({
      id: randomUUID(),
      workspaceId: world.workspaceId,
      agentId: world.agentId,
      sessionId: moved,
      installationId,
      originLinkId: randomUUID(),
      originChannelId: PUBLIC,
      originThreadTs: "1.1",
      originPrivate: true,
      requestedSlackUserId: "U0ASKED",
      locale: "en",
      state: "open",
      channelId: "C0CODE",
      conversationId: places.G0OTHER ?? null,
      linkId: randomUUID(),
      openedAt: new Date(),
    });
    expect(await told("deleted", "moved")).toEqual([]);
  });

  test("of handed work, only where the session it came from is open to them too", async () => {
    await routineIn(PUBLIC);
    const open = await took("giver", PUBLIC);
    const closed = await took("closed-giver", PUBLIC, "private");
    await setSession(await took("of-open", PUBLIC), {
      handedFromSessionId: open,
    });
    await setSession(await took("of-closed", PUBLIC), {
      handedFromSessionId: closed,
    });
    expect(await told("giver", "closed-giver", "of-open", "of-closed")).toEqual(
      ["giver", "of-open"],
    );
  });

  test("the same whoever made it, and nothing once it is deleted", async () => {
    await took("own", PUBLIC);
    expect(await told("own")).toEqual([]);
    await routineIn(PUBLIC);
    // `routineInput` names no maker: the one who made it is gone.
    expect(await told("own")).toEqual(["own"]);
    expect(await store.automaticUpdates(randomUUID(), repositoryId)).toBeNull();
    await db
      .update(routines)
      .set({ state: "deleted", deletedAt: new Date(), nextRunAt: null })
      .where(eq(routines.updatesRepositoryId, repositoryId));
    expect(await told("own")).toEqual([]);
  });
});

describe("the screen says of a routine's updates", () => {
  test("how many packages it leaves out, by the sessions the reader sees alone", async () => {
    await routineIn(PRIVATE);
    await took("told", PUBLIC);
    await took("web", null);
    await told("told", "web");
    expect(await shown()).toMatchObject({
      packages: expect.arrayContaining([
        expect.objectContaining({ name: "told" }),
        expect.objectContaining({ name: "web" }),
      ]),
      automatic: {
        agentId: world.agentId,
        channelId: PRIVATE,
        untold: [["npm", "web", "2.3.0"]],
        includesAlerts: false,
      },
    });
    // The reader is not in the channel: that it is told of this one after all
    // would say what a session there took.
    await took("web", PRIVATE, "private_channel");
    expect(await told("told", "web")).toEqual(["told", "web"]);
    expect((await shown())?.automatic?.untold).toHaveLength(1);
  });
});
