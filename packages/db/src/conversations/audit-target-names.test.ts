import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { SessionViewer } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentReleases,
  conversations,
  extensionBundles,
  memberships,
  memberTeams,
  routines,
  sessionShares,
  sessions,
  skillGitSources,
  skillRepositories,
  users,
  workspaceMcpServers,
  workspaces,
} from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { seedSessionCleanup } from "../testing/session-cleanups.ts";
import {
  releaseSpecColumns,
  TEST_CONNECTION_ID,
} from "../testing/spec-pins.ts";
import { auditTargetNames } from "./audit-target-names.ts";

let client: PGlite;
let db: Database;

const acme = randomUUID();
const other = randomUUID();
const manager = randomUUID();
/** Administers `Beta` and is inside no other agent. */
const member = randomUUID();
/** Another workspace's owner. */
const stranger = randomUUID();
/** An owner of both. */
const both = randomUUID();
const agent = {
  alpha: randomUUID(),
  beta: randomUUID(),
  gone: randomUUID(),
  elsewhere: randomUUID(),
};
const routine = {
  alpha: randomUUID(),
  beta: randomUUID(),
  gone: randomUUID(),
  elsewhere: randomUUID(),
};
const channel = randomUUID();
const dm = randomUUID();
const session = {
  open: randomUUID(),
  untitled: randomUUID(),
  /** Alpha's, open to the workspace. */
  alphas: randomUUID(),
  managers: randomUUID(),
  channel: randomUUID(),
  dm: randomUUID(),
  cleaned: randomUUID(),
  elsewhere: randomUUID(),
};
const team = {
  live: randomUUID(),
  archived: randomUUID(),
  elsewhere: randomUUID(),
};
const server = { here: randomUUID(), elsewhere: randomUUID() };
const skill = {
  live: randomUUID(),
  archived: randomUUID(),
  withdrawn: randomUUID(),
  elsewhere: randomUUID(),
};

const viewer = (
  userId: string,
  privateChannels: string[] = [],
): SessionViewer => ({ userId, apiKeyId: null, agentIds: [], privateChannels });

const nameOf = async (reader: SessionViewer, kind: string, id: string | null) =>
  (await auditTargetNames(db, acme, reader, [{ kind, id }]))[0]?.name;
const hiddenFrom = async (reader: SessionViewer, kind: string, id: string) =>
  (await auditTargetNames(db, acme, reader, [{ kind, id }]))[0]?.hidden;

beforeAll(async () => {
  client = await migratedPGlite();
  // The rows stand alone: no foreign keys.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
  await db.insert(workspaces).values([
    { id: acme, slug: "acme", name: "Acme" },
    { id: other, slug: "other", name: "Other" },
  ]);
  for (const [userId, workspaceId, role, displayName] of [
    [manager, acme, "owner", "Mina"],
    [member, acme, "member", "Jun"],
    [stranger, other, "owner", "Stranger"],
    [both, acme, "owner", "Bora"],
  ] as const) {
    await db.insert(users).values({
      id: userId,
      email: `${userId}@example.invalid`,
      displayName,
    });
    await db.insert(memberships).values({ workspaceId, userId, role });
  }
  await db
    .insert(memberships)
    .values({ workspaceId: other, userId: both, role: "owner" });
  for (const [name, id, workspaceId] of [
    ["Alpha", agent.alpha, acme],
    ["Beta", agent.beta, acme],
    ["Gone", agent.gone, acme],
    ["Far", agent.elsewhere, other],
  ] as const) {
    await fixtureAgent(
      db,
      {
        id,
        workspaceId,
        managingTeamId: await fixtureTeam(db, workspaceId),
        slug: name.toLowerCase(),
        name,
        ...(name === "Gone" && {
          status: "archived",
          deletedAt: new Date(),
          deletedBy: manager,
        }),
      },
      name === "Beta" || name === "Gone" ? { userId: member } : undefined,
    );
  }
  for (const [id, agentId, name, deleted, workspaceId] of [
    [routine.alpha, agent.alpha, "alpha digest", false, acme],
    [routine.beta, agent.beta, "beta digest", false, acme],
    [routine.gone, agent.beta, "old digest", true, acme],
    [routine.elsewhere, agent.elsewhere, "far digest", false, other],
  ] as const) {
    await db.insert(routines).values({
      id,
      workspaceId,
      agentId,
      name,
      instructions: "list pull requests",
      schedule: { kind: "daily", time: "09:00" as never },
      timeZone: "Asia/Seoul" as never,
      installationId: randomUUID(),
      channelId: "C1",
      state: deleted ? "deleted" : "on",
      deletedAt: deleted ? new Date() : null,
    });
  }
  await db.insert(conversations).values([
    // No binding calls it public, so it counts as private.
    {
      id: channel,
      workspaceId: acme,
      agentId: agent.beta,
      kind: "channel",
      teamId: "T1",
      channelId: "C1",
    },
    {
      id: dm,
      workspaceId: acme,
      agentId: agent.beta,
      kind: "dm",
      personUserId: manager,
    },
  ]);
  for (const [id, title, workspaceId, parentConversationId] of [
    [session.open, "Fix the build", acme, null],
    [session.untitled, null, acme, null],
    [session.alphas, "Alpha's work", acme, null],
    [session.managers, "Salary table", acme, null],
    [session.channel, "Hiring plan", acme, channel],
    [session.dm, "Private question", acme, dm],
    [session.cleaned, "Old work", acme, null],
    [session.elsewhere, "Other's work", other, null],
  ] as const) {
    await db.insert(sessions).values({
      id,
      title,
      ownerId: workspaceId,
      workspaceId,
      repoUrl: "https://example.invalid/repo.git",
      branch: "main",
      createdByUserId: manager,
      parentConversationId,
      agentReleaseId: id === session.alphas ? "rel-alpha" : null,
    });
  }
  await db.insert(agentReleases).values({
    id: "rel-alpha",
    agentId: agent.alpha,
    versionId: randomUUID(),
    cardSha256: "sha",
    connectionId: TEST_CONNECTION_ID,
    ...releaseSpecColumns(),
    runtimeConfigSnapshot: {},
    effectiveTools: [],
    policyPins: {},
    repositoryId: null,
  });
  await db.insert(sessionShares).values({
    sessionId: session.managers,
    ownerId: acme,
    workspaceId: acme,
    scope: "private",
  });
  await seedSessionCleanup(db, {
    sessionId: session.cleaned,
    workspaceId: acme,
    state: "deleted",
  });
  await db.insert(memberTeams).values([
    { id: team.live, workspaceId: acme, name: "Platform" },
    {
      id: team.archived,
      workspaceId: acme,
      name: "Disbanded",
      archivedAt: new Date(),
    },
    { id: team.elsewhere, workspaceId: other, name: "Far team" },
  ]);
  for (const [id, workspaceId, name] of [
    [server.here, acme, "tracker"],
    [server.elsewhere, other, "their-tracker"],
  ] as const) {
    await db.insert(workspaceMcpServers).values({
      id,
      workspaceId,
      name,
      url: "https://tracker.example.com/mcp",
      authKind: "none",
    });
  }
  for (const [id, name, workspaceId] of [
    [skill.live, "triage", acme],
    [skill.archived, "retired", acme],
    [skill.withdrawn, "acme:withdrawn", acme],
    [skill.elsewhere, "far-triage", other],
  ] as const) {
    await db.insert(extensionBundles).values({
      id,
      workspaceId,
      name,
      digest: createHash("sha256").update(name).digest("hex"),
      label: name,
      source: "upload",
      sizeBytes: 1,
      manifest: {},
      registeredBy: manager,
      ...(name === "retired" && {
        archivedAt: new Date(),
        archivedBy: manager,
      }),
    });
  }
});

afterAll(async () => {
  await client.close();
});

test("names each target as it is now, in the order asked", async () => {
  const told = await auditTargetNames(db, acme, viewer(manager), [
    { kind: "session", id: session.open },
    { kind: "workspace", id: acme },
    { kind: "user", id: member },
    { kind: "agent", id: agent.alpha.toUpperCase() },
    { kind: "routine", id: routine.alpha },
    { kind: "team", id: team.live },
    { kind: "mcp_server", id: server.here },
    { kind: "extension_bundle", id: skill.live },
    { kind: "session", id: session.open },
  ]);
  expect(told.map(({ name }) => name)).toEqual([
    "Fix the build",
    "Acme",
    "Jun",
    "Alpha",
    "alpha digest",
    "Platform",
    "tracker",
    "triage",
    "Fix the build",
  ]);
  expect(told.some(({ hidden }) => hidden)).toBe(false);
});

test("a deleted target, another workspace's and one never there answer alike", async () => {
  const everything = viewer(manager, [channel]);
  for (const [kind, id] of [
    ["agent", agent.gone],
    ["routine", routine.gone],
    ["session", session.cleaned],
    ["team", team.archived],
    ["extension_bundle", skill.archived],
    ["workspace", other],
    ["user", stranger],
    ["session", session.elsewhere],
    ["mcp_server", server.elsewhere],
    ["session", session.untitled],
    ["session", randomUUID()],
    ["agent", randomUUID()],
    ["agent", "not-an-id"],
    ["agent", null],
    ["api_key", randomUUID()],
    ["constructor", randomUUID()],
  ] as const) {
    expect(await nameOf(everything, kind, id), `${kind} ${id}`).toBeNull();
  }
});

test.each([
  ["agent", agent.elsewhere, "Far"],
  ["routine", routine.elsewhere, "far digest"],
  ["team", team.elsewhere, "Far team"],
  ["extension_bundle", skill.elsewhere, "far-triage"],
])(
  "an owner of two workspaces is told each one's names in its own log: %s",
  async (kind, id, name) => {
    expect(
      await auditTargetNames(db, other, viewer(both), [{ kind, id }]),
    ).toEqual([{ name, hidden: false }]);
    expect(await nameOf(viewer(both), kind, id)).toBeNull();
    expect(await nameOf(viewer(manager), kind, id)).toBeNull();
  },
);

test("a session's title goes to those who see the session", async () => {
  expect(await nameOf(viewer(member), "session", session.open)).toBe(
    "Fix the build",
  );
  for (const hidden of [session.managers, session.channel, session.dm]) {
    expect(await nameOf(viewer(member), "session", hidden)).toBeNull();
  }
  // An owner is told no more: the channel's members alone are.
  expect(await nameOf(viewer(manager), "session", session.channel)).toBeNull();
  expect(
    await nameOf(viewer(manager, [channel]), "session", session.channel),
  ).toBe("Hiring plan");
  expect(await nameOf(viewer(manager), "session", session.managers)).toBe(
    "Salary table",
  );
});

test("a session is told as seen, titled or not, only to those who see it", async () => {
  const seenBy = async (reader: SessionViewer, ids: string[]) =>
    (
      await auditTargetNames(
        db,
        acme,
        reader,
        ids.map((id) => ({ kind: "session", id })),
      )
    ).map(({ seen }) => seen === true);
  const ids = [
    session.open,
    session.untitled,
    session.managers,
    session.dm,
    session.channel,
    session.cleaned,
    session.elsewhere,
  ];
  expect(await seenBy(viewer(manager), ids)).toEqual([
    true,
    true,
    true,
    true,
    false,
    false,
    false,
  ]);
  expect(await seenBy(viewer(member), ids)).toEqual([
    true,
    true,
    false,
    false,
    false,
    false,
    false,
  ]);
});

test("a target of an agent the reader is not told of goes whole", async () => {
  for (const [kind, id] of [
    ["agent", agent.alpha],
    ["routine", routine.alpha],
    ["session", session.alphas],
  ] as const) {
    expect(await hiddenFrom(viewer(member), kind, id), kind).toBe(true);
    expect(await nameOf(viewer(member), kind, id), kind).toBeNull();
    expect(await hiddenFrom(viewer(manager), kind, id), kind).toBe(false);
  }
  // Theirs, a session with no agent, a kind that is of no agent.
  for (const [kind, id] of [
    ["agent", agent.beta],
    ["routine", routine.beta],
    ["session", session.managers],
    ["team", team.live],
  ] as const) {
    expect(await hiddenFrom(viewer(member), kind, id), kind).toBe(false);
  }
  // An owner keeps the id of a deleted one.
  expect(await hiddenFrom(viewer(manager), "agent", agent.gone)).toBe(false);
});

test("an agent's name and its routines' go to those told of the agent", async () => {
  expect(await nameOf(viewer(member), "agent", agent.beta)).toBe("Beta");
  expect(await nameOf(viewer(member), "routine", routine.beta)).toBe(
    "beta digest",
  );
  expect(await nameOf(viewer(member), "agent", agent.alpha)).toBeNull();
  expect(await nameOf(viewer(member), "routine", routine.alpha)).toBeNull();
});

test("a skill whose repository was removed is not named", async () => {
  expect(
    await nameOf(viewer(member), "extension_bundle", skill.withdrawn),
  ).toBe("acme:withdrawn");
  const repository = {
    workspaceId: acme,
    repository: "acme/skills",
    repositoryId: 1,
    installationId: 1,
    connectionId: randomUUID(),
    ref: "main",
    createdBy: manager,
  };
  const repositorySourceId = randomUUID();
  await db.insert(skillRepositories).values({
    ...repository,
    id: repositorySourceId,
    sourceName: "acme",
    ownerId: 1,
    removedAt: new Date(),
    removedBy: manager,
  });
  await db.insert(skillGitSources).values({
    workspaceId: repository.workspaceId,
    name: "acme:withdrawn",
    path: "withdrawn",
    syncEnabled: false,
    repositorySourceId,
    createdBy: manager,
  });
  expect(
    await nameOf(viewer(member), "extension_bundle", skill.withdrawn),
  ).toBeNull();
});
