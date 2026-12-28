import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { scopesForRole, type WorkspaceRole } from "@werft-ai/contracts";
import {
  callerFor,
  createAuthorizationPolicy,
  wouldAllow,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createDatabaseAgentAuthority } from "../access-control/agent-authority.ts";
import { createDatabaseIdentityReader } from "../access-control/identity-reader.ts";
import { agentsHeldBy } from "../access-control/relations.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentAdmins,
  agentIdentities,
  agentVersions,
  memberships,
  memberTeamMembers,
  memberTeams,
  slackApps,
  slackInstallations,
  surfaceBindings,
  users,
  workspaces,
} from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { agentSummaries } from "./agent-summaries.ts";

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

const workspaceId = randomUUID();

async function person(role: WorkspaceRole) {
  const userId = randomUUID();
  await db.insert(users).values({
    id: userId,
    email: `${userId}@example.invalid`,
    passwordHash: "argon2id$placeholder",
    displayName: role,
  });
  await db.insert(memberships).values({ workspaceId, userId, role });
  return {
    userId,
    caller: callerFor(
      {
        kind: "user",
        id: userId,
        workspace_id: workspaceId,
        role,
        scopes: [...scopesForRole(role)],
      },
      { kind: "web" },
      randomUUID(),
    ),
  };
}

// An agent whose Slack app is installed, with `waiting` private channels
// waiting for approval and a home channel or none.
async function slackAgent(
  admin: { userId: string } | { teamId: string },
  waiting: number,
  home: boolean,
) {
  const agentId = randomUUID();
  await fixtureAgent(
    db,
    {
      id: agentId,
      workspaceId,
      managingTeamId: await fixtureTeam(db, workspaceId),
      slug: `a-${agentId.slice(0, 8)}`,
      name: "bot",
    },
    admin,
  );
  await db.insert(agentVersions).values({
    id: randomUUID(),
    agentId,
    versionNo: 1,
    card: { capabilities: { mcp: null } },
    contentSha256: "a".repeat(64),
  });
  const appId = `A${agentId.slice(0, 8).toUpperCase()}`;
  await db.insert(slackApps).values({
    id: randomUUID(),
    workspaceId,
    kind: "agent",
    agentId,
    state: "created",
    appId,
    clientId: `1.${agentId.slice(0, 8)}`,
    redirectUrl: "https://example.invalid/slack/callback",
    botTokenRef: `slack_app:${agentId}/slack_bot_token`,
    eventsState: "verified",
    eventsUrl: "https://example.invalid/slack/events",
  });
  const installationId = randomUUID();
  await db
    .insert(slackInstallations)
    .values({ id: installationId, workspaceId, appId, teamId: "T1" });
  await db.insert(agentIdentities).values({
    id: randomUUID(),
    workspaceId,
    agentId,
    provider: "slack_bot",
    installationId,
    externalPrincipalId: "U1",
    credentialRef: `slack_app:${installationId}/slack_bot_token`,
    status: "active",
  });
  const channels = [
    ...(home ? [{ kind: "public_channel" as const, home: true }] : []),
    ...Array.from({ length: waiting }, () => ({
      kind: "private_channel" as const,
      home: false,
    })),
  ];
  for (const channel of channels)
    await db.insert(surfaceBindings).values({
      id: randomUUID(),
      workspaceId,
      agentId,
      surface: "slack",
      installationId,
      externalSurfaceId: `C${randomUUID().slice(0, 8)}`,
      surfaceKind: channel.kind,
      mode: "on",
      ceilingActions: [],
      ceilingDisclosure: "summary",
      home: channel.home,
      ...(channel.home ? {} : { status: "pending_approval" as const }),
    });
  return agentId;
}

// The readers of the bug report: the owner administers both agents, adm
// administers none, dadm administers A as a person and oadm B through its
// additional team; plain administers nothing, and gone administered A before
// their membership was disabled.
async function viewers() {
  await db
    .insert(workspaces)
    .values({ id: workspaceId, slug: "ws", name: "ws" });
  const owner = await person("owner");
  const adm = await person("owner");
  const dadm = await person("member");
  const oadm = await person("member");
  const plain = await person("member");
  const gone = await person("member");
  const teamId = randomUUID();
  await db
    .insert(memberTeams)
    .values({ id: teamId, workspaceId, name: "b-admins" });
  await db.insert(memberTeamMembers).values({
    id: randomUUID(),
    workspaceId,
    role: "manager",
    teamId,
    userId: oadm.userId,
  });
  // A has no home channel yet: its home step must not hide the channels.
  const a = await slackAgent({ userId: owner.userId }, 2, false);
  const b = await slackAgent({ teamId }, 1, true);
  await db.insert(agentAdmins).values([
    { workspaceId, agentId: a, userId: dadm.userId },
    { workspaceId, agentId: a, userId: gone.userId },
    { workspaceId, agentId: b, userId: owner.userId },
  ]);
  await db
    .update(memberships)
    .set({ disabledAt: new Date() })
    .where(eq(memberships.userId, gone.userId));
  return { a, b, people: { owner, adm, dadm, oadm, plain, gone } };
}

test("a channel waiting for approval is counted for those who may approve it, apart from the setup step", async () => {
  const { a, b, people } = await viewers();
  const seen: Record<string, Record<string, unknown>> = {};
  for (const [name, { userId }] of Object.entries(people)) {
    const summaries = await agentSummaries(db, workspaceId, [a, b], {
      userId,
      apiKeyId: null,
      agentIds: [],
    });
    seen[name] = Object.fromEntries(
      [
        ["A", a],
        ["B", b],
      ].flatMap(([label, id]) => {
        const summary = summaries.get(id ?? "");
        return summary
          ? [[label, [summary.slack_action, summary.pending_channel_count]]]
          : [];
      }),
    );
  }
  expect(seen).toEqual({
    owner: { A: ["home_unset", 2], B: [null, 1] },
    // Inside every agent as an owner, and approving none of their channels.
    adm: { A: ["home_unset", 0], B: [null, 0] },
    dadm: { A: ["home_unset", 2] },
    oadm: { B: [null, 1] },
    plain: {},
    gone: {},
  });
});

test("a channel the agent was taken out of while it waited is no longer counted", async () => {
  const { a, people } = await viewers();
  const [left] = await db
    .select({ id: surfaceBindings.id })
    .from(surfaceBindings)
    .where(eq(surfaceBindings.agentId, a))
    .limit(1);
  await db
    .update(surfaceBindings)
    .set({ status: "revoked", revokedAt: new Date() })
    .where(eq(surfaceBindings.id, left?.id ?? ""));
  const summaries = await agentSummaries(db, workspaceId, [a], {
    userId: people.owner.userId,
    apiKeyId: null,
    agentIds: [],
  });
  expect(summaries.get(a)?.pending_channel_count).toBe(1);
});

test("the agents counted for a person are the agents binding.approve lets them approve", async () => {
  const { a, b, people } = await viewers();
  const policy = createAuthorizationPolicy({
    identity: createDatabaseIdentityReader(db),
    agents: createDatabaseAgentAuthority(db),
  });
  const rows: [string, string, boolean, boolean][] = [];
  for (const [name, { userId, caller }] of Object.entries(people)) {
    const administered = await agentsHeldBy(
      db,
      workspaceId,
      userId,
      [a, b],
      "manager",
    );
    for (const [label, id] of [
      ["A", a],
      ["B", b],
    ] as const)
      rows.push([
        name,
        label,
        administered.has(id),
        await wouldAllow(policy, caller, "binding.approve", {
          kind: "agent",
          id,
        }),
      ]);
  }
  expect(rows.filter(([, , counted, allowed]) => counted !== allowed)).toEqual(
    [],
  );
  expect(
    rows
      .filter(([, , counted]) => counted)
      .map(([name, label]) => name + label),
  ).toEqual(["ownerA", "ownerB", "dadmA", "oadmB"]);
});
